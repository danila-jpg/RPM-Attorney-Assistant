import { discordOAuthConfig, callbackPath } from "./discord-account-routes.js";
import { accountCommands, managedRoles } from "./discord-account-bot.js";
import { notificationTitles, roleKeys } from "./discord-account-store.js";
import { requestLimit } from "./request-limits.js";
import { snowflake } from "./news-content.js";
import { transaction } from "./news-store.js";

export function registerDiscordAccountOwner(app,pool,requireOwner,env = process.env) {
  const path = "/api/owner/discord-account";
  app.use(path,(req,res,next) => {
    res.set("Cache-Control","no-store");
    if (!req.adminSessionVerified || (req.method !== "GET" &&
      (!req.is("application/json") || req.get("Origin") !== req.protocol + "://" + req.get("host")))) return res.sendStatus(403);
    return requireOwner(req,res,next);
  });
  const mutate = requestLimit(pool,"discord:owner",20,15 * 60_000);
  app.get(path,async (_req,res) => {
    const [{rows:[stats]},{rows:accounts},{rows:[config]},{rows:logs},{rows:queue},{rows:grants}] = await Promise.all([
      pool.query(`SELECT count(*)::int AS linked,count(*) FILTER(WHERE u.status='active' AND EXISTS(
        SELECT 1 FROM rpm_licenses WHERE user_id=u.id AND status='active' AND starts_at<=now() AND expires_at>now()
      ))::int AS active,max(a.roles_synced_at) AS last_sync
      FROM rpm_discord_accounts a JOIN rpm_users u ON u.id=a.user_id`),
      pool.query(`SELECT u.username,a.display_name,a.linked_at,a.dm_status,a.is_member,p.partner_id
        FROM rpm_discord_accounts a JOIN rpm_users u ON u.id=a.user_id
        LEFT JOIN rpm_discord_partner_accounts p ON p.user_id=u.id ORDER BY a.linked_at DESC LIMIT 100`),
      pool.query("SELECT reminders,roles,templates FROM rpm_discord_account_config WHERE singleton"),
      pool.query("SELECT action,result,happened_at FROM rpm_discord_account_log ORDER BY id DESC LIMIT 40"),
      pool.query("SELECT status,count(*)::int AS count FROM rpm_discord_dm_jobs GROUP BY status ORDER BY status"),
      pool.query("SELECT label,count(*)::int AS count FROM rpm_discord_role_grants GROUP BY label ORDER BY label")
    ]);
    let roleConfig;
    try { roleConfig = managedRoles(config,env); } catch { roleConfig = {}; }
    const oauth = discordOAuthConfig(env);
    res.json({ stats,accounts,config,logs,queue,grants,roleConfig,commands:accountCommands,templates:notificationTitles,
      oauth:{ enabled:Boolean(oauth),redirect:oauth?.redirectUri || callbackPath,
        dm:env.DISCORD_DM_NOTIFICATIONS_ENABLED === "true",roles:env.DISCORD_ROLE_SYNC_ENABLED === "true" } });
  });
  app.put(path + "/settings",mutate,async (req,res) => {
    const { roles,templates,reminders } = req.body || {};
    if (!roles || Array.isArray(roles) || typeof roles !== "object" || !Object.entries(roles).every(([key,id]) => roleKeys.includes(key) && snowflake(id)) ||
      !templates || Array.isArray(templates) || typeof templates !== "object" || !Object.entries(templates).every(([key,value]) =>
        Object.hasOwn(notificationTitles,key) && typeof value === "string" && value.trim() && value.length<=1000) ||
      !Array.isArray(reminders) || reminders.length>10 ||
      !reminders.every(value => Number.isInteger(value) && value>=300 && value<=30*86400)) return res.sendStatus(400);
    try { managedRoles({ roles },env); } catch { return res.status(400).json({ error:"Для каждого статуса нужна отдельная роль." }); }
    await transaction(pool,async db => {
      await db.query("UPDATE rpm_discord_account_config SET roles=$1,templates=$2,reminders=$3 WHERE singleton",
        [roles,templates,[...new Set(reminders)].sort((a,b) => b-a)]);
      await db.query("UPDATE rpm_discord_accounts SET roles_due_at=now()");
    });
    res.sendStatus(204);
  });
  app.put(path + "/partner",mutate,async (req,res) => {
    const { username,partnerId } = req.body || {};
    if (typeof username !== "string" || !username.trim() || username.length>64 ||
      (partnerId !== null && (typeof partnerId !== "string" || !/^[1-9][0-9]{0,17}$/u.test(partnerId)))) return res.sendStatus(400);
    try {
      const found = await transaction(pool,async db => {
        const { rows:[user] } = await db.query("SELECT id FROM rpm_users WHERE username=$1 AND role='customer' AND status='active'",
          [username.trim().toLowerCase()]);
        if (!user) return false;
        if (partnerId === null) await db.query("DELETE FROM rpm_discord_partner_accounts WHERE user_id=$1",[user.id]);
        else {
          const result = await db.query(`INSERT INTO rpm_discord_partner_accounts(user_id,partner_id)
            SELECT $1,id FROM rpm_partners WHERE id=$2 AND status='active'
            ON CONFLICT(user_id) DO UPDATE SET partner_id=excluded.partner_id`,[user.id,partnerId]);
          if (!result.rowCount) return false;
        }
        await db.query("UPDATE rpm_discord_accounts SET roles_due_at=now() WHERE user_id=$1",[user.id]);
        return true;
      });
      return res.sendStatus(found ? 204 : 404);
    } catch (error) {
      if (error.code === "23505") return res.sendStatus(409);
      throw error;
    }
  });
}
