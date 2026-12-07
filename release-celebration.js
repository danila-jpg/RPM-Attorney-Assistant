import { cleanAnnouncement } from "./rich-announcements.js";
import { defaultDiscord } from "./public-release.js";

export const officialEvent = "e8f801f3-6eb5-483c-a71b-e11230dbc3e0";
export const deliveredAnnouncement = "f79251f9-16ac-468e-a398-6aaa6c760d0a";
const version = "0.12.0";
const greeting = "Сегодня начинается новая глава истории нашего проекта.";
const path = "/api/owner/release-event";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
const presentationFields = "id, version, release_at, greeting, animation_seconds";
const fields = presentationFields + ", enabled, published_at, recipient_count, announcement_id";

const noticeTitle = "RPM Attorney Assistant — официальный релиз!";
const noticeBody = `## Уважаемые пользователи!

Мы рады сообщить, что RPM Attorney Assistant официально вышел из бета-тестирования!

За время разработки мы значительно улучшили помощник, добавили новые инструменты и переработали множество существующих функций.

Спасибо каждому, кто поддерживал проект, сообщал об ошибках и предлагал новые идеи.

Официальный релиз — это не завершение разработки. Впереди нас ждёт ещё много интересных обновлений!

---

В честь этого события покупатели, поддерживавшие проект до релиза, смогут получить **эксклюзивную роль Beta Tester** на нашем Discord-сервере.

При первом открытии приложения после обновления вас встретит праздничное поздравление. Если вы имеете право на награду, сохраните памятную карточку или сделайте скриншот и обратитесь к администрации Discord.

Наш Discord: [Присоединиться к Discord](${defaultDiscord})

Подробнее обо всех изменениях можно узнать в [разделе новостей](/updates).

**Спасибо, что выбираете RPM Attorney Assistant!**

С уважением,  
QuantumMuse — разработчик проекта.`;
const announcement = cleanAnnouncement(noticeBody, "markdown");

export function registerReleaseCelebration(app, pool, checkCustomerDevice) {
  function buyer(fn) {
    return async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!req.session?.userId) return res.sendStatus(401);
      if (req.session.role !== "customer") return res.sendStatus(403);
      const { rows: [user] } = await pool.query(`SELECT id,
        COALESCE(NULLIF(btrim(rp_nickname), ''), NULLIF(btrim(display_name), ''), username) AS "rpName"
        FROM rpm_users WHERE id=$1 AND role='customer' AND status='active'`, [req.session.userId]);
      if (!user) return res.sendStatus(403);
      if (!(await checkCustomerDevice(req, res))) return;
      await fn(user, res);
    };
  }

  async function savedReward(id, user) {
    const { rows: [reward] } = await pool.query(`SELECT reward_id, eligible_since, 'verified' AS status
      FROM rpm_release_rewards WHERE event_id=$1 AND user_id=$2`, [id, user.id]);
    return reward || null;
  }

  app.post("/api/customer/release-event/claim", buyer(async (user, res) => {
    const { rows: [active] } = await pool.query(`SELECT ${presentationFields} FROM rpm_release_events e
      WHERE id=$1 AND enabled AND published_at IS NOT NULL AND release_at<=now()
        AND NOT EXISTS (SELECT 1 FROM rpm_release_views v WHERE v.event_id=e.id AND v.user_id=$2)`, [officialEvent, user.id]);
    if (!active) return res.sendStatus(204);
    const reward = await savedReward(officialEvent, user);
    const { rowCount } = await pool.query(`INSERT INTO rpm_release_views(event_id,user_id)
      SELECT id,$2 FROM rpm_release_events WHERE id=$1 AND enabled AND published_at IS NOT NULL
      ON CONFLICT DO NOTHING`, [officialEvent, user.id]);
    if (!rowCount) return res.sendStatus(204);
    res.json({ event: active, rpName: user.rpName, reward });
  }));

  app.get("/api/customer/release-event/reward", buyer(async (user, res) => {
    const { rows: [event] } = await pool.query(`SELECT ${presentationFields} FROM rpm_release_events
      WHERE id=$1 AND published_at IS NOT NULL`, [officialEvent]);
    const reward = event && await savedReward(officialEvent, user);
    if (!reward) return res.sendStatus(204);
    res.json({ event, rpName: user.rpName, reward });
  }));

  app.get("/api/customer/release-event/notice", buyer(async (user, res) => {
    const { rows: [notice] } = await pool.query(`SELECT a.title,a.rich_html,a.published_at
      FROM rpm_workspace_announcement_recipients r JOIN rpm_workspace_announcements a ON a.id=r.announcement_id
      WHERE r.user_id=$1 AND a.id=COALESCE((SELECT announcement_id FROM rpm_release_events WHERE id=$2),
        (SELECT id FROM rpm_workspace_announcements WHERE id=$3),$2) AND a.published_at<=now() AND NOT a.draft AND a.archived_at IS NULL`,
    [user.id, officialEvent, deliveredAnnouncement]);
    if (!notice) return res.sendStatus(204);
    res.json(notice);
  }));
}

