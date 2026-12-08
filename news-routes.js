import { randomUUID } from "node:crypto";
import { categories, renderNews, snowflake, uuid, validateNews } from "./news-content.js";
import { enqueueNews, newsOperation, saveOwnedNews, transaction } from "./news-store.js";
import { historicalNews, withHistoricalCopy } from "./news-history.js";

export function registerNewsRoutes(app, pool, integration, requireOwner) {
  const path = "/api/owner/community-news";
  const owner = (req,res,next) => {
    res.set("Cache-Control","no-store");
    if (!req.adminSessionVerified) return res.sendStatus(403);
    if (req.method !== "GET") {
      const expected = req.protocol + "://" + req.get("host");
      if (req.get("origin") !== expected || !req.is("application/json")) return res.sendStatus(403);
    }
    return requireOwner(req,res,next);
  };
  app.use(path,owner);

  app.get(path,async (_req,res) => {
    const { rows } = await pool.query(`SELECT n.*,j.status AS sync_status,j.error_code,
      coalesce(n.source_message_id,p.message_id) AS message_id,
      coalesce(n.guild_id,p.guild_id) AS message_guild,
      coalesce(n.channel_id,p.channel_id) AS message_channel
      FROM rpm_news n LEFT JOIN rpm_news_discord_jobs j ON j.news_id=n.id
      LEFT JOIN rpm_news_discord_parts p ON p.news_id=n.id AND p.part=0
      ORDER BY n.updated_at DESC LIMIT 200`);
    res.json({ rows:rows.map(withHistoricalCopy),categories });
  });

  app.get(path + "/:id/revisions",async (req,res) => {
    if (!uuid(req.params.id)) return res.sendStatus(404);
    const { rows } = await pool.query(`SELECT action,actor,snapshot,created_at FROM rpm_news_operations
      WHERE news_id=$1 ORDER BY id DESC LIMIT 100`,[req.params.id]);
    res.json(rows);
  });

  app.post(path + "/preview",(req,res) => {
    const news = validateNews(req.body);
    if (!news) return res.sendStatus(400);
    res.json({ html:renderNews({ ...news,id:"preview",published_at:new Date() }) });
  });

  app.put(path + "/items/:id",async (req,res) => {
    const { state,site,discord,notice,versionAt } = req.body || {};
    const input = validateNews(req.body, { draft:state === "draft" || state === "archived" });
    if (!input || !uuid(req.params.id) || !["draft","published","archived"].includes(state) ||
        ![site,discord,notice].every(value => typeof value === "boolean") ||
        (versionAt !== null && (typeof versionAt !== "string" || !/^\d{1,20}$/u.test(versionAt))) ||
        (state === "published" && !site && !discord && !notice)) return res.sendStatus(400);
    const id = await transaction(pool,db => saveOwnedNews(db,req.params.id,versionAt,input,
      { state,site,discord,notice },req.userId));
    if (!id) return res.sendStatus(409);
    res.json({ id });
  });

  app.get(path + "/discord",async (_req,res) => {
    const { rows:[stats] } = await pool.query(`SELECT
      (SELECT count(*)::int FROM rpm_news n LEFT JOIN rpm_news_discord_jobs j ON j.news_id=n.id
        WHERE j.status='synced' OR n.origin='discord') AS synced,
      (SELECT max(last_sync) FROM (SELECT synced_at AS last_sync FROM rpm_news_discord_jobs
        UNION ALL SELECT updated_at FROM rpm_news WHERE origin='discord') times) AS last_sync,
      count(*) FILTER(WHERE error_code IS NOT NULL)::int AS errors,
      count(*) FILTER(WHERE status='pending')::int AS pending
      FROM rpm_news_discord_jobs`);
    res.json({ ...await integration.status(),...stats,historyCount:historicalNews.length });
  });

  app.put(path + "/discord/settings",async (req,res) => {
    const { enabled,editors } = req.body || {};
    if (typeof enabled !== "boolean" || !Array.isArray(editors) || editors.length > 100 ||
        !editors.every(snowflake)) return res.sendStatus(400);
    await pool.query("UPDATE rpm_discord_settings SET enabled=$1,editors=$2 WHERE singleton",[enabled,[...new Set(editors)]]);
    res.sendStatus(204);
  });

  app.post(path + "/discord/check",async (_req,res) => {
    try { res.json(await integration.status(true)); }
    catch { res.status(503).json({ error:"Канал недоступен. Проверьте конфигурацию и права бота." }); }
  });

  app.post(path + "/discord/test",async (_req,res) => {
    try {
      if (!await integration.test()) return res.sendStatus(409);
      res.sendStatus(204);
    } catch { res.sendStatus(503); }
  });

  app.post(path + "/discord/retry",async (_req,res) => {
    const { rowCount } = await pool.query(`UPDATE rpm_news_discord_jobs SET status='pending',attempts=0,
      next_at=now(),error_code=NULL WHERE status='failed' OR (status='pending' AND error_code IS NOT NULL)`);
    res.json({ queued:rowCount });
  });

  app.post(path + "/discord/history",async (req,res) => {
    const status = await integration.status();
    if (!status.enabled || !status.content) return res.status(409).json({
      error:"Для сверки существующих сообщений при импорте истории нужен Message Content Intent."
    });
    const queued = await transaction(pool,async db => {
      let count = 0;
      for (const entry of historicalNews) {
        const { rows:[row] } = await db.query(`INSERT INTO rpm_news(id,title,body,category,version,origin,state,on_discord,
          origin_key,published_at) VALUES($1,$2,$3,$4,$5,'history','published',true,$6,$7)
          ON CONFLICT(origin_key) DO NOTHING RETURNING id`,
        [randomUUID(),entry.title,entry.body,entry.category,entry.version,"history:" + entry.version,entry.date]);
        if (!row) continue;
        await enqueueNews(db,row.id);
        await newsOperation(db,row.id,"history_queued",req.userId);
        count++;
      }
      return count;
    });
    res.json({ queued });
  });
}
