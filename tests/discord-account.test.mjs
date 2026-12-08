import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath,pathToFileURL } from "node:url";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import session from "express-session";
import { MessageFlags } from "discord.js";
import registerCustomerAuth from "../customer-auth-routes.js";
import { createDiscordAccountBot,deliverDiscordDm,syncMemberRoles } from "../discord-account-bot.js";
import { accountSnapshot,scheduleDiscordReminders } from "../discord-account-store.js";

const tools = process.env.WORKSPACE_TEST_TOOLS ? pathToFileURL(resolve(process.env.WORKSPACE_TEST_TOOLS)+sep)
  : new URL("../.workspace-test/node_modules/",import.meta.url);
const pgModule = new URL("@electric-sql/pglite/dist/index.js",tools);
const available = await access(pgModule).then(() => true,() => false);
const discordId = "100000000000000004";
const env = { DISCORD_OAUTH_ENABLED:"true",DISCORD_DM_NOTIFICATIONS_ENABLED:"true",DISCORD_ROLE_SYNC_ENABLED:"true",
  DISCORD_CLIENT_ID:"100000000000000003",DISCORD_CLIENT_SECRET:"fixture-not-a-secret",DISCORD_GUILD_ID:"100000000000000002",
  DISCORD_REDIRECT_URI:"https://fixture.invalid/api/customer/discord/callback" };
const password = "fixture-rpm-password";
const base = "/api/customer/discord";