export function registerReleaseEventOwner(app, pool) {
  function owner(fn) {
    return async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!req.adminSessionVerified || !req.isOwner) return res.sendStatus(403);
      await fn(req, res);
    };
  }

  app.get(path, owner(async (_req, res) => {
    const { rows: [event] } = await pool.query(`SELECT ${fields},
      (SELECT count(*)::int FROM rpm_release_rewards WHERE event_id=e.id) AS eligible,
      (SELECT count(*)::int FROM rpm_release_rewards WHERE event_id=e.id) AS issued,
      (SELECT count(*)::int FROM rpm_release_views WHERE event_id=e.id) AS shown
      FROM rpm_release_events e WHERE e.id=$1`, [officialEvent]);
    const { rows: [notice] } = await pool.query(`SELECT a.id,a.published_at,
      (SELECT count(*)::int FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id) AS recipients
      FROM rpm_workspace_announcements a WHERE a.id IN ($1,$2) AND NOT a.draft AND a.published_at<=now()
      ORDER BY (a.id=$2) DESC LIMIT 1`, [officialEvent, deliveredAnnouncement]);
    res.json({ event: event || null, version, notice: notice || null });
  }));

  app.put(path, owner(async (req, res) => {
    const { version: label, release_at, greeting, animation_seconds } = req.body || {};
    const releaseDate = typeof release_at === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(release_at) && new Date(release_at);
    if (label !== version ||
        !releaseDate || !Number.isFinite(releaseDate.getTime()) || typeof greeting !== "string" ||
        greeting.length > 2000 || ![0, 4, 5, 6].includes(animation_seconds)) {
      return res.status(400).json({ error: "Проверьте версию, дату, текст и настройки анимации." });
    }
    await pool.query(`INSERT INTO rpm_release_events(id,version,release_at,greeting,animation_seconds)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET
      version=CASE WHEN rpm_release_events.published_at IS NULL THEN excluded.version ELSE rpm_release_events.version END,
      release_at=CASE WHEN rpm_release_events.published_at IS NULL THEN excluded.release_at ELSE rpm_release_events.release_at END,
      greeting=excluded.greeting, animation_seconds=excluded.animation_seconds`,
    [officialEvent, label, releaseDate, greeting.trim(), animation_seconds]);
    res.sendStatus(204);
  }));

  app.get(path + "/reward/:id", owner(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    const { rows: [reward] } = await pool.query(`SELECT r.reward_id,r.eligible_since,e.version,'verified' AS status,
        NULLIF(btrim(u.rp_nickname), '') AS "rpName"
      FROM rpm_release_rewards r JOIN rpm_release_events e ON e.id=r.event_id
      JOIN rpm_users u ON u.id=r.user_id WHERE r.reward_id=$1`, [req.params.id]);
    if (!reward) return res.sendStatus(404);
    res.json(reward);
  }));

  app.post(path + "/activate", owner(async (_req, res) => {
    const event = await activateOfficialRelease(pool);
    if (!event) return res.status(409).json({ error: "Сохраните настройки и укажите наступившую дату релиза." });
    res.json(event);
  }));

  app.post(path + "/disable", owner(async (_req, res) => {
    await pool.query("UPDATE rpm_release_events SET enabled=false WHERE id=$1", [officialEvent]);
    res.sendStatus(204);
  }));

  app.post(path + "/send", owner(async (req, res) => {
    const revision = process.env.RENDER_GIT_COMMIT;
    if (process.env.RENDER !== "true" || process.env.RENDER_EXTERNAL_HOSTNAME !== "rpm-attorney-assistant.onrender.com" ||
        !/^[a-f\d]{40}$/u.test(revision || "") || req.body?.revision !== revision) {
      return res.status(409).json({ error: "Требуется подтверждённая ревизия production Render." });
    }
    const result = await sendOfficialAnnouncement(pool);
    if (!result) return res.status(409).json({ error: "Проверьте дату и версию события." });
    res.json(result);
  }));
}

