import { cleanAnnouncement } from "./rich-announcements.js";

export async function transaction(pool, action) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await action(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function newsOperation(db, id, action, actor = null) {
  await db.query(`INSERT INTO rpm_news_operations(news_id,action,actor,snapshot)
    SELECT id,$2,$3,to_jsonb(rpm_news) FROM rpm_news WHERE id=$1`, [id, action, actor]);
}

export async function enqueueNews(db, id) {
  await db.query(`INSERT INTO rpm_news_discord_jobs(news_id) VALUES($1) ON CONFLICT(news_id)
    DO UPDATE SET status='pending', attempts=0, next_at=now(), error_code=NULL, edit_only=false`, [id]);
}

export async function saveOwnedNews(db, id, versionAt, input, flags, actor) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
  const { rows: [old] } = await db.query("SELECT * FROM rpm_news WHERE id=$1 FOR UPDATE", [id]);
  if ((old ? String(old.revision) : null) !== versionAt) return null;
  if (old?.origin === "discord") {
    if (flags.state !== "archived") return null;
    await db.query("UPDATE rpm_news SET state='archived',updated_at=clock_timestamp(),revision=revision+1 WHERE id=$1", [id]);
    await newsOperation(db, id, "archived", actor);
    return id;
  }
  if (old?.origin === "history" && old.source_message_id && flags.state === "published") return null;
  const { title, body, category, version, images } = input;
  await db.query(`INSERT INTO rpm_news(id,title,body,category,version,images,origin,state,on_site,on_discord,published_at)
    VALUES($1,$2,$3,$4,$5,$6,'site',$7,$8,$9,CASE WHEN $7='published' THEN now() END)
    ON CONFLICT(id) DO UPDATE SET title=$2,body=$3,category=$4,version=$5,images=$6,state=$7,
      on_site=$8,on_discord=$9,updated_at=clock_timestamp(),revision=rpm_news.revision+1,
      published_at=coalesce(rpm_news.published_at,excluded.published_at)`,
  [id,title,body,category,version,images,flags.state,flags.site,flags.discord]);
  if (flags.notice && flags.state === "published" && !old?.notice_sent_at && (!old || old.origin === "site")) {
    const notice = cleanAnnouncement(body, "markdown");
    await db.query(`INSERT INTO rpm_workspace_announcements(id,title,body,rich_html,metadata,draft,published_at)
      VALUES($1,$2,$3,$4,$5,false,now())`, [id,title,notice.plain,notice.html,{
        audience:"buyers", href:flags.site ? "/updates#news-" + id : ""
      }]);
    await db.query(`INSERT INTO rpm_workspace_announcement_recipients(announcement_id,user_id)
      SELECT $1,id FROM rpm_users WHERE role='customer' AND status='active'`, [id]);
    await db.query("UPDATE rpm_news SET notice_sent_at=now() WHERE id=$1", [id]);
    await newsOperation(db,id,"buyers_notified",actor);
  }
  if ((flags.state === "published" && flags.discord) || (old?.on_discord && old.state !== "draft")) {
    await enqueueNews(db,id);
  }
  await newsOperation(db,id,flags.state,actor);
  return id;
}
