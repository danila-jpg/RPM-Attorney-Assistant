import { randomUUID } from "node:crypto";

const endpoint = "/api/workspace/practice/documents";
const kinds = ["complaint","claim","agreement","petition","other"];
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const text = (value, max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const discord = value => value === "" || /^https:\/\/(?:discord\.com\/channels\/\d+\/\d+(?:\/\d+)?|discord\.gg\/[\w-]+)$/.test(value);
const fields = "id,client_id,case_id,kind,title,body,discord_url,updated_at";

export function registerPracticeDocuments(app, pool, route) {
  app.get(endpoint, route(async (req, res) => {
    const { clientId, caseId } = req.query;
    if ((clientId !== undefined && !uuid(clientId)) || (caseId !== undefined && !text(caseId,200))) {
      return res.status(400).json({ error: "Проверьте клиента и дело." });
    }
    const { rows } = await pool.query(`SELECT ${fields} FROM rpm_crm_documents WHERE user_id=$1
      AND ($2::uuid IS NULL OR client_id=$2) AND ($3::text IS NULL OR case_id=$3)
      ORDER BY updated_at DESC,id`, [req.userId,clientId || null,caseId || null]);
    res.set("Cache-Control", "no-store").json(rows);
  }));
  function save(create) {
    return route(async (req, res) => {
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
        return res.status(403).json({ error: "Недопустимый запрос." });
      }
      const { clientId = "", caseId = "", kind, title, body = "", discordUrl = "" } = req.body || {};
      const id = create ? randomUUID() : req.params.id;
      if (!uuid(id) || (clientId !== "" && !uuid(clientId)) || !text(caseId,200) || !kinds.includes(kind) ||
          !text(title,200) || !title.trim() || !text(body,24000) || !text(discordUrl,400) || !discord(discordUrl)) {
        return res.status(400).json({ error: "Проверьте поля документа и Discord-ссылку." });
      }
      const owned = `($3::uuid IS NULL OR EXISTS(SELECT 1 FROM rpm_crm_clients WHERE user_id=$1 AND id=$3))
        AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM rpm_cases WHERE user_id=$1 AND id::text=$4
          AND ($3 IS NULL OR crm_client_id=$3)))`;
      const { rows: [item] } = await pool.query(create
        ? `INSERT INTO rpm_crm_documents(user_id,id,client_id,case_id,kind,title,body,discord_url)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE ${owned} RETURNING ${fields}`
        : `UPDATE rpm_crm_documents SET client_id=$3,case_id=$4,kind=$5,title=$6,body=$7,discord_url=$8,updated_at=now()
           WHERE user_id=$1 AND id=$2 AND ${owned} RETURNING ${fields}`,
      [req.userId,id,clientId || null,caseId || null,kind,title.trim(),body,discordUrl]);
      if (!item) return res.status(404).json({ error: "Документ, клиент или дело недоступны." });
      res.status(create ? 201 : 200).set("Cache-Control", "no-store").json(item);
    });
  }
  app.post(endpoint, save(true));
  app.put(endpoint + "/:id", save(false));
}
