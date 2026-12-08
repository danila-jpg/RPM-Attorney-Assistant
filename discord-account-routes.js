import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { requestLimit } from "./request-limits.js";
import { snowflake } from "./news-content.js";
import { transaction } from "./news-store.js";
import { accountSnapshot, notificationCategories, queueConnection } from "./discord-account-store.js";

const endpoint = "/api/customer/discord";
export const callbackPath = endpoint + "/callback";
const accountPage = "/app/account.html";
const digest = value => createHash("sha256").update(value).digest("hex");
const nonce = () => randomBytes(32).toString("base64url");
const avatarPattern = /^(?:a_)?[a-f0-9]{32}$/u;

export function discordOAuthConfig(env) {
  const { DISCORD_CLIENT_ID:clientId, DISCORD_CLIENT_SECRET:secret, DISCORD_REDIRECT_URI:redirectUri } = env;
  if (env.DISCORD_OAUTH_ENABLED !== "true" || !snowflake(clientId) || !secret || !redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if ((url.protocol !== "https:" && !(env.RENDER !== "true" && url.protocol === "http:" &&
      ["localhost","127.0.0.1"].includes(url.hostname))) || url.pathname !== callbackPath ||
      url.username || url.password || url.search || url.hash) return null;
    return { clientId, secret, redirectUri };
  } catch { return null; }
}

async function discordProfile(config, code, verifier, fetcher) {
  const result = await fetcher("https://discord.com/api/v10/oauth2/token", {
    method:"POST", headers:{ "Content-Type":"application/x-www-form-urlencoded" },
    body:new URLSearchParams({ client_id:config.clientId,client_secret:config.secret,grant_type:"authorization_code",
      code,redirect_uri:config.redirectUri,code_verifier:verifier }), signal:AbortSignal.timeout(8000),redirect:"error"
  });
  if (!result.ok) throw new Error("OAuth exchange failed");
  const { access_token:token, scope } = await result.json();
  if (!token || scope !== "identify") throw new Error("Unexpected OAuth grant");
  const response = await fetcher("https://discord.com/api/v10/users/@me", {
    headers:{ Authorization:"Bearer " + token },signal:AbortSignal.timeout(8000),redirect:"error"
  });
  if (!response.ok) throw new Error("Discord identity unavailable");
  const profile = await response.json();
  if (!snowflake(profile.id) || profile.bot || typeof profile.username !== "string") throw new Error("Invalid Discord identity");
  return { id:profile.id,name:String(profile.global_name || profile.username).slice(0,100),
    avatar:avatarPattern.test(profile.avatar || "") ? profile.avatar : null };
}

