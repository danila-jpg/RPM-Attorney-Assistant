import { cleanAnnouncement } from "./rich-announcements.js";

const endpoint = "/api/workspace/rich-announcements";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const audiences = ["buyers","active","expired","admins","specific"];
const recipientSql = `SELECT u.id FROM rpm_users u WHERE u.status='active' AND (
  ($1='admins' AND u.role='admin') OR ($1='specific' AND lower(u.username)=ANY($2::text[])) OR
  (u.role='customer' AND ($1='buyers' OR
    ($1='active' AND EXISTS (SELECT 1 FROM rpm_licenses l WHERE l.user_id=u.id AND l.status='active' AND l.expires_at>now())) OR
    ($1='expired' AND EXISTS (SELECT 1 FROM rpm_licenses l WHERE l.user_id=u.id AND l.expires_at<=now())
      AND NOT EXISTS (SELECT 1 FROM rpm_licenses l WHERE l.user_id=u.id AND l.status='active' AND l.expires_at>now())))))`;

export function registerRichAnnouncements(app,pool,route) {
  const owner = fn => route(async (req,res) => {
    if (!req.isOwner || !req.adminSessionVerified) return res.sendStatus(403);
    res.set("Cache-Control","no-store");
    return fn(req,res);
  });
  const clean = (req,res) => {
    const {source,format} = req.body || {};
    if (typeof source !== "string" || source.length > 24000 || !["html","markdown"].includes(format)) {
      res.status(400).json({error:"Проверьте формат и размер текста."});
      return null;
    }
    return cleanAnnouncement(source,format);
  };
  const recipients = ({audience,usernames}) => {
    if (!audiences.includes(audience) || !Array.isArray(usernames) || usernames.length>200 ||
      usernames.some(name=>typeof name!=="string" || !/^[a-z0-9_.-]{1,32}$/iu.test(name))) return null;
    return [audience,usernames.map(name=>name.toLowerCase())];
  };
  app.post(endpoint+"/preview",owner((req,res) => {
    const value = clean(req,res);
    if (value) res.json(value);
  }));
  app.post(endpoint+"/audience",owner(async (req,res) => {
    const params = recipients(req.body || {});
    if (!params) return res.sendStatus(400);
    const {rows:[result]} = await pool.query("SELECT count(*)::int AS total FROM ("+recipientSql+") recipients",params);
    res.json(result);
  }));
  app.get(endpoint+"/templates",owner(async (req,res) => {
    const {rows} = await pool.query("SELECT title,rich_html FROM rpm_workspace_announcement_templates WHERE user_id=$1 ORDER BY title LIMIT 100",[req.userId]);
    res.json(rows);
  }));
  app.post(endpoint+"/templates",owner(async (req,res) => {
    const value = clean(req,res);
    if (!value) return;
    const title = req.body.title?.trim?.();
    if (!title || title.length > 100 || !value.plain) return res.sendStatus(400);
    await pool.query(`INSERT INTO rpm_workspace_announcement_templates(user_id,title,rich_html) VALUES($1,$2,$3)
      ON CONFLICT(user_id,title) DO UPDATE SET rich_html=EXCLUDED.rich_html`,[req.userId,title,value.html]);
    res.sendStatus(204);
  }));
  app.get(endpoint,owner(async (_req,res) => {
    const {rows} = await pool.query(`SELECT a.*,
      (SELECT count(*)::int FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id) AS recipient_count,
      (SELECT count(*)::int FROM rpm_workspace_notification_reads n WHERE n.notification_id='system:'||a.id::text) AS read_count
      FROM rpm_workspace_announcements a ORDER BY published_at DESC,id DESC LIMIT 200`);
    res.json(rows);
  }));
  app.get(endpoint+"/:id/history",owner(async (req,res) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    const {rows} = await pool.query("SELECT actor,snapshot,created_at FROM rpm_workspace_announcement_revisions WHERE announcement_id=$1 ORDER BY id DESC LIMIT 100",[req.params.id]);
    res.json(rows);
  }));
  app.put(endpoint+"/:id",owner(async (req,res) => {
    const value = clean(req,res);
    if (!value) return;
    const {title,category="",icon="",priority="normal",href="",publishAt="", audience,usernames,confirmed=false} = req.body;
    let {draft=true} = req.body;
    const params = recipients({audience,usernames});
    if (!uuid.test(req.params.id) || typeof draft !== "boolean" || !params ||
      ![title,category,icon,href,publishAt].every(value=>typeof value==="string") || !title.trim() || title.length>240 ||
      category.length>70 || icon.length>16 || !["normal","important"].includes(priority) ||
      (href && !/^\/(?!\/)[a-z0-9/?=&%#_.-]{0,250}$/iu.test(href)) ||
      (publishAt && (!/^\d{4}-\d{2}-\d{2}T/gu.test(publishAt) || !Number.isFinite(Date.parse(publishAt))))) return res.sendStatus(400);
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[req.params.id]);
      const {rows:[old]} = await db.query("SELECT * FROM rpm_workspace_announcements WHERE id=$1 FOR UPDATE",[req.params.id]);
      const firstPublish = !draft && (!old || old.draft);
      if (firstPublish && (!confirmed || !value.plain)) {
        await db.query("ROLLBACK");
        return res.status(400).json({error:"Проверьте текст и подтвердите публикацию."});
      }
      const metadata = {category,icon,priority,href,audience};
      if (old && !old.draft) {
        metadata.audience = old.metadata.audience;
        draft = false;
      }
      if (old) await db.query("INSERT INTO rpm_workspace_announcement_revisions(announcement_id,actor,snapshot) VALUES($1,$2,$3)",
        [req.params.id,req.userId,old]);
      await db.query(`INSERT INTO rpm_workspace_announcements(id,title,body,rich_html,metadata,draft,published_at)
        VALUES($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz,now()))
        ON CONFLICT(id) DO UPDATE SET title=$2,body=$3,rich_html=$4,metadata=$5,draft=$6,edited_at=now(),
        published_at=CASE WHEN rpm_workspace_announcements.draft THEN COALESCE($7::timestamptz,now()) ELSE rpm_workspace_announcements.published_at END`,
      [req.params.id,title.trim(),value.plain,value.html,metadata,draft,publishAt || null]);
      if (firstPublish) {
        const {rowCount} = await db.query("INSERT INTO rpm_workspace_announcement_recipients(announcement_id,user_id) SELECT $3,id FROM ("+recipientSql+") recipients ON CONFLICT DO NOTHING",[...params,req.params.id]);
        if (!rowCount) {
          await db.query("ROLLBACK");
          return res.status(400).json({error:"У выбранной группы нет получателей."});
        }
      }
      await db.query("COMMIT");
      res.json({id:req.params.id,draft});
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
  }));
}
