import { randomUUID } from "node:crypto";
import { priorities, taskKinds, taskStatuses } from "./public/practice-options.js";

const endpoint = "/api/workspace/practice/tasks";
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const text = (value, max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const has = (options, value) => typeof value === "string" && Object.hasOwn(options, value);
const fields = `id,title,starts_at,case_id,crm_client_id AS client_id,crm_kind AS kind,crm_description AS description,
  crm_priority AS priority,crm_status AS status`;

export function registerPracticeTasks(app, pool, route) {
  app.get(endpoint, route(async (req, res) => {
    const { clientId } = req.query;
    if (clientId !== undefined && !uuid(clientId)) return res.status(400).json({ error: "Проверьте клиента." });
    const { rows } = await pool.query(`SELECT ${fields} FROM rpm_workspace_events WHERE user_id=$1
      AND crm_kind IS NOT NULL AND ($2::uuid IS NULL OR crm_client_id=$2) ORDER BY starts_at,id`, [req.userId,clientId || null]);
    res.set("Cache-Control", "no-store").json(rows);
  }));

  function save(create) {
    return route(async (req, res) => {
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
        return res.status(403).json({ error: "Недопустимый запрос." });
      }
      const { title, description = "", kind, priority, status, startsAt, caseId = "", clientId = "" } = req.body || {};
      const id = create ? randomUUID() : req.params.id;
      if (!uuid(id) || !text(title, 160) || !title.trim() || !text(description,8000) ||
          !has(taskKinds,kind) || !has(priorities,priority) || !has(taskStatuses,status) ||
          !text(caseId,200) || (clientId !== "" && !uuid(clientId)) || !text(startsAt,24) ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(startsAt) ||
          !Number.isFinite(Date.parse(startsAt)) || new Date(startsAt).toISOString() !== startsAt) {
        return res.status(400).json({ error: "Проверьте название, срок и реквизиты задачи." });
      }
      const category = ["meeting","court","deadline"].includes(kind) ? kind : kind === "preparation" ? "consultation" : "personal";
      const owned = `($5::uuid IS NULL OR EXISTS(SELECT 1 FROM rpm_crm_clients WHERE user_id=$1 AND id=$5))
        AND ($6::text IS NULL OR EXISTS(SELECT 1 FROM rpm_cases WHERE user_id=$1 AND id::text=$6
          AND ($5 IS NULL OR crm_client_id=$5)))`;
      const { rows: [task] } = await pool.query(create
        ? `INSERT INTO rpm_workspace_events(user_id,id,title,starts_at,crm_client_id,case_id,category,crm_kind,crm_description,crm_priority,crm_status)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 WHERE ${owned} RETURNING ${fields}`
        : `UPDATE rpm_workspace_events SET title=$3,starts_at=$4,crm_client_id=$5,case_id=$6,category=$7,
             crm_kind=$8,crm_description=$9,crm_priority=$10,crm_status=$11 WHERE user_id=$1 AND id=$2
           AND crm_kind IS NOT NULL AND ${owned} RETURNING ${fields}`,
      [req.userId,id,title.trim(),startsAt,clientId || null,caseId || null,category,kind,description.trim(),priority,status]);
      if (!task) return res.status(404).json({ error: "Задача или связанная запись недоступна." });
      res.status(create ? 201 : 200).set("Cache-Control", "no-store").json(task);
    });
  }
  app.post(endpoint, save(true));
  app.put(endpoint + "/:id", save(false));
}
