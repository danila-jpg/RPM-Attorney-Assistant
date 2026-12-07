import { readFileSync } from "node:fs";
import { cleanAnnouncement } from "./rich-announcements.js";
import { defaultDiscord } from "./public-release.js";

export const officialEvent = "e8f801f3-6eb5-483c-a71b-e11230dbc3e0";
const path = "/api/owner/release-event";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
const presentationFields = "id, version, release_at, greeting, animation_seconds";
const fields = presentationFields + ", enabled, published_at, recipient_count";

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

  async function issueReward(id, user) {
    const { rows: [reward] } = await pool.query(`INSERT INTO rpm_release_rewards(event_id, user_id, eligible_since)
      SELECT e.id, $2, min(o.confirmed_at)
      FROM rpm_release_events e JOIN rpm_orders o ON o.user_id=$2
      WHERE e.id=$1 AND o.status='confirmed' AND o.confirmed_at<e.release_at
      GROUP BY e.id ON CONFLICT(event_id,user_id) DO NOTHING
      RETURNING reward_id, eligible_since, 'verified' AS status`, [id, user.id]);
    return reward || savedReward(id, user);
  }

  app.post("/api/customer/release-event/claim", buyer(async (user, res) => {
    const { rows: [active] } = await pool.query(`SELECT ${presentationFields} FROM rpm_release_events e
      WHERE id=$1 AND enabled AND published_at IS NOT NULL AND release_at<=now()
        AND NOT EXISTS (SELECT 1 FROM rpm_release_views v WHERE v.event_id=e.id AND v.user_id=$2)`, [officialEvent, user.id]);
    if (!active) return res.sendStatus(204);
    const reward = await issueReward(officialEvent, user);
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
      WHERE r.user_id=$1 AND a.id=$2 AND a.published_at<=now() AND NOT a.draft AND a.archived_at IS NULL`,
    [user.id, officialEvent]);
    if (!notice) return res.sendStatus(204);
    res.json(notice);
  }));
}

export function registerReleaseEventOwner(app, pool) {
  const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  function owner(fn) {
    return async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!req.adminSessionVerified || !req.isOwner) return res.sendStatus(403);
      await fn(req, res);
    };
  }

  app.get(path, owner(async (_req, res) => {
    const { rows: [event] } = await pool.query(`SELECT ${fields},
      (SELECT count(DISTINCT o.user_id)::int FROM rpm_orders o JOIN rpm_users u ON u.id=o.user_id
        WHERE u.role='customer' AND o.status='confirmed' AND o.confirmed_at<e.release_at) AS eligible,
      (SELECT count(*)::int FROM rpm_release_rewards WHERE event_id=e.id) AS issued,
      (SELECT count(*)::int FROM rpm_release_views WHERE event_id=e.id) AS shown
      FROM rpm_release_events e WHERE e.id=$1`, [officialEvent]);
    res.json({ event: event || null, version });
  }));

  app.put(path, owner(async (req, res) => {
    const { version: label, release_at, greeting, animation_seconds, enabled } = req.body || {};
    const releaseDate = typeof release_at === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(release_at) && new Date(release_at);
    if (typeof label !== "string" || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/u.test(label) ||
        !releaseDate || !Number.isFinite(releaseDate.getTime()) || typeof greeting !== "string" ||
        greeting.length > 2000 || ![0, 4, 5, 6].includes(animation_seconds) || typeof enabled !== "boolean") {
      return res.status(400).json({ error: "Проверьте версию, дату, текст и настройки анимации." });
    }
    await pool.query(`INSERT INTO rpm_release_events(id,version,release_at,greeting,animation_seconds)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET
      version=CASE WHEN rpm_release_events.published_at IS NULL THEN excluded.version ELSE rpm_release_events.version END,
      release_at=CASE WHEN rpm_release_events.published_at IS NULL THEN excluded.release_at ELSE rpm_release_events.release_at END,
      greeting=excluded.greeting, animation_seconds=excluded.animation_seconds,
      enabled=$6 AND rpm_release_events.published_at IS NOT NULL`,
    [officialEvent, label, releaseDate, greeting.trim(), animation_seconds, enabled]);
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

  app.post(path + "/publish", owner(async (req, res) => {
    const revision = process.env.RENDER_GIT_COMMIT;
    if (process.env.RENDER !== "true" || process.env.RENDER_EXTERNAL_HOSTNAME !== "rpm-attorney-assistant.onrender.com" ||
        !/^[a-f\d]{40}$/u.test(revision || "") || req.body?.revision !== revision) {
      return res.status(409).json({ error: "Требуется подтверждённая ревизия production Render." });
    }
    const result = await publishOfficialRelease(pool, version);
    if (!result) return res.status(409).json({ error: "Проверьте дату и версию события." });
    res.json(result);
  }));
}

export async function publishOfficialRelease(pool, version) {
  const { rows: [result] } = await pool.query(`WITH event AS (
      UPDATE rpm_release_events SET published_at=now(), enabled=true,
        recipient_count=(SELECT count(*) FROM rpm_users WHERE role='customer')
      WHERE id=$1 AND published_at IS NULL AND release_at<=now() AND version=$2
      RETURNING id,release_at,published_at,recipient_count
    ), awards AS (
      INSERT INTO rpm_release_rewards(event_id,user_id,eligible_since)
      SELECT e.id,o.user_id,min(o.confirmed_at)
      FROM event e JOIN rpm_orders o ON o.status='confirmed' AND o.confirmed_at<e.release_at
      JOIN rpm_users u ON u.id=o.user_id AND u.role='customer'
      GROUP BY e.id,o.user_id ON CONFLICT DO NOTHING
    ), news AS (
      INSERT INTO rpm_workspace_announcements(id,title,body,rich_html,metadata,draft,published_at)
      SELECT id,$3,$4,$5,'{"category":"Релиз","icon":"�","priority":"important","href":"/updates","audience":"buyers"}',false,published_at
      FROM event RETURNING id
    ), delivery AS (
      INSERT INTO rpm_workspace_announcement_recipients(announcement_id,user_id)
      SELECT news.id,u.id FROM news CROSS JOIN rpm_users u WHERE u.role='customer'
    )
    SELECT published_at,recipient_count FROM event`, [officialEvent,version,noticeTitle,announcement.plain,announcement.html]);
  if (result) return result;
  const { rows: [previous] } = await pool.query(`SELECT published_at,recipient_count
    FROM rpm_release_events WHERE id=$1 AND published_at IS NOT NULL`, [officialEvent]);
  return previous || null;
}