export async function activateOfficialRelease(pool) {
  const { rows: [event] } = await pool.query(`WITH notice AS (
    SELECT id,published_at,(SELECT count(*)::int FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id) AS recipients
    FROM rpm_workspace_announcements a WHERE id IN ($1,$2) AND NOT draft AND published_at<=now()
    ORDER BY (id=$2) DESC LIMIT 1
  ), activated AS (
    INSERT INTO rpm_release_events(id,version,release_at,greeting,animation_seconds,enabled,published_at,announcement_id,recipient_count)
    SELECT $1,$3,coalesce(n.published_at,e.release_at),coalesce(e.greeting,$4),coalesce(e.animation_seconds,5),
      true,statement_timestamp(),n.id,n.recipients
    FROM (SELECT 1) seed LEFT JOIN rpm_release_events e ON e.id=$1 LEFT JOIN notice n ON true
    WHERE coalesce(n.published_at,e.release_at)<=now()
    ON CONFLICT(id) DO UPDATE SET enabled=true,
      published_at=coalesce(rpm_release_events.published_at,excluded.published_at),
      announcement_id=coalesce(rpm_release_events.announcement_id,excluded.announcement_id),
      recipient_count=coalesce(rpm_release_events.recipient_count,excluded.recipient_count),
      release_at=CASE WHEN rpm_release_events.published_at IS NULL THEN excluded.release_at ELSE rpm_release_events.release_at END
    RETURNING id,release_at,published_at,announcement_id
  ), awards AS (
    INSERT INTO rpm_release_rewards(event_id,user_id,eligible_since)
    SELECT e.id,o.user_id,min(o.confirmed_at)
    FROM activated e JOIN rpm_orders o ON o.status='confirmed' AND o.confirmed_at<e.release_at
    JOIN rpm_users u ON u.id=o.user_id AND u.role='customer'
    WHERE e.published_at=statement_timestamp()
    GROUP BY e.id,o.user_id ON CONFLICT DO NOTHING
  )
  SELECT published_at,announcement_id FROM activated`, [officialEvent, deliveredAnnouncement, version, greeting]);
  return event || null;
}

export async function sendOfficialAnnouncement(pool) {
  const { rows: [result] } = await pool.query(`WITH claim AS (
    UPDATE rpm_release_events SET announcement_id=$1,
      recipient_count=(SELECT count(*) FROM rpm_users WHERE role='customer')
    WHERE id=$1 AND announcement_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM rpm_workspace_announcements WHERE id IN ($1,$2))
    RETURNING recipient_count
  ), news AS (
    INSERT INTO rpm_workspace_announcements(id,title,body,rich_html,metadata,draft,published_at)
    SELECT $1,$3,$4,$5,'{"category":"Релиз","priority":"important","href":"/updates","audience":"buyers"}',false,now()
    FROM claim RETURNING id,published_at
  ), delivery AS (
    INSERT INTO rpm_workspace_announcement_recipients(announcement_id,user_id)
    SELECT news.id,u.id FROM news CROSS JOIN rpm_users u WHERE u.role='customer'
  )
  SELECT published_at,recipient_count FROM claim CROSS JOIN news`, [officialEvent,deliveredAnnouncement,noticeTitle,announcement.plain,announcement.html]);
  return result || null;
}
