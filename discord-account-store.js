export const notificationCategories = ["connection","subscription","awards","support","security"];
export const roleKeys = ["verified","customer","beta_tester","partner"];
export const roleNames = { verified:"Verified",customer:"Customer",beta_tester:"Beta Tester — Founding Member",partner:"Partner" };
export const notificationTitles = {
  linked:"✅ Discord успешно подключён!", unlinked:"Discord отключён", activated:"Подписка активирована",
  payment:"Оплата подтверждена", renewed:"Подписка продлена", reminder:"Срок подписки скоро закончится",
  expired:"Срок подписки закончился", award:"Получена новая награда", support:"Поддержка ответила",
  device:"Вход с нового устройства", test:"Проверка уведомлений RPM"
};
export const accountUrl = "https://rpm-attorney-assistant.onrender.com/app/account.html";
export const invite = "https://discord.gg/GHCx6uRtM";

// PostgreSQL merges overlapping and adjacent subscriptions while preserving gaps.
const access = `LEFT JOIN LATERAL (
  SELECT range_agg(tstzrange(starts_at,expires_at,'[)')) FILTER(WHERE status='active') AS periods,
    max(expires_at) FILTER(WHERE starts_at<=now() AND expires_at<=now()) AS previous_end
  FROM rpm_licenses WHERE user_id=u.id AND status IN ('active','expired')
    AND starts_at IS NOT NULL AND expires_at>starts_at
) license ON true
LEFT JOIN LATERAL (
  SELECT coalesce(upper(period),previous_end) AS expires_at,period IS NOT NULL AS active
  FROM (SELECT (SELECT part FROM unnest(license.periods) part WHERE part @> now() LIMIT 1) AS period) current_period
) subscription ON true`;

export async function accountSnapshot(db,userId,discordId = null) {
  const { rows:[row] } = await db.query(`SELECT a.*,u.username AS rpm_username,u.status='active' AND u.role='customer' AS usable,
    subscription.expires_at, subscription.active,
    EXISTS(SELECT 1 FROM rpm_release_rewards WHERE user_id=u.id) AS beta_tester,
    EXISTS(SELECT 1 FROM rpm_discord_partner_accounts pa JOIN rpm_partners p ON p.id=pa.partner_id
      WHERE pa.user_id=u.id AND p.status='active') AS partner,
    ARRAY(SELECT label FROM rpm_discord_role_grants WHERE discord_id=a.discord_id ORDER BY label) AS roles
    FROM rpm_users u LEFT JOIN rpm_discord_accounts a ON a.user_id=u.id ${access}
    WHERE ($1::bigint IS NOT NULL AND u.id=$1) OR ($2::text IS NOT NULL AND a.discord_id=$2)`,[userId,discordId]);
  return row;
}

export async function queueConnection(db,row,kind) {
  await db.query(`INSERT INTO rpm_discord_dm_jobs(link_id,discord_id,kind,category,event_key,expires_at)
    VALUES($1,$2,$3,'connection',$3,now()+interval '1 day') ON CONFLICT DO NOTHING`,[row.id,row.discord_id,kind]);
}

export async function scheduleDiscordReminders(db) {
  await db.query(`WITH eligible AS (
    SELECT a.id,a.discord_id,a.dm_since,subscription.expires_at AS ending,subscription.active
    FROM rpm_discord_accounts a JOIN rpm_users u ON u.id=a.user_id ${access}
    WHERE a.dm_enabled AND a.dm_status IS DISTINCT FROM 'blocked' AND 'subscription'=ANY(a.categories) AND u.status='active' AND u.role='customer'
  ), intervals AS (
    SELECT seconds, coalesce(lag(seconds) OVER (ORDER BY seconds),0) AS next_seconds
    FROM rpm_discord_account_config cfg CROSS JOIN LATERAL unnest(cfg.reminders) seconds
  ), candidates AS (
    SELECT e.id,e.discord_id,'reminder' AS kind,seconds::text AS offset_key,e.ending,
      e.ending-make_interval(secs=>seconds) AS due,
      e.ending-make_interval(secs=>next_seconds) AS deadline
    FROM eligible e CROSS JOIN intervals WHERE e.active
    UNION ALL
    SELECT id,discord_id,'expired','0',ending,ending,ending+interval '1 day' FROM eligible
    WHERE ending IS NOT NULL
  )
  INSERT INTO rpm_discord_dm_jobs(link_id,discord_id,kind,category,event_key,due_at,expires_at,subscription_end)
  SELECT c.id,c.discord_id,c.kind,'subscription',extract(epoch FROM c.ending)::text || ':' || c.offset_key,
    c.due,c.deadline,c.ending FROM candidates c JOIN eligible e ON e.id=c.id
  WHERE c.due>=e.dm_since AND c.deadline>now()
  ON CONFLICT(link_id,kind,event_key) DO UPDATE SET due_at=excluded.due_at,expires_at=excluded.expires_at,
    status='pending',finished_at=NULL,error_code=NULL
  WHERE rpm_discord_dm_jobs.status='pending' OR
    (rpm_discord_dm_jobs.status='cancelled' AND excluded.due_at>=now())`);
  await db.query(`UPDATE rpm_discord_dm_jobs j SET status='cancelled',finished_at=now()
    WHERE j.status='pending' AND (j.expires_at<=now() OR (j.subscription_end IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM rpm_discord_accounts a JOIN rpm_users u ON u.id=a.user_id ${access}
      WHERE a.id=j.link_id AND a.dm_enabled AND 'subscription'=ANY(a.categories)
        AND u.status='active' AND u.role='customer' AND subscription.expires_at=j.subscription_end
        AND (j.kind<>'reminder' OR j.due_at>=a.dm_since)
        AND (j.kind<>'reminder' OR EXISTS(SELECT 1 FROM rpm_discord_account_config cfg
          WHERE split_part(j.event_key,':',2)::int=ANY(cfg.reminders)))
    )))`);
}

export function remainingTime(expiresAt, now = Date.now()) {
  const minutes = Math.ceil((new Date(expiresAt).getTime() - now) / 60000);
  if (!(minutes > 0)) return "0 мин";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  const rest = minutes % 60;
  return [days && days + " дн.",hours && hours + " ч",rest && rest + " мин"].filter(Boolean).join(" ");
}