export function registerDiscordAccounts(app,pool,{ checkDevice,registerDevice,saveSession,
  env = process.env,fetcher = fetch } = {}) {
  const config = discordOAuthConfig(env);
  const dm = env.DISCORD_DM_NOTIFICATIONS_ENABLED === "true";
  const roles = env.DISCORD_ROLE_SYNC_ENABLED === "true";
  const limit = requestLimit(pool,"discord:oauth",15,15 * 60_000);
  const mutation = requestLimit(pool,"discord:account",12,15 * 60_000,{ identify:req => String(req.session?.userId ?? req.ip) });
  const csrf = (req,res,next) => {
    if (!req.is("application/json") || req.get("Origin") !== req.protocol + "://" + req.get("host")) return res.sendStatus(403);
    return next();
  };
  const checked = async (req,res,next) => { if (await checkDevice(req,res,true)) next(); };
  const passwordConfirmed = async req => {
    const password = req.body?.password;
    if (typeof password !== "string" || !password || Buffer.byteLength(password) > 72) return false;
    const { rows:[user] } = await pool.query("SELECT password_hash FROM rpm_users WHERE id=$1 AND role='customer' AND status='active'",
      [req.session.userId]);
    return Boolean(user && await bcrypt.compare(password,user.password_hash));
  };
  const finish = (res,link,result) => res.redirect(303,link ? accountPage + "?discord=" + result + "#linkedAccounts" : "/app/?discord=" + result);

  app.use(endpoint,(_req,res,next) => { res.set("Cache-Control","no-store"); next(); });
  app.get(endpoint + "/available",(_req,res) => res.json({ enabled:Boolean(config) }));

  async function begin(req,userId = null,optIn = false) {
    const state = nonce();
    const verifier = nonce();
    req.session.discordOAuth = true;
    await new Promise((resolve,reject) => req.session.save(error => error ? reject(error) : resolve()));
    await pool.query("DELETE FROM rpm_discord_oauth_states WHERE expires_at<=now()");
    await pool.query(`INSERT INTO rpm_discord_oauth_states(state_hash,session_hash,verifier,user_id,opt_in,expires_at)
      VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`,[digest(state),digest(req.sessionID),verifier,userId,optIn]);
    const url = new URL("https://discord.com/oauth2/authorize");
    url.search = new URLSearchParams({ response_type:"code",client_id:config.clientId,redirect_uri:config.redirectUri,
      scope:"identify",state,prompt:"consent",code_challenge_method:"S256",
      code_challenge:createHash("sha256").update(verifier).digest("base64url") });
    return url.href;
  }

  app.get(endpoint + "/login",limit,async (req,res) => {
    if (!config || req.session.userId) return finish(res,false,"unavailable");
    return res.redirect(303,await begin(req));
  });
  app.post(endpoint + "/link",csrf,mutation,checked,async (req,res) => {
    if (!config) return res.sendStatus(503);
    if (!await passwordConfirmed(req)) return res.status(403).json({ error:"Проверьте пароль RPM." });
    if ((await pool.query("SELECT 1 FROM rpm_discord_accounts WHERE user_id=$1",[req.session.userId])).rowCount) return res.sendStatus(409);
    return res.json({ url:await begin(req,req.session.userId,dm && req.body.optIn === true) });
  });

  app.get(callbackPath,limit,async (req,res) => {
    if (!config || !req.session.discordOAuth || typeof req.query.state !== "string" ||
      !/^[\w-]{43}$/u.test(req.query.state)) return finish(res,false,"invalid");
    const { rows:[state] } = await pool.query(`DELETE FROM rpm_discord_oauth_states WHERE state_hash=$1 AND session_hash=$2
      AND expires_at>now() RETURNING verifier,user_id,opt_in`,[digest(req.query.state),digest(req.sessionID)]);
    if (!state) return finish(res,false,"invalid");
    const link = state.user_id !== null;
    if ((link && String(state.user_id) !== String(req.session.userId)) || (!link && req.session.userId) ||
      typeof req.query.code !== "string" || !req.query.code || req.query.code.length > 512) return finish(res,link,"invalid");
    try {
      if (link && !await checkDevice(req,res,true)) return;
      const profile = await discordProfile(config,req.query.code,state.verifier,fetcher);
      if (link) {
        const linked = await transaction(pool,async db => {
          await db.query("SELECT pg_advisory_xact_lock(hashtext($1),1)",[profile.id]);
          const { rows:[row] } = await db.query(`INSERT INTO rpm_discord_accounts(user_id,discord_id,display_name,avatar_hash,dm_enabled,dm_since)
            SELECT id,$2,$3,$4,$5,CASE WHEN $5 THEN now() END FROM rpm_users WHERE id=$1 AND status='active' AND role='customer'
            ON CONFLICT DO NOTHING RETURNING *`,[state.user_id,profile.id,profile.name,profile.avatar,state.opt_in]);
          if (row && state.opt_in) await queueConnection(db,row,"linked");
          return row;
        });
        return finish(res,true,linked ? "linked" : "conflict");
      }
      const { rows:[user] } = await pool.query(`SELECT u.id,u.username,u.role,a.id AS link_id FROM rpm_discord_accounts a
        JOIN rpm_users u ON u.id=a.user_id WHERE a.discord_id=$1 AND u.status='active' AND u.role='customer'
        AND EXISTS(SELECT 1 FROM rpm_licenses WHERE user_id=u.id AND status IN ('active','expired'))`,[profile.id]);
      if (!user) return finish(res,false,"unavailable");
      const device = await registerDevice(user.id,req,res);
      if (!device.ok) return finish(res,false,"devices");
      await pool.query("UPDATE rpm_discord_accounts SET display_name=$2,avatar_hash=$3 WHERE id=$1",[user.link_id,profile.name,profile.avatar]);
      return saveSession(req,res,user,device.deviceId,{ redirect:accountPage,discordLinkId:user.link_id });
    } catch (error) {
      console.warn("Discord OAuth:",error.code || error.name);
      return finish(res,link,"unavailable");
    }
  });

  app.get(endpoint,checked,async (req,res) => {
    const data = await accountSnapshot(pool,req.session.userId);
    const profile = data?.discord_id ? {
      name:data.display_name,linkedAt:data.linked_at,dmEnabled:data.dm_enabled,categories:data.categories,dmStatus:data.dm_status,
      member:data.is_member,roles:data.roles,syncedAt:data.roles_synced_at,
      avatar:avatarPattern.test(data.avatar_hash || "") ? "https://cdn.discordapp.com/avatars/" + data.discord_id + "/" + data.avatar_hash + ".webp?size=128" : null
    } : null;
    res.json({ profile,active:Boolean(data?.active),expiresAt:data?.expires_at,enabled:Boolean(config),dm,roles });
  });
  app.put(endpoint + "/preferences",csrf,mutation,checked,async (req,res) => {
    const { enabled,categories } = req.body || {};
    if (typeof enabled !== "boolean" || !Array.isArray(categories) || categories.length > notificationCategories.length ||
      !categories.every(name => notificationCategories.includes(name)) || (enabled && !dm)) return res.sendStatus(400);
    const changed = await transaction(pool,async db => {
      const { rows:[row] } = await db.query(`UPDATE rpm_discord_accounts SET dm_enabled=$2,categories=$3,
        dm_since=CASE WHEN $2 AND (NOT dm_enabled OR NOT 'subscription'=ANY(categories)) THEN now() ELSE dm_since END,
        dm_status=CASE WHEN $2 AND NOT dm_enabled THEN NULL ELSE dm_status END WHERE user_id=$1 RETURNING *`,
      [req.session.userId,enabled,[...new Set(categories)]]);
      if (!row) return false;
      if (enabled && categories.includes("connection")) await queueConnection(db,row,"linked");
      return true;
    });
    return res.sendStatus(changed ? 204 : 404);
  });
  app.post(endpoint + "/test",csrf,mutation,checked,async (req,res) => {
    if (!dm) return res.sendStatus(503);
    const result = await pool.query(`INSERT INTO rpm_discord_dm_jobs(link_id,discord_id,kind,category,event_key,expires_at)
      SELECT id,discord_id,'test','connection',floor(extract(epoch FROM now())/300)::text,now()+interval '5 minutes'
      FROM rpm_discord_accounts WHERE user_id=$1 AND dm_enabled ON CONFLICT DO NOTHING`,[req.session.userId]);
    return res.sendStatus(result.rowCount ? 202 : 409);
  });
  app.post(endpoint + "/roles",csrf,mutation,checked,async (req,res) => {
    if (!roles) return res.sendStatus(503);
    const result = await pool.query("UPDATE rpm_discord_accounts SET roles_due_at=now() WHERE user_id=$1",[req.session.userId]);
    return res.sendStatus(result.rowCount ? 202 : 404);
  });
  app.post(endpoint + "/unlink",csrf,mutation,checked,async (req,res) => {
    if (!await passwordConfirmed(req)) return res.status(403).json({ error:"Проверьте пароль RPM." });
    const removed = await transaction(pool,async db => {
      const { rows:[linked] } = await db.query("SELECT id,discord_id FROM rpm_discord_accounts WHERE user_id=$1",[req.session.userId]);
      if (!linked) return false;
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1),1)",[linked.discord_id]);
      const { rows:[row] } = await db.query("DELETE FROM rpm_discord_accounts WHERE id=$1 AND user_id=$2 RETURNING *",
        [linked.id,req.session.userId]);
      if (!row) return false;
      await db.query("UPDATE rpm_discord_dm_jobs SET status='cancelled',finished_at=now() WHERE link_id=$1 AND status='pending'",[row.id]);
      await db.query("INSERT INTO rpm_discord_role_cleanup(discord_id) VALUES($1) ON CONFLICT DO NOTHING",[row.discord_id]);
      if (dm && row.dm_enabled && row.categories.includes("connection")) await queueConnection(db,row,"unlinked");
      await db.query("DELETE FROM rpm_sessions WHERE sess->>'discordLinkId'=$1",[row.id]);
      return true;
    });
    if (removed && req.session.discordLinkId) await new Promise(resolve => req.session.destroy(resolve));
    return res.sendStatus(removed ? 204 : 404);
  });
}
