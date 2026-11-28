import { randomUUID } from "node:crypto";
import { caseCategories, caseStages, caseTextFields, priorities } from "./public/practice-options.js";

const endpoint = "/api/workspace/practice/cases";
const fields = `id::text, title, jsonb_build_object('description',COALESCE(data->>'description','')) || crm_details AS details,
  crm_client_id AS client_id, COALESCE(crm_opened_at,updated_at) AS opened_at`;
const validText = (value, max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const hasOption = (options, value) => typeof value === "string" && Object.hasOwn(options, value);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function registerPracticeCases(app, pool, route) {
  app.get("/api/workspace/practice/client-options", route(async (req, res) => {
    const { rows } = await pool.query(`SELECT id, rp_name, archived_at FROM rpm_crm_clients
      WHERE user_id=$1 ORDER BY lower(rp_name), id`, [req.userId]);
    res.set("Cache-Control", "no-store").json(rows);
  }));
  app.get("/api/workspace/practice/case-options", route(async (req, res) => {
    const { rows } = await pool.query(`SELECT id::text,title,crm_client_id AS client_id FROM rpm_cases
      WHERE user_id=$1 ORDER BY updated_at DESC,id`, [req.userId]);
    res.set("Cache-Control", "no-store").json(rows);
  }));

  app.get(endpoint, route(async (req, res) => {
    const { rows } = await pool.query(`SELECT ${fields} FROM rpm_cases WHERE user_id=$1 ORDER BY updated_at DESC, id`, [req.userId]);
    res.set("Cache-Control", "no-store").json(rows);
  }));
  app.get(endpoint + "/:id", route(async (req, res) => {
    const { id } = req.params;
    if (!validText(id, 200)) return res.status(400).json({ error: "Проверьте номер дела." });
    const { rows: [item] } = await pool.query(`SELECT ${fields} FROM rpm_cases WHERE user_id=$1 AND id::text=$2`, [req.userId,id]);
    if (!item) return res.status(404).json({ error: "Дело недоступно." });
    res.set("Cache-Control", "no-store").json(item);
  }));

  function save(create) {
    return route(async (req, res) => {
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
        return res.status(403).json({ error: "Недопустимый запрос." });
      }
      const bad = () => res.status(400).json({ error: "Проверьте поля дела." });
      const { title, clientId = "", details } = req.body || {};
      if (!validText(title, 200) || !title.trim() || !validText(clientId, 36) || (clientId && !uuid.test(clientId)) ||
          !details || !hasOption(caseStages, details.stage) || !hasOption(caseCategories, details.category) ||
          !hasOption(priorities, details.priority) ||
          !Object.keys(caseTextFields).every(key => validText(details[key], 8000)) || !validText(details.hearing, 10)) return bad();
      const hearing = details.hearing ? new Date(details.hearing + "T00:00:00Z") : null;
      if (hearing && (!/^[1-9]\d{3}-\d\d-\d\d$/.test(details.hearing) || !Number.isFinite(+hearing) ||
          hearing.toISOString().slice(0, 10) !== details.hearing)) return bad();
      const filtered = Object.fromEntries(["stage", "category", "priority", "hearing", ...Object.keys(caseTextFields)]
        .map(key => [key, details[key].trim()]));
      const id = create ? randomUUID() : req.params.id;
      if (!validText(id, 200) || !id) return bad();
      const values = [req.userId, id, title.trim(), JSON.stringify(filtered), clientId || null];
      const owned = "($5::uuid IS NULL OR EXISTS (SELECT 1 FROM rpm_crm_clients WHERE user_id=$1 AND id=$5))";
      const { rows: [item] } = await pool.query(create
        ? `INSERT INTO rpm_cases(user_id,id,title,data,updated_at,crm_opened_at,crm_details,crm_client_id)
           SELECT $1,$2,$3,jsonb_build_object('description',$4::jsonb->>'description'),now(),now(),$4::jsonb,$5
           WHERE ${owned} RETURNING ${fields}`
        : `UPDATE rpm_cases SET title=$3,crm_details=crm_details || $4::jsonb,crm_client_id=$5,updated_at=now(),
             crm_opened_at=COALESCE(crm_opened_at,updated_at,now())
           WHERE user_id=$1 AND id::text=$2 AND ${owned} RETURNING ${fields}`, values);
      if (!item) return res.status(404).json({ error: "Дело или клиент недоступны." });
      res.status(create ? 201 : 200).set("Cache-Control", "no-store").json(item);
    });
  }
  app.post(endpoint, save(true));
  app.put(endpoint + "/:id", save(false));
  app.patch(endpoint + "/:id/stage", route(async (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(403).json({ error: "Недопустимый запрос." });
    }
    const { stage } = req.body || {};
    if (!hasOption(caseStages, stage) || !validText(req.params.id, 200)) {
      return res.status(400).json({ error: "Проверьте этап дела." });
    }
    const { rows: [item] } = await pool.query(`UPDATE rpm_cases SET crm_details=crm_details || jsonb_build_object('stage',$3::text),
      crm_opened_at=COALESCE(crm_opened_at,updated_at,now()),updated_at=now()
      WHERE user_id=$1 AND id::text=$2 RETURNING ${fields}`, [req.userId, req.params.id, stage]);
    if (!item) return res.status(404).json({ error: "Дело недоступно." });
    res.set("Cache-Control", "no-store").json(item);
  }));

  app.post("/api/workspace/practice/live", route(async (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(403).json({ error: "Недопустимый запрос." });
    }
    const { sessionId, caseId = "", clientId = "", title, transcript = "", analysis = "" } = req.body || {};
    if (typeof sessionId !== "string" || !uuid.test(sessionId) || !validText(caseId,200) || !validText(clientId,36) ||
        (clientId && !uuid.test(clientId)) || !validText(title,200) || !title.trim() ||
        !validText(transcript,24000) || !validText(analysis,24000) || (!transcript.trim() && !analysis.trim())) {
      return res.status(400).json({ error: "Проверьте материалы Live Assistant." });
    }
    const materials = JSON.stringify({ [sessionId]: { transcript, analysis } });
    const params = [req.userId,caseId || sessionId,clientId || null,materials];
    const result = caseId
      ? await pool.query(`UPDATE rpm_cases SET
          crm_details=crm_details || jsonb_build_object('liveMaterials',COALESCE(crm_details->'liveMaterials','{}') || $4::jsonb),
          updated_at=now(),crm_opened_at=COALESCE(crm_opened_at,updated_at,now())
          WHERE user_id=$1 AND id::text=$2 AND ($3::uuid IS NULL OR crm_client_id=$3) RETURNING id`, params)
      : await pool.query(`INSERT INTO rpm_cases(user_id,id,crm_client_id,title,data,updated_at,crm_opened_at,crm_details)
          SELECT $1,$2,$3,$5,jsonb_build_object('description',$6::text,'analysis',$7::text),now(),now(),
            jsonb_build_object('stage','new','liveMaterials',$4::jsonb)
          WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM rpm_crm_clients WHERE user_id=$1 AND id=$3 AND archived_at IS NULL)
          ON CONFLICT (id) DO UPDATE SET
            crm_details=rpm_cases.crm_details || jsonb_build_object('liveMaterials',$4::jsonb),updated_at=now()
          WHERE rpm_cases.user_id=$1 AND rpm_cases.crm_client_id IS NOT DISTINCT FROM $3
            AND (rpm_cases.crm_details->'liveMaterials') ? $2 RETURNING id`, [...params,title.trim(),transcript,analysis]);
    if (!result.rows.length) return res.status(404).json({ error: "Выбранное дело или клиент недоступны." });
    res.set("Cache-Control", "no-store").json(result.rows[0]);
  }));
}