test("Discord account OAuth, durable notifications, role reconciliation and privacy", { skip:!available,timeout:90000 },async t => {
  process.env.SESSION_SECRET ||= "fixture-session-secret-for-rate-limiting-only";
  const { PGlite } = await import(pgModule);
  const db = new PGlite();
  t.after(() => db.close());
  const pool = { query:db.query.bind(db),connect:async () => ({ query:db.query.bind(db),release() {} }) };
  await db.exec(`
    CREATE TABLE rpm_users(id bigint PRIMARY KEY, username text UNIQUE, password_hash text, role text, status text,
      display_name text, rp_nickname text, avatar_data text, theme text,appearance_preferences jsonb DEFAULT '{}');
    CREATE TABLE rpm_devices(id bigserial PRIMARY KEY,user_id bigint,device_token_hash text UNIQUE,device_name text,created_at timestamptz DEFAULT now(),
      last_seen_at timestamptz,revoked_at timestamptz);
    CREATE TABLE rpm_orders(id bigserial PRIMARY KEY,user_id bigint,status text,duration_days int);
    CREATE TABLE rpm_licenses(id bigserial PRIMARY KEY,user_id bigint,order_id bigint,plan_code text,status text,starts_at timestamptz,expires_at timestamptz);
    CREATE TABLE rpm_partners(id bigint PRIMARY KEY,status text);
    CREATE TABLE rpm_support_tickets(id bigserial PRIMARY KEY,user_id bigint,subject text,status text,created_at timestamptz,
      updated_at timestamptz,last_message_at timestamptz,customer_deleted_at timestamptz);
    CREATE TABLE rpm_support_messages(id bigserial PRIMARY KEY,ticket_id bigint,sender_type text,read_at timestamptz);
    CREATE TABLE rpm_cases(id text PRIMARY KEY,user_id bigint,title text,data jsonb,updated_at timestamptz);
    CREATE TABLE rpm_case_backups(id bigint PRIMARY KEY,user_id bigint,cases jsonb,created_at timestamptz);
    CREATE TABLE rpm_workspace_announcements(id uuid PRIMARY KEY,title text,rich_html text,published_at timestamptz,
      draft boolean,archived_at timestamptz);
    CREATE TABLE rpm_workspace_announcement_recipients(announcement_id uuid,user_id bigint);
    CREATE TABLE rpm_sessions(sid text PRIMARY KEY,sess json,expire timestamp);
  `);
  const migration = async name => db.exec(await readFile(new URL("../migrations/" + name,import.meta.url),"utf8"));
  for (const name of ["011_request_limits.sql","027_release_celebration.sql","028_release_announcement_link.sql",
    "032_discord_accounts.sql","032_discord_accounts.sql"]) await migration(name);
  const hash = await bcrypt.hash(password,4);
  await db.query(`INSERT INTO rpm_users(id,username,password_hash,role,status)
    VALUES(1,'fixture',$1,'customer','active'),(2,'other',$1,'customer','active'),(3,'staff',$1,'admin','active')`,[hash]);
  await db.exec(`INSERT INTO rpm_licenses(user_id,status,starts_at,expires_at) VALUES
    (1,'active',now()-interval '10 days',now()+interval '5 days'),(2,'active',now()-interval '10 days',now()+interval '5 days')`);

  const app = express();
  app.set("trust proxy",1);
  app.use(express.json(),session({ secret:"fixture-session-only",resave:false,saveUninitialized:false }));
  const codes = new Map();
  let exchanges = 0;
  const fetcher = async (url,options) => {
    if (url.endsWith("/token")) {
      const code = options.body.get("code");
      const grant = codes.get(code);
      assert.equal(options.body.get("grant_type"),"authorization_code");
      assert.equal(options.body.get("redirect_uri"),env.DISCORD_REDIRECT_URI);
      assert.equal(createHash("sha256").update(options.body.get("code_verifier")).digest("base64url"),grant.challenge);
      codes.delete(code);
      exchanges++;
      return Response.json({ access_token:"fixture-access",scope:"identify" });
    }
    assert.ok(url.endsWith("/users/@me"));
    assert.equal(options.headers.Authorization,"Bearer fixture-access");
    return Response.json({ id:discordId,username:"fixture.discord",global_name:"QuantumMuse · тест",avatar:null });
  };
  registerCustomerAuth(app,pool,{ env,fetcher });
  app.use("/app",express.static(fileURLToPath(new URL("../customer/",import.meta.url))));
  app.use("/site",express.static(fileURLToPath(new URL("../site/",import.meta.url))));
  app.use(express.static(fileURLToPath(new URL("../public/",import.meta.url))));
  const server = app.listen(0,"127.0.0.1");
  await new Promise(resolve => server.once("listening",resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  let nextJar = 1;
  function browser() {
    const ip = "127.0.0." + nextJar++;
    const cookies = new Map();
    return { cookies,async send(path,method = "GET",body,from = origin) {
      const response = await fetch(origin+path,{ method,redirect:"manual",headers:{ "X-Forwarded-For":ip,Origin:from,
        Cookie:[...cookies].map(([key,value]) => key + "=" + value).join("; "),...(body && { "Content-Type":"application/json" })
      },...(body && { body:JSON.stringify(body) }) });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const equals = pair.indexOf("=");
        cookies.set(pair.slice(0,equals),pair.slice(equals+1));
      }
      return response;
    } };
  }
  const login = (client,username) => client.send("/api/customer/login","POST",{ username,password });
  let nextCode = 0;
  const callback = url => {
    const oauth = new URL(url);
    assert.equal(oauth.origin,"https://discord.com");
    assert.equal(oauth.searchParams.get("scope"),"identify");
    assert.equal(oauth.searchParams.get("code_challenge_method"),"S256");
    const code = "mock-" + nextCode++;
    codes.set(code,{ challenge:oauth.searchParams.get("code_challenge") });
    return base + "/callback?state=" + oauth.searchParams.get("state") + "&code=" + code;
  };
  async function oauthLogin(client) {
    const started = await client.send(base + "/login");
    return client.send(callback(started.headers.get("location")));
  }

  const owner = browser();
  const intruder = browser();
  assert.equal((await intruder.send(base + "/link","POST",{ password })).status,401);
  assert.equal((await login(owner,"fixture")).status,200);
  assert.equal((await owner.send(base + "/link","POST",{ password },"https://foreign.invalid")).status,403);
  assert.equal((await owner.send(base + "/link","POST",{ password:"wrong" })).status,403);
  const link = await owner.send(base + "/link","POST",{ password,optIn:true });
  const linkCallback = callback((await link.json()).url);
  assert.match((await intruder.send(linkCallback)).headers.get("location"),/invalid/u);
  assert.equal(exchanges,0);
  assert.match((await owner.send(linkCallback)).headers.get("location"),/discord=linked/u);
  assert.match((await owner.send(linkCallback)).headers.get("location"),/invalid/u);
  assert.equal(exchanges,1);
  assert.equal((await login(intruder,"other")).status,200);
  const otherLink = await intruder.send(base + "/link","POST",{ password });
  assert.match((await intruder.send(callback((await otherLink.json()).url))).headers.get("location"),/conflict/u);
  assert.equal((await intruder.send(base).then(res => res.json())).profile,null);

  const oauthBrowser = browser();
  assert.equal((await oauthLogin(oauthBrowser)).headers.get("location"),"/app/account.html");
  assert.equal((await oauthBrowser.send(base).then(res => res.json())).active,true);
  assert.match((await oauthLogin(browser())).headers.get("location"),/discord=devices/u);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rpm_discord_dm_jobs WHERE kind='device'")).rows[0].n,1);
  await db.exec("UPDATE rpm_users SET status='blocked' WHERE id=1");
  assert.match((await oauthLogin(browser())).headers.get("location"),/unavailable/u);
  await db.exec("UPDATE rpm_users SET status='active' WHERE id=1");
  await owner.send("/api/customer/logout","POST",{});
  await db.exec("UPDATE rpm_licenses SET status='expired',expires_at=now()-interval '1 hour' WHERE user_id=1");
  assert.equal((await oauthLogin(owner)).headers.get("location"),"/app/account.html");
  assert.equal((await owner.send(base).then(res => res.json())).active,false);

  await db.exec(`INSERT INTO rpm_licenses(user_id,status,starts_at,expires_at) VALUES
    (1,'active',now()-interval '1 minute',now()+interval '5 days')`);
  await scheduleDiscordReminders(pool);
  const { rows:reminders } = await db.query("SELECT event_key FROM rpm_discord_dm_jobs WHERE kind='reminder' ORDER BY due_at");
  assert.deepEqual(reminders.map(row => row.event_key.split(":")[1]),["259200","86400","3600"]);
  await db.exec(`INSERT INTO rpm_licenses(user_id,status,starts_at,expires_at)
    SELECT 1,'active',max(expires_at),max(expires_at)+interval '30 days' FROM rpm_licenses WHERE user_id=1`);
  await scheduleDiscordReminders(pool);
  await scheduleDiscordReminders(pool);
  const { rows:[cancelled] } = await db.query("SELECT count(*)::int AS n FROM rpm_discord_dm_jobs WHERE kind='reminder' AND status='cancelled'");
  assert.equal(cancelled.n,3);
  await db.exec(`INSERT INTO rpm_release_events(id,version,release_at,greeting,animation_seconds)
    VALUES('00000000-0000-0000-0000-000000000001','0.12.0',now(),'fixture',0);
    INSERT INTO rpm_release_rewards(event_id,user_id,eligible_since)
    VALUES('00000000-0000-0000-0000-000000000001',1,now());
    INSERT INTO rpm_orders(user_id,status) VALUES(1,'pending');
    UPDATE rpm_orders SET status='confirmed';
    UPDATE rpm_orders SET status='confirmed';
    INSERT INTO rpm_support_tickets(user_id) VALUES(1);
    INSERT INTO rpm_support_messages(ticket_id,sender_type) VALUES(1,'customer'),(1,'admin')`);

  const desired = { verified:"100000000000000011",customer:"100000000000000012",beta_tester:"100000000000000013" };
  const unrelated = "100000000000000017";
  const assigned = new Set([unrelated]);
  const guild = { id:env.DISCORD_GUILD_ID,members:{ fetch:async () => ({ roles:{ cache:assigned,
    add:async id => assigned.add(id),remove:async id => assigned.delete(id) } }) },
    roles:{ fetch:async id => ({ id,editable:true,permissions:{ any:() => false } }) } };
  await syncMemberRoles(pool,guild,discordId,await accountSnapshot(pool,1),desired);
  assert.deepEqual(assigned,new Set([unrelated,...Object.values(desired)]));
  await db.exec("UPDATE rpm_licenses SET status='expired' WHERE user_id=1");
  await syncMemberRoles(pool,guild,discordId,await accountSnapshot(pool,1),desired);
  assert.deepEqual(assigned,new Set([unrelated,desired.verified,desired.beta_tester]));
  await db.exec(`INSERT INTO rpm_licenses(user_id,status,starts_at,expires_at) VALUES(1,'active',now(),now()+interval '30 days')`);
  await syncMemberRoles(pool,guild,discordId,await accountSnapshot(pool,1),desired);
  assert.equal(assigned.has(desired.customer),true);
  await db.query("UPDATE rpm_discord_accounts SET is_member=true WHERE discord_id=$1",[discordId]);

  const sent = [];
  let blocked = false;
  const fake = { users:{ fetch:async id => { assert.equal(id,discordId); return { createDM:async () => ({
    send:async payload => { if (blocked) throw Object.assign(new Error("blocked"),{ code:50007 }); sent.push(payload); }
  }) }; } } };
  for (let index=0; index<20 && await deliverDiscordDm(pool,fake,{}); index++) { /* Drain only the fixture queue. */ }
  assert.ok(sent.some(item => item.embeds[0].title.includes("успешно подключён")));
  assert.equal(sent.filter(item => item.embeds[0].title === "Оплата подтверждена").length,1);
  assert.ok(sent.some(item => item.embeds[0].title === "Поддержка ответила"));
  assert.ok(sent.every(item => item.enforceNonce && item.allowedMentions.parse.length === 0));
  assert.equal(await deliverDiscordDm(pool,fake,{}),false);
  assert.equal((await owner.send(base + "/test","POST",{})).status,202);
  blocked = true;
  await deliverDiscordDm(pool,fake,{});
  assert.equal((await owner.send(base).then(res => res.json())).profile.dmStatus,"blocked");
  assert.equal(await deliverDiscordDm(pool,fake,{}),false);
  await db.exec(`INSERT INTO rpm_discord_dm_jobs(link_id,discord_id,kind,category,event_key,expires_at,claimed_at,status)
    SELECT id,discord_id,'test','connection','interrupted',now()+interval '1 hour',now()-interval '11 minutes','sending'
    FROM rpm_discord_accounts`);
  const restarted = createDiscordAccountBot(pool,{ ...env,DISCORD_ROLE_SYNC_ENABLED:"false" });
  await restarted.tick({ ...fake,isReady:() => true });
  assert.equal((await db.query("SELECT error_code FROM rpm_discord_dm_jobs WHERE event_key='interrupted'")).rows[0].error_code,"DELIVERY_UNKNOWN");
  let privateReply = false;
  await restarted.command({ isChatInputCommand:() => true,commandName:"awards",guildId:env.DISCORD_GUILD_ID,user:{id:discordId},
    deferReply:async options => { privateReply = options.flags === MessageFlags.Ephemeral; },
    editReply:async result => { assert.match(result.content,/Beta Tester/u); } });
  assert.ok(privateReply);

  if (process.env.RPM_DISCORD_ARTIFACTS && process.env.WORKSPACE_TEST_BROWSER) {
    const { chromium } = await import(new URL("playwright-core/index.mjs",tools));
    const ui = await chromium.launch({ executablePath:process.env.WORKSPACE_TEST_BROWSER });
    try {
      const context = await ui.newContext({ viewport:{ width:1280,height:940 },deviceScaleFactor:1 });
      await context.addCookies([...owner.cookies].map(([name,value]) => ({ name,value,url:origin })));
      const page = await context.newPage();
      await page.goto(origin+"/app/account.html#linkedAccounts");
      const card = page.locator("#linkedAccounts");
      await card.getByText("QuantumMuse · тест",{ exact:true }).waitFor();
      const output = process.env.RPM_DISCORD_ARTIFACTS;
      await mkdir(output,{ recursive:true });
      await card.screenshot({path:join(output,"linked-accounts.png")});
      const loginPage = await ui.newPage({ viewport:{ width:940,height:900 } });
      await loginPage.goto(origin+"/app/");
      await loginPage.getByRole("link",{ name:"Войти через Discord" }).waitFor();
      await loginPage.screenshot({path:join(output,"discord-login.png")});
    } finally { await ui.close(); }
  }
  assert.equal((await owner.send(base + "/unlink","POST",{ password:"wrong" })).status,403);
  assert.equal((await owner.send(base + "/unlink","POST",{ password })).status,204);
  assert.match((await oauthLogin(browser())).headers.get("location"),/unavailable/u);
  await syncMemberRoles(pool,guild,discordId,null,desired);
  assert.deepEqual([...assigned],[unrelated]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rpm_release_rewards")).rows[0].n,1);
});
