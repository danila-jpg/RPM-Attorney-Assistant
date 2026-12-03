import { checksum, compareSources, currentCatalog, decodeOriginal, describeSource, indexSource, searchCatalog } from "./legislative-catalog.js";
import { requestLimit } from "./request-limits.js";
import { randomUUID } from "node:crypto";
import { geminiFailure } from "./gemini-completion.js";
import { compareRevisions } from "./law-revisions.js";
import { canEdit } from "./legislative-editor.js";
import { documentDisplayText, searchableEntries } from "./documents.js";

const publicStatus = "status IN ('received','confirmed','archived')";
const validHash = value => /^[a-f0-9]{64}$/u.test(value || "");
const validDate = value => !value || (/^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const noCache = (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
const bad = (res, message) => res.status(400).json({ error: message });

async function updateSource(pool, sourceId, callback) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [sourceId]);
    const result = await callback(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { db.release(); }
}

export function registerLegislativeRoutes(app, { pool, requireOwner, loadLaws, loadLegacyLaws, getDocuments, makeLaw, review, legislativeAccess,
  limiter = (_bucket, count, duration) => requestLimit(count, duration) }) {
  const getRevision = async (sha, owner = false) => validHash(sha)
    ? (await pool.query(`SELECT * FROM rpm_legislative_sources WHERE sha256=$1 ${owner ? "" : "AND " + publicStatus}`, [sha])).rows[0]
    : null;
  app.use(["/api/legislative", "/api/owner/legislative"], noCache);
  app.get("/api/legislative", async (req, res) => {
    const rows = await currentCatalog(pool);
    const favorites = await pool.query("SELECT sha256,anchor FROM rpm_legislative_favorites WHERE user_id=$1", [req.userId]);
    res.json({ sources: rows.map(describeSource), favorites: favorites.rows, results: searchCatalog(rows, String(req.query.q || "").slice(0, 300)) });
  });
  const detail = owner => async (req, res) => {
    const row = await getRevision(req.params.sha, owner);
    if (!row) return res.sendStatus(404);
    const { rows } = await pool.query(`SELECT sha256,status,created_at,metadata FROM rpm_legislative_sources
      WHERE source_id=$1 ${owner ? "" : "AND " + publicStatus} ORDER BY created_at DESC`, [row.source_id]);
    const history = owner ? (await pool.query(`SELECT action,actor,metadata,created_at
      FROM rpm_legislative_history WHERE sha256=$1 ORDER BY id DESC`, [row.sha256])).rows : undefined;
    let legacy;
    if (owner && row.kind === "IC") {
      const laws = await loadLegacyLaws();
      legacy = [...getDocuments(laws), ...(laws.archivedDocuments || [])].find(doc => doc && doc.status !== "draft" &&
        (doc.id === row.source_id || doc.documentId === row.source_id || (row.source_id === "state-organizations" && /о государственных организациях/iu.test(doc.name))));
    }
    res.json({ source: describeSource(row), original: decodeOriginal(row.original), provisions: indexSource(row), revisions: rows, history,
      legacy: legacy ? { name: legacy.name, original:documentDisplayText(legacy), changes: compareRevisions(legacy, makeLaw(row)) } : undefined });
  };
  app.get("/api/legislative/revisions/:sha", detail(false));
  app.get("/api/legislative/revisions/:sha/original", async (req, res) => {
    const row = await getRevision(req.params.sha);
    if (!row) return res.sendStatus(404);
    res.set({ "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="rpm-source.txt"', "X-Content-Type-Options": "nosniff" }).send(row.original);
  });
  const comparison = owner => async (req, res) => {
    const [before, after] = await Promise.all([getRevision(req.query.before, owner), getRevision(req.query.after, owner)]);
    if (!before || !after || before.source_id !== after.source_id) return bad(res, "Выберите две редакции одного источника.");
    const related = [
      ...getDocuments(await loadLaws()).filter(doc => doc.id !== before.source_id).map(doc => doc.name),
      ...(await currentCatalog(pool)).filter(row => row.kind === "OOC" && row.source_id !== before.source_id).map(row => row.metadata.title)
    ];
    res.json({ changes: compareSources(before, after, related), recheckSuggested: before.sha256 !== after.sha256 });
  };
  app.get("/api/legislative/compare", comparison(false));
  app.put("/api/legislative/favorites/:sha/:anchor", async (req, res) => {
    const { sha, anchor } = req.params;
    const row = await getRevision(sha);
    if (!row || !indexSource(row).some(entry => entry.id === anchor)) return res.sendStatus(404);
    if (typeof req.body?.saved !== "boolean") return bad(res, "Укажите состояние избранного.");
    await pool.query(req.body.saved
      ? "INSERT INTO rpm_legislative_favorites(user_id,sha256,anchor) VALUES($1,$2,$3) ON CONFLICT DO NOTHING"
      : "DELETE FROM rpm_legislative_favorites WHERE user_id=$1 AND sha256=$2 AND anchor=$3", [req.userId, sha, anchor]);
    res.sendStatus(204);
  });
  app.post("/api/legislative/review", legislativeAccess, limiter("legislative_legacy_review", 8, 60000), async (req, res) => {
    if (!canEdit(req.legislativeRole)) return res.sendStatus(403);
    const { text, mode, server } = req.body || {};
    if (typeof text !== "string" || !text.trim() || text.length > 24000 || !["review", "draft"].includes(mode) ||
        typeof server !== "string" || !server.trim() || server.length > 100) return bad(res, "Укажите сервер и текст до 24 000 символов.");
    let report;
    try {
      report = await review({ text, mode, server: server.trim() });
    } catch (error) {
      const failure = geminiFailure(error);
      console.error("Legislative review failed", failure.diagnostic);
      return res.status(failure.status).json({ error: failure.message });
    }
    const id = randomUUID();
    await pool.query("INSERT INTO rpm_legislative_bills(id,user_id,bill,server,mode,report) VALUES($1,$2,$3,$4,$5,$6)",
      [id, req.userId, text, server.trim(), mode, report]);
    res.json({ ...report, id });
  });
  app.get("/api/legislative/bills", async (req, res) => {
    const { rows } = await pool.query(`SELECT id,left(bill,100) AS title,mode,server,created_at,report->'catalog' AS catalog
      FROM rpm_legislative_bills WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [req.userId]);
    const catalog = catalogState(await currentCatalog(pool));
    res.json(rows.map(({ catalog: reviewed, ...bill }) => ({ ...bill, recheckSuggested: catalog !== reviewed })));
  });
  app.get("/api/legislative/bills/:id", async (req, res) => {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(req.params.id)) return res.sendStatus(404);
    const { rows: [bill] } = await pool.query(`SELECT bill,server,mode,report FROM rpm_legislative_bills
      WHERE user_id=$1 AND id=$2`, [req.userId, req.params.id]);
    if (!bill) return res.sendStatus(404);
    res.json({ ...bill, recheckSuggested: bill.report.catalog !== catalogState(await currentCatalog(pool)) });
  });
  app.get("/api/owner/legislative", requireOwner, async (_req, res) => {
    const { rows } = await pool.query("SELECT * FROM rpm_legislative_sources ORDER BY source_id,created_at DESC");
    const laws = await loadLaws();
    const library = getDocuments(laws).filter(doc => ["law","charter","policy"].includes(doc.type) && !doc.managedSource);
    res.json([...rows.map(row => {
      const entries = indexSource(row);
      return {...describeSource(row),updatedAt:row.updated_at || row.created_at,
        chapterCount:new Set(entries.map(item=>item.chapter).filter(Boolean)).size,
        articleCount:entries.filter(item=>item.kind==="article").length};
    }),...library.map(doc => {
      const entries = searchableEntries(doc);
      return {id:doc.id,title:doc.name,kind:"IC",documentType:doc.type,category:doc.category || doc.organization,
        status:"library",revision:doc.revision,updatedAt:doc.addedAt,server:doc.server,
        chapterCount:new Set(entries.map(item=>item.chapter).filter(Boolean)).size,
        articleCount:entries.filter(item=>item.kind==="article").length};
    })]);
  });
  app.get("/api/owner/legislative/library/:id", requireOwner, async (req,res) => {
    const doc = getDocuments(await loadLaws()).find(item=>item.id===req.params.id && ["law","charter","policy"].includes(item.type));
    if (!doc) return res.sendStatus(404);
    res.json({original:documentDisplayText(doc),title:doc.name});
  });
  app.get("/api/owner/legislative/revisions/:sha", requireOwner, detail(true));
  app.get("/api/owner/legislative/compare", requireOwner, comparison(true));
  app.post("/api/owner/legislative", requireOwner, async (req, res) => {
    const { sourceId = "source-" + randomUUID(), kind, file, title, category, server, approved, effective, url, documentType = "law" } = req.body || {};
    if (typeof sourceId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/u.test(sourceId) || !["IC", "OOC"].includes(kind) ||
        !["law","charter","policy"].includes(documentType) ||
        typeof file !== "string" || file.length > 1400000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(file) ||
        ![title, category, server, approved, effective, url].every(value => typeof value === "string" && value.length <= 500) ||
        !title.trim() || !category.trim() || !validDate(approved) || !validDate(effective) || (url && !/^https?:\/\/[^\s]+$/iu.test(url))) {
      return bad(res, "Проверьте реквизиты и исходный UTF‑8 TXT.");
    }
    const original = Buffer.from(file, "base64");
    if (!original.length || original.length > 1000000 || original.toString("base64") !== file) return bad(res, "Некорректный файл.");
    let decoded;
    try { decoded = decodeOriginal(original); } catch { return bad(res, "Файл должен быть в UTF‑8."); }
    if (!decoded.trim() || decoded.includes("\0")) return bad(res, "Файл не содержит допустимого текста.");
    const sha = checksum(original);
    const metadata = { title, category, server, approved, effective, url, documentType };
    if (!indexSource({ source_id: sourceId, kind, metadata, original, sha256: sha }).length) return bad(res, "Положения не распознаны.");
    const result = await updateSource(pool, sourceId, db => db.query(`WITH inserted AS (
      INSERT INTO rpm_legislative_sources(source_id,sha256,kind,metadata,original,status)
      SELECT $1,$2,$3,$4,$5,'pending' WHERE NOT EXISTS (
        SELECT 1 FROM rpm_legislative_sources WHERE source_id=$1 AND kind<>$3)
      ON CONFLICT (sha256) DO NOTHING RETURNING sha256
    ) INSERT INTO rpm_legislative_history(sha256,actor,action,metadata)
      SELECT sha256,$6,'uploaded',$4 FROM inserted RETURNING sha256`, [sourceId, sha, kind, metadata, original, req.userId]));
    if (!result.rowCount) return res.status(409).json({ error: "Файл уже загружен или тип источника отличается." });
    res.status(201).json({ sha256: sha });
  });
  app.patch("/api/owner/legislative/revisions/:sha", requireOwner, async (req, res) => {
    const { action, server, category, approved, effective, title, url } = req.body || {};
    if (!["confirm", "archive", "reindex", "metadata"].includes(action)) return bad(res, "Неизвестное действие.");
    if (action === "metadata" && (![server, category, approved, effective].every(value => typeof value === "string" && value.length <= 500) ||
        !category.trim() || !validDate(approved) || !validDate(effective) ||
        (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 500)) ||
        (url !== undefined && (typeof url !== "string" || url.length > 500 || (url && !/^https?:\/\/[^\s]+$/iu.test(url)))))) return bad(res, "Проверьте реквизиты.");
    const row = await getRevision(req.params.sha, true);
    if (!row) return res.sendStatus(404);
    const updated = await updateSource(pool, row.source_id, async db => {
      const { rows: [current] } = await db.query("SELECT status,metadata FROM rpm_legislative_sources WHERE sha256=$1", [row.sha256]);
      if (action === "confirm" || (action === "metadata" && current.status === "confirmed")) {
        const applicable = action === "confirm" ? current.metadata : {server,effective};
        if (!applicable.server?.trim() || !applicable.effective || applicable.effective > new Date().toISOString().slice(0,10)) return false;
        if (row.kind === "IC" && !/^(?:rpm\s+)?south$/iu.test(applicable.server.trim())) return false;
      }
      if (action === "confirm") {
        await db.query(`WITH archived AS (
          UPDATE rpm_legislative_sources SET status='archived' WHERE source_id=$1 AND sha256<>$2
          AND status IN ('received','confirmed') RETURNING sha256,metadata
        ) INSERT INTO rpm_legislative_history(sha256,actor,action,metadata)
          SELECT sha256,$3,'archive',metadata FROM archived`, [row.source_id, row.sha256, req.userId]);
      }
      if (action === "reindex") {
        if (checksum(row.original) !== row.sha256) throw new Error("Stored source failed its checksum");
        indexSource(row);
      }
      const state = action === "confirm" ? "confirmed" : action === "archive" ?
        (["pending", "withdrawn"].includes(current.status) ? "withdrawn" : "archived") : null;
      await db.query(`WITH changed AS (UPDATE rpm_legislative_sources
        SET status=COALESCE($2,status), metadata=metadata || $3::jsonb WHERE sha256=$1 RETURNING sha256,metadata)
        INSERT INTO rpm_legislative_history(sha256,actor,action,metadata) SELECT sha256,$4,$5,metadata FROM changed`,
      [row.sha256, state, action === "metadata" ? { server, category, approved, effective,
        ...(title === undefined ? {} : {title:title.trim()}), ...(url === undefined ? {} : {url}) } : {}, req.userId, action]);
      return true;
    });
    if (!updated) return bad(res,"Для активации укажите сервер и наступившую дату вступления в силу. Рабочая база IC предназначена для RPM SOUTH.");
    res.json({ recheckSuggested: ["confirm", "archive", "metadata"].includes(action) });
  });
}

export function catalogState(rows) {
  return checksum(JSON.stringify(rows.map(row => [row.sha256, row.status, row.metadata])));
}
