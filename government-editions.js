import { createHash, randomUUID } from "node:crypto";
import { structureDocument } from "./documents.js";
import { parseGovernmentCommands } from "./public/government-templates.js";

const endpoint = "/api/workspace/government/editions";
const categories = new Set(["charter","regulation","reference","template"]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
const documentKey = /^(?:charter-municipality|municipality-[a-z0-9-]{2,65})$/u;
const fields = "id,document_id,name,category,source,revision_date::text AS revision_date,state,is_current,created_at,published_at";
const digest = body => createHash("sha256").update(body.replace(/\r\n/g,"\n").trim()).digest("hex");
const isText = (value,max) => typeof value === "string" && value.trim() && value.length <= max && !value.includes("\0");
function validMetadata(name, category, source, date) {
  if (!isText(name,160) || !isText(source,400) || !categories.has(category) ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === date;
}

export async function mergeGovernmentEditions(pool, data) {
  const { rows } = await pool.query(`SELECT ${fields},body,digest FROM rpm_government_editions
    WHERE published_at IS NOT NULL ORDER BY published_at DESC,id`);
  if (!rows.length) return data;
  const claimed = new Set(rows.filter(row => row.is_current).map(row => row.document_id));
  const originals = data.documents || [];
  const documents = originals.filter(doc => !claimed.has(doc.id));
  const archivedDocuments = [...(data.archivedDocuments || [])];
  for (const original of originals.filter(doc => claimed.has(doc.id) &&
      !rows.some(row => row.document_id === doc.id && row.digest === digest(doc.fullText)))) {
    archivedDocuments.push({ ...original, id: original.id + "-original", documentId: original.id, status: "archived" });
  }
  for (const row of rows) {
    const active = row.is_current && row.state === "published";
    const doc = {
      id: active ? row.document_id : "gov-edition-" + row.id, documentId: row.document_id,
      name: row.name, type: row.category, organization: "Мэрия", source: row.source,
      fullText: row.body, revision: row.revision_date, status: active ? "active" : "archived",
      structure: structureDocument(row.body,row.category).map(({ text, ...entry }) => entry)
    };
    (active ? documents : archivedDocuments).push(doc);
  }
  return { ...data, documents, archivedDocuments };
}

export default function registerGovernmentEditions(app, { pool, route, loadBundledLaws }) {
  const owner = (req,res,next) => {
    if (req.isOwner && req.adminSessionVerified) return next();
    res.status(403).json({ error: "Доступно владельцу." });
  };
  app.get(endpoint,owner,route(async (req,res) => {
    const { rows } = await pool.query(`SELECT ${fields} FROM rpm_government_editions ORDER BY created_at DESC,id`);
    res.json(rows);
  }));
  app.get(endpoint + "/:id",owner,route(async (req,res) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    const { rows: [row] } = await pool.query(`SELECT ${fields},body FROM rpm_government_editions WHERE id=$1`,[req.params.id]);
    if (!row) return res.status(404).json({ error:"Редакция не найдена." });
    res.json(row);
  }));
  app.post(endpoint,owner,route(async (req,res) => {
    const { documentId, name, category, source, date, body } = req.body || {};
    if (!req.is("application/json") || typeof documentId !== "string" || !documentKey.test(documentId) ||
        !validMetadata(name,category,source,date) || !isText(body,100000)) {
      return res.status(400).json({ error:"Проверьте код, название, источник, дату и текст редакции." });
    }
    if (category === "template") {
      const variants = parseGovernmentCommands(body,{allLines:/^Роли:/mu.test(body)});
      if (!variants.male.length || !variants.female.length) {
        return res.status(400).json({error:"Добавьте непустые мужской и женский варианты отыгровки."});
      }
    }
    const { documents } = await loadBundledLaws();
    const hash = digest(body);
    if (documents.some(doc => doc.fullText && digest(doc.fullText) === hash)) {
      return res.status(409).json({ error:"Этот текст уже есть в библиотеке." });
    }
    const { rows: [item] } = await pool.query(`INSERT INTO rpm_government_editions
      (id,document_id,name,category,source,revision_date,body,digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(digest) DO NOTHING RETURNING ${fields}`,
      [randomUUID(),documentId,name.trim(),category,source.trim(),date,body,hash]);
    if (!item) return res.status(409).json({ error:"Этот текст уже есть в истории редакций." });
    res.status(201).json(item);
  }));
  app.patch(endpoint + "/:id",owner,route(async (req,res) => {
    const { action } = req.body || {};
    const id = req.params.id;
    if (!req.is("application/json") || !["publish","archive","metadata"].includes(action)) {
      return res.status(400).json({ error:"Проверьте редакцию и действие." });
    }
    if (action === "archive" && documentKey.test(id)) {
      const original = (await loadBundledLaws()).documents.find(doc => doc.id === id && doc.organization === "Мэрия");
      if (!original) return res.status(404).json({error:"Исходный документ не найден."});
      const { rows:[record] } = await pool.query(`INSERT INTO rpm_government_editions
        (id,document_id,name,category,source,revision_date,body,digest,state,is_current,published_at)
        VALUES($1,$2,$3,$4,$5,COALESCE($6::date,CURRENT_DATE),$7,$8,'archived',true,now()) ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [randomUUID(),id,original.name,original.type,original.source,original.revision,original.fullText,digest(original.fullText)]);
      if (!record) return res.status(409).json({error:"В истории уже есть запись. Обновите список и выберите текущую редакцию."});
      return res.json(record);
    }
    if (!uuid.test(id)) return res.status(400).json({ error:"Проверьте идентификатор редакции." });
    if (action === "metadata") {
      const { name,category,source,date } = req.body;
      if (!validMetadata(name,category,source,date)) return res.status(400).json({error:"Проверьте метаданные редакции."});
      const { rows: [record] } = await pool.query(`UPDATE rpm_government_editions SET
        name=$2,category=$3,source=$4,revision_date=$5 WHERE id=$1 AND state='draft' RETURNING ${fields}`,
      [id,name.trim(),category,source.trim(),date]);
      if (!record) return res.status(409).json({error:"Метаданные можно изменять в черновике."});
      return res.json(record);
    }
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(59048)");
      const { rows: [item] } = await db.query("SELECT document_id FROM rpm_government_editions WHERE id=$1",[id]);
      if (!item) {
        await db.query("ROLLBACK");
        return res.status(404).json({ error:"Редакция не найдена." });
      }
      if (action === "publish") await db.query(`UPDATE rpm_government_editions SET state='archived',is_current=false
        WHERE document_id=$1 AND id<>$2 AND is_current`,[item.document_id,id]);
      const state = action === "publish" ? "published" : "archived";
      const { rows: [record] } = await db.query(`UPDATE rpm_government_editions SET state=$2,
        is_current=($2='published' OR is_current),
        published_at=CASE WHEN $2='published' THEN now() ELSE published_at END
        WHERE id=$1 RETURNING ${fields}`,[id,state]);
      await db.query("COMMIT");
      res.json(record);
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }));
}
