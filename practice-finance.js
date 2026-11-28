import { randomUUID } from "node:crypto";
import { serviceKinds } from "./public/practice-options.js";

const endpoint = "/api/workspace/practice/finance";
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const amount = value => typeof value === "string" && /^[1-9]\d{0,17}$/.test(value);
const text = (value, max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const date = value => {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
};
const invalid = res => res.status(400).json({ error: "Проверьте реквизиты услуги или оплаты." });
const missing = res => res.status(404).json({ error: "Услуга, дело или клиент недоступны." });
const conflict = res => res.status(409).json({ error: "Оплата превышает остаток, услуга отменена или ключ уже использован." });

function csv(value) {
  const cell = String(value ?? "");
  return '"' + (/^[\s]*[=+\-@]|^[\t\r\n]/.test(cell) ? "'" : "") + cell.replaceAll('"', '""') + '"';
}

export function registerPracticeFinance(app, pool, route) {
  app.get("/api/workspace/practice/usage", route(async (req, res) => {
    if (!req.adminSessionVerified || !req.isOwner) return res.status(403).json({ error: "Доступно владельцу." });
    const { rows: [usage] } = await pool.query(`SELECT
      (SELECT count(DISTINCT user_id) FROM rpm_crm_clients)::text AS practices,
      (SELECT count(*) FROM rpm_crm_clients)::text AS clients,
      (SELECT count(*) FROM rpm_cases WHERE crm_opened_at IS NOT NULL OR crm_client_id IS NOT NULL)::text AS cases,
      (SELECT count(*) FROM rpm_crm_services)::text AS services,
      (SELECT count(*) FROM rpm_workspace_events WHERE crm_kind IS NOT NULL)::text AS tasks,
      (SELECT count(*) FROM rpm_crm_documents)::text AS documents`);
    res.set("Cache-Control", "no-store").json(usage);
  }));

  app.get("/api/workspace/practice/overview", route(async (req, res) => {
    const { from = "", to = "" } = req.query;
    if ((from !== "" && !date(from)) || (to !== "" && !date(to)) || (from && to && from > to)) return invalid(res);
    const user = [req.userId];
    const [{ rows: [metrics] }, { rows: upcoming }, { rows: activity }] = await Promise.all([
      pool.query(`SELECT
        (SELECT count(*) FROM rpm_crm_clients WHERE user_id=$1 AND archived_at IS NULL AND status='active')::text AS active_clients,
        (SELECT count(*) FROM rpm_cases WHERE user_id=$1 AND COALESCE(crm_details->>'stage','new') NOT IN ('completed','archived'))::text AS open_cases,
        (SELECT count(*) FROM rpm_cases WHERE user_id=$1 AND crm_details->>'stage'='completed')::text AS completed_cases,
        (SELECT COALESCE(sum(amount),0) FROM rpm_crm_payments WHERE user_id=$1
          AND ($2::date IS NULL OR (paid_at AT TIME ZONE 'Europe/Riga')::date >= $2)
          AND ($3::date IS NULL OR (paid_at AT TIME ZONE 'Europe/Riga')::date <= $3))::text AS income,
        (SELECT COALESCE(sum(s.amount-COALESCE(p.paid,0)),0)
          FROM rpm_crm_services s LEFT JOIN LATERAL
            (SELECT sum(amount) AS paid FROM rpm_crm_payments WHERE user_id=s.user_id AND service_id=s.id) p ON true
          WHERE s.user_id=$1 AND s.cancelled_at IS NULL)::text AS unpaid,
        (SELECT count(*) FROM rpm_workspace_events WHERE user_id=$1 AND crm_kind IS NOT NULL
          AND crm_status IN ('open','doing') AND starts_at<now())::text AS overdue_tasks`, [...user,from || null,to || null]),
      pool.query(`SELECT title,category,starts_at,date_only FROM (
        SELECT title,category,starts_at,false AS date_only FROM rpm_workspace_events WHERE user_id=$1
          AND category IN ('meeting','court') AND crm_status IN ('open','doing') AND starts_at>=now()
        UNION ALL
        SELECT c.title,'court',((c.crm_details->>'hearing')::date::timestamp AT TIME ZONE 'Europe/Riga'),true
          FROM rpm_cases c WHERE c.user_id=$1 AND COALESCE(c.crm_details->>'stage','new') NOT IN ('completed','archived')
          AND c.crm_details->>'hearing'>=(now() AT TIME ZONE 'Europe/Riga')::date::text
          AND NOT EXISTS (SELECT 1 FROM rpm_workspace_events e WHERE e.user_id=c.user_id AND e.case_id=c.id::text
            AND e.category='court' AND (e.starts_at AT TIME ZONE 'Europe/Riga')::date::text=c.crm_details->>'hearing')
        ) events ORDER BY starts_at LIMIT 12`, user),
      pool.query(`SELECT c.rp_name,a.action,a.created_at FROM rpm_crm_activity a
        JOIN rpm_crm_clients c ON c.user_id=a.user_id AND c.id=a.client_id
        WHERE a.user_id=$1 AND ($2::date IS NULL OR (a.created_at AT TIME ZONE 'Europe/Riga')::date >= $2)
          AND ($3::date IS NULL OR (a.created_at AT TIME ZONE 'Europe/Riga')::date <= $3)
        ORDER BY a.id DESC LIMIT 12`, [...user,from || null,to || null])
    ]);
    res.set("Cache-Control", "no-store").json({ metrics, upcoming, activity });
  }));

  function write(handler) {
    return route((req, res) => {
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
        return res.status(403).json({ error: "Недопустимый запрос." });
      }
      return handler(req, res);
    });
  }

  async function list(userId, clientId) {
    return (await pool.query(`SELECT s.id,s.client_id,c.rp_name,s.case_id,s.kind,s.title,s.description,s.amount::text,
      s.provided_on::text,s.due_on::text,s.cancelled_at,
      p.paid::text, (CASE WHEN s.cancelled_at IS NULL THEN s.amount-p.paid ELSE 0 END)::text AS balance,
      CASE WHEN s.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.paid=s.amount THEN 'paid'
        WHEN s.due_on < (now() AT TIME ZONE 'Europe/Riga')::date THEN 'overdue'
        WHEN p.paid > 0 THEN 'partial' ELSE 'unpaid' END AS status,
      p.payments
      FROM rpm_crm_services s JOIN rpm_crm_clients c ON c.user_id=s.user_id AND c.id=s.client_id
      CROSS JOIN LATERAL (SELECT COALESCE(sum(amount),0) AS paid, COALESCE(jsonb_agg(
        jsonb_build_object('id',id,'amount',amount::text,'paid_at',paid_at) ORDER BY paid_at,id),'[]') AS payments
        FROM rpm_crm_payments WHERE user_id=s.user_id AND service_id=s.id) p
      WHERE s.user_id=$1 AND ($2::uuid IS NULL OR s.client_id=$2)
      ORDER BY s.provided_on DESC,s.id`, [userId, clientId])).rows;
  }

  app.get(endpoint, route(async (req, res) => {
    const { clientId } = req.query;
    if (clientId !== undefined && !uuid(clientId)) return invalid(res);
    res.set("Cache-Control", "no-store").json(await list(req.userId, clientId || null));
  }));

  app.get(endpoint + "/export", route(async (req, res) => {
    const rows = await list(req.userId, null);
    const { from = "", to = "" } = req.query;
    if ((from && !date(from)) || (to && !date(to)) || (from && to && from > to)) return invalid(res);
    const inPeriod = value => (!from || value >= from) && (!to || value <= to);
    const format = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", dateStyle: "short" });
    const records = rows.flatMap(row => row.payments
      .map(payment => [format.format(new Date(payment.paid_at)),row.rp_name,row.title,serviceKinds[row.kind],payment.amount])
      .filter(record => inPeriod(record[0])));
    res.set("Cache-Control", "no-store").attachment("rpm-practice-payments.csv").type("text/csv").send(
      "\uFEFF" + [["Дата","Клиент","Услуга","Категория","Оплата (RP)"], ...records].map(row => row.map(csv).join(",")).join("\r\n"));
  }));

  app.post(endpoint, write(async (req, res) => {
    const { clientId, caseId = "", kind, title, description = "", price, providedOn, dueOn } = req.body || {};
    if (!uuid(clientId) || !text(caseId, 200) || typeof kind !== "string" || !Object.hasOwn(serviceKinds, kind) ||
        !text(title, 200) || !title.trim() || !text(description, 8000) || !amount(price) ||
        !date(providedOn) || !date(dueOn) || dueOn < providedOn) return invalid(res);
    const { rows: [service] } = await pool.query(`WITH changed AS (
      INSERT INTO rpm_crm_services(id,user_id,client_id,case_id,kind,title,description,amount,provided_on,due_on)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 WHERE EXISTS
        (SELECT 1 FROM rpm_crm_clients WHERE user_id=$2 AND id=$3 AND archived_at IS NULL)
        AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM rpm_cases WHERE user_id=$2 AND id::text=$4 AND crm_client_id=$3))
      RETURNING id,user_id,client_id
    ), logged AS (
      INSERT INTO rpm_crm_activity(user_id,client_id,action) SELECT user_id,client_id,'service_created' FROM changed
    ) SELECT id FROM changed`, [randomUUID(),req.userId,clientId,caseId || null,kind,title.trim(),description.trim(),price,providedOn,dueOn]);
    if (!service) return missing(res);
    res.status(201).set("Cache-Control", "no-store").json(service);
  }));

  app.post(endpoint + "/:id/payments", write(async (req, res) => {
    const { id } = req.params;
    const { paymentId, value } = req.body || {};
    if (!uuid(id) || !uuid(paymentId) || !amount(value)) return invalid(res);
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const { rows: [service] } = await db.query(`SELECT amount::text,client_id,cancelled_at FROM rpm_crm_services
        WHERE user_id=$1 AND id=$2 FOR UPDATE`, [req.userId,id]);
      if (!service) return missing(res);
      const { rows: [existing] } = await db.query(`SELECT service_id,amount::text FROM rpm_crm_payments
        WHERE user_id=$1 AND id=$2`, [req.userId,paymentId]);
      if (existing) return existing.service_id === id && existing.amount === value
        ? res.json({ id: paymentId }) : conflict(res);
      const { rows: [total] } = await db.query(`SELECT COALESCE(sum(amount),0)::text AS paid FROM rpm_crm_payments
        WHERE user_id=$1 AND service_id=$2`, [req.userId,id]);
      if (service.cancelled_at || BigInt(total.paid) + BigInt(value) > BigInt(service.amount)) return conflict(res);
      const result = await db.query(`INSERT INTO rpm_crm_payments(user_id,service_id,id,amount)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [req.userId,id,paymentId,value]);
      if (!result.rows.length) return conflict(res);
      await db.query("INSERT INTO rpm_crm_activity(user_id,client_id,action) VALUES($1,$2,'payment_received')",
        [req.userId,service.client_id]);
      await db.query("COMMIT");
      res.status(201).set("Cache-Control", "no-store").json({ id: paymentId });
    } finally {
      try { await db.query("ROLLBACK"); } finally { db.release(); }
    }
  }));

  app.post(endpoint + "/:id/cancel", write(async (req, res) => {
    const { id } = req.params;
    if (!uuid(id)) return invalid(res);
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const { rows: [service] } = await db.query(`SELECT cancelled_at FROM rpm_crm_services
        WHERE user_id=$1 AND id=$2 FOR UPDATE`, [req.userId,id]);
      if (!service) return missing(res);
      if (service.cancelled_at) return res.json({ id });
      const { rows } = await db.query("SELECT 1 FROM rpm_crm_payments WHERE user_id=$1 AND service_id=$2 LIMIT 1", [req.userId,id]);
      if (rows.length) return res.status(409).json({ error: "Услугу с зарегистрированной оплатой нельзя отменить." });
      await db.query(`WITH changed AS (UPDATE rpm_crm_services SET cancelled_at=now()
          WHERE user_id=$1 AND id=$2 RETURNING user_id,client_id)
        INSERT INTO rpm_crm_activity(user_id,client_id,action) SELECT user_id,client_id,'service_cancelled' FROM changed`, [req.userId,id]);
      await db.query("COMMIT");
      res.json({ id });
    } finally {
      try { await db.query("ROLLBACK"); } finally { db.release(); }
    }
  }));
}
