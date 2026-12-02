import { randomUUID } from "node:crypto";
import { requestLimit } from "./request-limits.js";
import { decodeOriginal } from "./legislative-catalog.js";
import { outline, compareBillText, documentLimit, legislativeRoles, canEdit, canTransition } from "./legislative-editor.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const limit = (value, max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const editable = ["draft", "changes"];
const modes = ["legislative_analysis", "legislative_compare", "legislative_correct", "legislative_draft", "legislative_initiatives", "legislative_impact"];

function boundedDocx(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || bytes.length < end + 22) return false;
  const entries = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16), uncompressed = 0;
  if (!entries || entries > 600 || cursor >= end) return false;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) return false;
    uncompressed += bytes.readUInt32LE(cursor + 24);
    if (uncompressed > 24_000_000) return false;
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  return cursor <= end;
}

export function registerLegislativeWorkspace(app, { pool, requireOwner, modelAction, limiter = (_bucket, count, duration) => requestLimit(count, duration) }) {
  const path = "/api/legislative-workspace";
  const roleFor = async req => {
    if (req.isOwner && req.adminSessionVerified) return "owner";
    if (!req.userId || !(req.adminSessionVerified || req.isCustomer)) return null;
    return (await pool.query("SELECT role FROM rpm_legislative_access WHERE user_id=$1", [req.userId])).rows[0]?.role;
  };
  const access = async (req, res, next) => {
    req.legislativeRole = await roleFor(req);
    if (!req.legislativeRole) return res.status(403).json({ error: "Требуется разрешение Legislative Studio." });
    res.set("Cache-Control", "no-store");
    next();
  };
  const editing = (req, res, next) => canEdit(req.legislativeRole) ? next() : res.sendStatus(403);
  const draft = async (req, res, next) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    const { rows } = await pool.query("SELECT * FROM rpm_legislative_drafts WHERE id=$1 AND deleted_at IS NULL AND (user_id=$2 OR shared OR $3)",
      [req.params.id, req.userId, req.legislativeRole === "owner"]);
    if (!rows.length) return res.sendStatus(404);
    req.legislativeDraft = rows[0];
    next();
  };
  const bad = (res, error) => res.status(400).json({ error });
  app.use(path, access);
  app.get(path + "/saved-initiatives", async (req,res) => {
    const {rows} = await pool.query("SELECT proposal FROM rpm_legislative_saved_initiatives WHERE user_id=$1 ORDER BY id LIMIT 100",[req.userId]);
    res.set("Cache-Control","no-store").json(rows.map(row => row.proposal));
  });
  app.put(path + "/saved-initiatives", editing, limiter("legislative_saved_initiatives",30,60000), async (req,res) => {
    const item = req.body;
    if (!item || !limit(item.problem,4000) || !limit(item.solution,4000) || JSON.stringify(item).length > 16000) return res.sendStatus(400);
    await pool.query(`INSERT INTO rpm_legislative_saved_initiatives(user_id,id,proposal)
      VALUES($1,md5($2),$3) ON CONFLICT DO NOTHING`,[req.userId,item.problem+"\n"+item.solution,item]);
    res.sendStatus(204);
  });
  app.get(path, async (req, res) => {
    const { rows } = await pool.query(`SELECT d.id,d.title,d.status,d.shared,d.version,d.updated_at,
      (d.user_id=$1) AS owned,
      (SELECT max(h.analyzed_at) FROM rpm_legislative_draft_history h WHERE h.draft_id=d.id) AS analyzed_at,
      regexp_count(body, '^[[:blank:]]*Глава[[:blank:]]', 1, 'imn')::int AS chapters,
      regexp_count(body, '^[[:blank:]]*Статья[[:blank:]]', 1, 'imn')::int AS articles
      FROM rpm_legislative_drafts d
      WHERE deleted_at IS NULL AND (user_id=$1 OR shared OR $2) ORDER BY updated_at DESC LIMIT 100`, [req.userId, req.legislativeRole === "owner"]);
    res.json({ role: req.legislativeRole, drafts: rows });
  });
  app.get("/api/owner/legislative-access", requireOwner, async (_req, res) => {
    const { rows } = await pool.query(`SELECT u.id,u.username,a.role FROM rpm_legislative_access a
      JOIN rpm_users u ON u.id=a.user_id ORDER BY u.username`);
    res.set("Cache-Control", "no-store").json(rows);
  });
  app.put("/api/owner/legislative-access", requireOwner, async (req, res) => {
    const { username, role } = req.body || {};
    if (!limit(username, 100) || !username.trim() || !(role === null || legislativeRoles.includes(role))) return bad(res, "Проверьте аккаунт и роль.");
    const { rows: [account] } = await pool.query("SELECT id FROM rpm_users WHERE lower(username)=$1 AND status='active'", [username.trim().toLowerCase()]);
    if (!account) return res.sendStatus(404);
    if (role === null) await pool.query("DELETE FROM rpm_legislative_access WHERE user_id=$1", [account.id]);
    else await pool.query(`INSERT INTO rpm_legislative_access(user_id,role,granted_by) VALUES($1,$2,$3)
      ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,granted_by=excluded.granted_by,updated_at=now()`, [account.id, role, req.userId]);
    res.json({ role });
  });
  app.post(path + "/drafts", editing, async (req, res) => {
    const { title = "Новый законопроект", body = "", baseline = "" } = req.body || {};
    if (!limit(title, 200) || !title.trim() || !limit(body, documentLimit) || !limit(baseline, documentLimit)) {
      return bad(res, "Проверьте название и размер документа.");
    }
    const id = randomUUID();
    const { rows: [row] } = await pool.query(`WITH changed AS (
      INSERT INTO rpm_legislative_drafts(id,user_id,title,body,baseline) VALUES($1,$2,$3,$4,$5) RETURNING *
    ), recorded AS (INSERT INTO rpm_legislative_draft_history(draft_id,version,actor,snapshot)
      SELECT id,version,$2,to_jsonb(changed) FROM changed)
    SELECT * FROM changed`, [id, req.userId, title.trim(), body, baseline]);
    res.status(201).json(row);
  });
  app.get(path + "/drafts/:id", draft, async (req, res) => {
    const id = req.legislativeDraft.id;
    const [history, comments, analysis] = await Promise.all([
      pool.query("SELECT version,actor,created_at FROM rpm_legislative_draft_history WHERE draft_id=$1 ORDER BY version DESC LIMIT 100", [id]),
      pool.query("SELECT id,author,body,created_at FROM rpm_legislative_comments WHERE draft_id=$1 ORDER BY created_at DESC LIMIT 100", [id]),
      pool.query("SELECT version,analysis,analyzed_at FROM rpm_legislative_draft_history WHERE draft_id=$1 AND analysis IS NOT NULL ORDER BY version DESC LIMIT 1", [id])
    ]);
    res.json({ ...req.legislativeDraft, history: history.rows, comments: comments.rows, lastAnalysis: analysis.rows[0] });
  });
  app.delete(path + "/drafts/:id", editing, draft, async (req,res) => {
    const {rowCount} = await pool.query("UPDATE rpm_legislative_drafts SET deleted_at=now() WHERE id=$1 AND user_id=$2 AND status IN ('draft','changes') AND deleted_at IS NULL", [req.params.id,req.userId]);
    res.sendStatus(rowCount ? 204 : 403);
  });
  app.get(path + "/drafts/:id/history/:version", draft, async (req, res) => {
    const version = Number(req.params.version);
    if (!Number.isSafeInteger(version) || version < 1 || version > 2_147_483_647) return res.sendStatus(404);
    const { rows: [record] } = await pool.query("SELECT snapshot FROM rpm_legislative_draft_history WHERE draft_id=$1 AND version=$2", [req.legislativeDraft.id, version]);
    if (!record) return res.sendStatus(404);
    res.json(record.snapshot);
  });
  app.patch(path + "/drafts/:id", editing, draft, async (req, res) => {
    const current = req.legislativeDraft;
    const input = req.body || {};
    const { version, title = current.title, body = current.body, baseline = current.baseline,
      explanation = current.explanation, shared = current.shared, status = current.status, effective = current.effective } = input;
    const date = effective instanceof Date ? effective.toISOString().slice(0, 10) : effective;
    if (!Number.isSafeInteger(version) || !limit(title, 200) || !title.trim() ||
      ![body, baseline, explanation].every(value => limit(value, documentLimit)) || typeof shared !== "boolean" ||
      (date && (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || Number.isNaN(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date))) return bad(res, "Проверьте поля и размер текста.");
    if (shared !== current.shared && String(current.user_id) !== String(req.userId) && req.legislativeRole !== "owner") return res.sendStatus(403);
    if (status !== current.status && !canTransition(req.legislativeRole, current.status, status)) return res.sendStatus(403);
    if (["approved", "published"].includes(status) && status !== current.status &&
        (input.confirm !== true || !body.trim() || !date)) return bad(res, "Подтвердите смену статуса, текст и дату вступления в силу.");
    const textChanged = [title, body, baseline, explanation, date || null].some((value, i) =>
      value !== [current.title, current.body, current.baseline, current.explanation,
        current.effective instanceof Date ? current.effective.toISOString().slice(0, 10) : current.effective][i]);
    if (textChanged && !(editable.includes(current.status) && editable.includes(status))) return bad(res, "Переведите документ в доработку перед редактированием.");
    const { rows: [row] } = await pool.query(`WITH changed AS (
      UPDATE rpm_legislative_drafts SET title=$3,body=$4,baseline=$5,explanation=$6,shared=$7,status=$8,effective=$9,
      version=version+1,updated_at=now() WHERE id=$1 AND version=$2 AND (user_id=$10 OR shared OR $11) RETURNING *
    ), recorded AS (INSERT INTO rpm_legislative_draft_history(draft_id,version,actor,snapshot)
      SELECT id,version,$10,to_jsonb(changed) FROM changed) SELECT * FROM changed`,
    [current.id, version, title, body, baseline, explanation, shared, status, date || null, req.userId, req.legislativeRole === "owner"]);
    if (!row) return res.status(409).json({ error: "Редакция уже изменилась. Откройте свежую версию." });
    res.json(row);
  });
  app.post(path + "/drafts/:id/comments", editing, draft, async (req, res) => {
    const body = req.body?.body;
    if (!limit(body, 4000) || !body.trim()) return bad(res, "Введите комментарий.");
    const { rows: [comment] } = await pool.query("INSERT INTO rpm_legislative_comments(id,draft_id,author,body) VALUES($1,$2,$3,$4) RETURNING *",
      [randomUUID(), req.legislativeDraft.id, req.userId, body.trim()]);
    res.status(201).json(comment);
  });
  let activeImports = 0;
  app.post(path + "/import", editing, limiter("legislative_import", 12, 60000), async (req, res) => {
    const { filename, base64 } = req.body || {};
    if (!limit(filename, 250) || !limit(base64, 3_900_000) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)) return bad(res, "Недопустимый файл.");
    if (activeImports >= 2) return res.status(429).json({ error: "Импорт занят. Повторите попытку через несколько секунд." });
    const bytes = Buffer.from(base64, "base64");
    const extension = filename.split(".").pop().toLowerCase();
    let text;
    activeImports++;
    try {
      if (extension === "txt") text = decodeOriginal(bytes);
      if (extension === "docx" && boundedDocx(bytes)) {
        const { default: mammoth } = await import("mammoth");
        text = (await mammoth.extractRawText({ buffer: bytes }, { externalFileAccess: false })).value;
      }
      if (extension === "pdf" && bytes.subarray(0, 5).toString() === "%PDF-") {
        const { PDFParse } = await import("pdf-parse");
        const parser = new PDFParse({ data: bytes, isEvalSupported: false });
        try {
          const info = await parser.getInfo();
          if (info.total > 150) return bad(res, "PDF должен содержать не более 150 страниц.");
          text = (await parser.getText()).text;
        } finally { await parser.destroy(); }
      }
    } catch { return bad(res, "Текст файла не извлечён. Проверьте формат и кодировку."); }
    finally { activeImports--; }
    if (!limit(text, documentLimit) || !text.trim()) return bad(res, "Поддерживаются TXT, DOCX и PDF с текстом до 150 000 символов.");
    res.json({ text, outline: outline(text) });
  });
  app.post(path + "/compare", async (req, res) => {
    const { before, after } = req.body || {};
    if (!limit(before, documentLimit) || !limit(after, documentLimit)) return bad(res, "Редакция превышает допустимый размер.");
    res.json({ changes: compareBillText(before, after) });
  });
  app.post(path + "/ai", editing, limiter("legislative_ai", 6, 60000), async (req, res) => {
    const { mode, text, before = "", request = "", ids = [] } = req.body || {};
    if (!modes.includes(mode) || !limit(text, documentLimit) || !limit(before, documentLimit) || !limit(request, 4000) ||
      !Array.isArray(ids) || ids.length > 12 || !ids.every(id => limit(id, 100)) || (!text.trim() && !ids.length && mode !== "legislative_initiatives")) {
      return bad(res, "Укажите режим и материалы для анализа.");
    }
    const {draftId, version} = req.body;
    if (draftId !== undefined) {
      if (!uuid.test(String(draftId)) || !Number.isSafeInteger(version) || mode !== "legislative_analysis") return bad(res, "Укажите редакцию проекта.");
      const {rows:[saved]} = await pool.query(`SELECT h.analysis FROM rpm_legislative_drafts d
        JOIN rpm_legislative_draft_history h ON h.draft_id=d.id AND h.version=$2
        WHERE d.id=$1 AND d.deleted_at IS NULL AND (d.user_id=$3 OR d.shared OR $4)
        AND h.snapshot->>'body'=$5 AND h.snapshot->>'baseline'=$6`, [draftId,version,req.userId,req.legislativeRole === "owner",text,before]);
      if (!saved) return res.sendStatus(404);
      if (saved.analysis) return res.json(saved.analysis);
    }
    if (mode === "legislative_initiatives" && req.get("Accept") === "application/x-ndjson") {
      res.set({ "Content-Type":"application/x-ndjson", "Cache-Control":"no-store", "X-Accel-Buffering":"no" });
      const send = value => { if (!res.destroyed) res.write(JSON.stringify(value) + "\n"); };
      send({type:"start"});
      try {
        const report = await modelAction({mode,text,before,request,ids,onProgress:progress => send({type:"progress",progress})});
        send({type:"result",report});
      } catch {
        send({type:"error",message:"Не удалось завершить анализ источников."});
      } finally { res.end(); }
      return;
    }
    const report = await modelAction({ mode, text, before, request, ids });
    if (draftId !== undefined && !(report.limits || []).some(item => item.includes("Сервис ИИ не вернул"))) {
      await pool.query("UPDATE rpm_legislative_draft_history SET analysis=$3,analyzed_at=now() WHERE draft_id=$1 AND version=$2", [draftId,version,report]);
    }
    res.json(report);
  });
  return access;
}
