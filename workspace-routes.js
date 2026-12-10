import { registerRichAnnouncements } from "./rich-announcement-routes.js";
import { isTheme } from "./public/theme-catalog.js";
import { appearanceRevision, saveAppearance } from "./appearance.js";
import { randomUUID } from "node:crypto";
import { registerPracticeCases } from "./practice-cases.js";
import { registerPracticeFinance } from "./practice-finance.js";
import { registerPracticeTasks } from "./practice-tasks.js";
import { registerPracticeDocuments } from "./practice-documents.js";
import registerLectures from "./lecture-routes.js";
import registerGovernmentEditions from "./government-editions.js";
import registerGovernmentDress from "./government-dress.js";
import registerRoleplay from "./roleplay-library.js";
import registerGovernmentTrainingResults, { trainingResult } from "./government-training-results.js";
import { requestLimit } from "./request-limits.js";
import bcrypt from "bcryptjs";
import { citation, documentDisplayText, documentEntries, resolveNorm, searchableEntries } from "./documents.js";
import { gradeQuestion, makeQuestions, summarizeTraining, validateQuestion } from "./training.js";
import { destroyLoginSession, recordAdminAuth } from "./customer-auth-routes.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const profileFields = `username, rp_nickname, COALESCE(display_name,rp_nickname) AS display_name, avatar_data,
  COALESCE(theme,'quantum-purple') AS theme, appearance_preferences AS preferences, ${appearanceRevision} AS appearance_revision`;
function validAvatar(value) {
  if (typeof value !== "string" || value.length > 670_000) return false;
  const match = value.match(/^data:image\/(png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i);
  if (!match) return false;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > 500_000) return false;
  switch (match[1].toLowerCase()) {
    case "png": return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "jpeg": return bytes.subarray(0, 3).toString("hex") === "ffd8ff";
    case "webp": return bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  }
}
const metadata = ({ id, name, type, organization, revision, status, addedAt, source, archivedAt }) =>
  ({ id, name, type: type || "law", organization, revision, status, addedAt, source, archivedAt });

function route(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      console.error("Workspace request failed", req.route.path, error.code || error.name);
      if (req.route.path.startsWith("/api/training/") && ["42P01", "42703"].includes(error.code)) {
        return res.status(503).json({ error: "Хранилище учебного прогресса не готово. Администратору базы нужно проверить миграцию 002_workspace.sql." });
      }
      if (req.route.path.startsWith("/api/workspace/") && error.code === "42P01") {
        return res.status(503).json({ error: "Хранилище рабочего пространства недоступно. Проверьте миграцию 004_workspace_personal.sql." });
      }
      if (req.route.path.startsWith("/api/admin/self") && error.code === "42P01") {
        return res.status(503).json({ error: "Хранилище кабинета не готово. Администратору базы нужно проверить миграцию 002_workspace.sql." });
      }
      res.status(500).json({ error: "Не удалось выполнить запрос. Попробуйте позже." });
    }
  };
}

export default function registerWorkspace(app, { pool, requireAdmin, loadLaws, loadBundledLaws, getDocuments, sendWorkspace, generateText,
  projectRecords = async () => [], trainingDocs = async () => [] }) {
  const requireSession = (req, res, next) => {
    if (req.adminSessionVerified) return next();
    return res.status(401).json({ error: "Войдите через /admin-login для управления сессиями и паролем." });
  };
  const audit = (userId, action, result, db = pool) => db.query(
    "INSERT INTO rpm_admin_activity (user_id, action, result) VALUES ($1, $2, $3)", [userId, action, result]);
  const requireWorkspaceSession = (req, res, next) => {
    if (req.adminSessionVerified || req.isCustomer) return next();
    res.status(401).json({ error: "Для доступа войдите в аккаунт через форму входа." });
  };
  app.use(["/api/documents", "/api/training", "/api/workspace"], requireWorkspaceSession);
  registerLectures(app, { pool, route, requireSession: requireWorkspaceSession, loadLaws, getDocuments, generate: generateText });
  registerGovernmentEditions(app, { pool, route, loadBundledLaws });
  registerGovernmentDress(app, { pool, route, loadLaws, getDocuments, generate: generateText });
  registerRoleplay(app,{pool,route});
  registerGovernmentTrainingResults(app,{pool,route});
  const crmReads = requestLimit(pool, "practice:read", 240, 60_000);
  const crmWrites = requestLimit(pool, "practice:write", 100, 60_000);
  app.use("/api/workspace/practice", (req, res, next) =>
    (req.method === "GET" || req.method === "HEAD" ? crmReads : crmWrites)(req, res, next));
  registerPracticeCases(app, pool, route);
  registerPracticeFinance(app, pool, route);
  registerPracticeTasks(app, pool, route);
  registerPracticeDocuments(app, pool, route);

  const clientPath = "/api/workspace/clients";
  const clientSummary = "id, rp_name, contact, organization, created_at, updated_at, archived_at, category, status, tags";
  const clientFields = clientSummary + ", notes, position, rp_passport, first_contact_on::text AS first_contact_on";
  const badClient = res => res.status(400).json({ error: "Проверьте поля карточки клиента." });
  const missingClient = res => res.status(404).json({ error: "Клиент не найден." });
  app.get(clientPath, route(async (req, res) => {
    const { q = "", page = "1", archived = "false", sort = "recent", status = "" } = req.query;
    const sorting = { recent: "updated_at DESC, id", name: "lower(rp_name), id" };
    if (typeof q !== "string" || q.length > 120 || typeof page !== "string" || !/^[1-9]\d{0,3}$/.test(page) ||
        !["", "new", "active", "waiting", "completed"].includes(status) ||
        !["true", "false"].includes(archived) || typeof sort !== "string" || !Object.hasOwn(sorting, sort)) return badClient(res);
    const { rows } = await pool.query(`SELECT ${clientSummary} FROM rpm_crm_clients
      WHERE user_id=$1 AND (archived_at IS NOT NULL)=$2
        AND ($3='' OR strpos(lower(concat_ws(' ', rp_name, organization, contact, position, array_to_string(tags, ' '))), lower($3))>0)
        AND ($5='' OR status=$5)
      ORDER BY ${sorting[sort]} LIMIT 26 OFFSET $4`, [req.userId, archived === "true", q.trim(), (Number(page) - 1) * 25, status]);
    res.set("Cache-Control", "no-store").json({ clients: rows.slice(0, 25), hasNext: rows.length > 25 });
  }));
  app.get(clientPath + "/:id", route(async (req, res) => {
    if (!uuid.test(req.params.id)) return missingClient(res);
    const { rows: [client] } = await pool.query(`SELECT ${clientFields} FROM rpm_crm_clients WHERE user_id=$1 AND id=$2`,
      [req.userId, req.params.id]);
    if (!client) return missingClient(res);
    const [{ rows: history }, { rows: cases }] = await Promise.all([
      pool.query(`SELECT action, detail, created_at FROM rpm_crm_activity
        WHERE user_id=$1 AND client_id=$2 ORDER BY id DESC LIMIT 50`, [req.userId, client.id]),
      pool.query(`SELECT id::text, title FROM rpm_cases
        WHERE user_id=$1 AND crm_client_id=$2 ORDER BY updated_at DESC, id`, [req.userId, client.id])
    ]);
    res.set("Cache-Control", "no-store").json({ client, history, cases });
  }));

  app.post(clientPath + "/:id/interactions", route(async (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(403).json({ error: "Недопустимый запрос." });
    }
    if (!uuid.test(req.params.id)) return missingClient(res);
    const { detail } = req.body || {};
    if (typeof detail !== "string" || !detail.trim() || detail.length > 4000 || detail.includes("\0")) return badClient(res);
    const { rows: [record] } = await pool.query(`INSERT INTO rpm_crm_activity(user_id,client_id,action,detail)
      SELECT user_id,id,'interaction',$3 FROM rpm_crm_clients WHERE user_id=$1 AND id=$2
      RETURNING action,detail,created_at`, [req.userId,req.params.id,detail.trim()]);
    if (!record) return missingClient(res);
    res.status(201).set("Cache-Control", "no-store").json(record);
  }));

  app.put(clientPath + "/:id/case", route(async (req, res) => {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(403).json({ error: "Недопустимый запрос." });
    }
    if (!uuid.test(req.params.id)) return missingClient(res);
    const { caseId } = req.body || {};
    if (typeof caseId !== "string" || !caseId || caseId.length > 200 || caseId.includes("\0")) return badClient(res);
    const { rows: [linked] } = await pool.query(`WITH changed AS (
      UPDATE rpm_cases SET crm_client_id=$2
      WHERE user_id=$1 AND id::text=$3 AND crm_client_id IS NULL
        AND EXISTS (SELECT 1 FROM rpm_crm_clients WHERE user_id=$1 AND id=$2 AND archived_at IS NULL)
      RETURNING user_id,crm_client_id
    ), logged AS (
      INSERT INTO rpm_crm_activity(user_id,client_id,action)
      SELECT user_id,crm_client_id,'case_linked' FROM changed
    )
    SELECT 1 FROM changed
    UNION ALL SELECT 1 FROM rpm_cases WHERE user_id=$1 AND id::text=$3 AND crm_client_id=$2`,
    [req.userId, req.params.id, caseId]);
    if (!linked) return res.status(404).json({ error: "Дело недоступно для привязки к этому клиенту." });
    res.set("Cache-Control", "no-store").json({ linked: true });
  }));

  function saveClient(create) {
    return route(async (req, res) => {
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
        return res.status(403).json({ error: "Недопустимый запрос." });
      }
      if (!create && !uuid.test(req.params.id)) return missingClient(res);
      const { rp_name, contact = "", organization = "", notes = "", archived = false,
        position, rp_passport, first_contact_on, category, status, tags } = req.body || {};
      const validText = (value, limit) => typeof value === "string" && value.length <= limit && !value.includes("\0");
      const values = [rp_name, contact, organization, notes];
      const date = first_contact_on ? new Date(first_contact_on + "T00:00:00Z") : null;
      if (!values.every((value, index) => validText(value, [120, 500, 160, 8000][index])) ||
          !rp_name.trim() || typeof archived !== "boolean" ||
          (position !== undefined && !validText(position, 160)) ||
          (rp_passport !== undefined && !validText(rp_passport, 64)) ||
          (first_contact_on !== undefined && (typeof first_contact_on !== "string" || (first_contact_on !== "" &&
            (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(first_contact_on) || !Number.isFinite(+date) ||
             date.toISOString().slice(0, 10) !== first_contact_on)))) ||
          (category !== undefined && !["individual","public_servant","business","organization","regular","other"].includes(category)) ||
          (status !== undefined && !["new","active","waiting","completed"].includes(status)) ||
          (tags !== undefined && (!Array.isArray(tags) || tags.length > 20 || !tags.every(tag => validText(tag, 40) && tag.trim())))) {
        return badClient(res);
      }
      const params = [req.userId, create ? randomUUID() : req.params.id, ...values.map(value => value.trim()), archived,
        position?.trim(), rp_passport?.trim(), first_contact_on, category, status,
        tags && [...new Set(tags.map(tag => tag.trim()))]];
      const change = create
        ? `INSERT INTO rpm_crm_clients (user_id,id,rp_name,contact,organization,notes,archived_at,position,rp_passport,first_contact_on,category,status,tags)
            VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7::boolean THEN now() END,COALESCE($8,''),COALESCE($9,''),
              NULLIF($10,'')::date,COALESCE($11,'individual'),COALESCE($12,'new'),COALESCE($13::text[],'{}'))`
        : `UPDATE rpm_crm_clients SET rp_name=$3,contact=$4,organization=$5,notes=$6,updated_at=now(),
            archived_at=CASE WHEN $7::boolean THEN COALESCE(archived_at,now()) END,
            position=COALESCE($8,position),rp_passport=COALESCE($9,rp_passport),
            first_contact_on=CASE WHEN $10::text IS NULL THEN first_contact_on ELSE NULLIF($10,'')::date END,
            category=COALESCE($11,category),status=COALESCE($12,status),tags=COALESCE($13,tags)
            WHERE user_id=$1 AND id=$2`;
      const { rows: [saved] } = await pool.query(`WITH changed AS (${change} RETURNING user_id, ${clientFields}),
        logged AS (INSERT INTO rpm_crm_activity(user_id,client_id,action)
          SELECT user_id,id,CASE WHEN $7 THEN 'archived' ELSE $14 END FROM changed RETURNING action,created_at)
        SELECT to_jsonb(changed)-'user_id' AS client, to_jsonb(logged) AS activity FROM changed CROSS JOIN logged`,
      [...params, create ? "created" : "updated"]);
      if (!saved) return missingClient(res);
      res.status(create ? 201 : 200).set("Cache-Control", "no-store").json(saved);
    });
  }

  app.post(clientPath, saveClient(true));
  app.put(clientPath + "/:id", saveClient(false));

  app.get("/admin", requireAdmin, requireSession, (req, res, next) => {
    if (req.isOwner) return res.redirect(302, "/?tab=dashboard");
    return sendWorkspace(req, res, next);
  });
  app.get(["/charters", "/training"], sendWorkspace);

  const governmentLinks = "/api/workspace/government/links";
  app.get(governmentLinks, route(async (req, res) => {
    const { rows } = await pool.query("SELECT key,label,url,description,category FROM rpm_government_links ORDER BY category,label,key");
    res.set("Cache-Control", "no-store").json(rows);
  }));
  function saveGovernmentLink(create) {
    return route(async (req, res) => {
      if (!req.isOwner || !req.adminSessionVerified) return res.status(403).json({ error: "Доступно владельцу." });
      const { label, url, description, category } = req.body || {};
      if (typeof label !== "string" || !label.trim() || label.length > 120 || typeof url !== "string" || url.length > 800 ||
          (description !== undefined && (typeof description !== "string" || description.length > 500)) ||
          (category !== undefined && !["general","legal","documents","discord"].includes(category))) {
        return res.status(400).json({ error: "Укажите название и адрес ссылки." });
      }
      let address;
      try { address = new URL(url); } catch { return res.status(400).json({ error: "Некорректный адрес." }); }
      if (address.protocol !== "https:" || address.username || address.password) {
        return res.status(400).json({ error: "Допускаются только ссылки HTTPS без учётных данных." });
      }
      const key = create ? randomUUID() : req.params.key;
      if (["parole-blacklist","families"].includes(key) &&
          (address.hostname !== "discord.com" || !/^\/channels\/\d+\/\d+\/?$/u.test(address.pathname))) {
        return res.status(400).json({ error: "Укажите ссылку на канал Discord." });
      }
      if (["secretary","chair","lawyer"].includes(key) &&
          (address.hostname !== "docs.google.com" || !/^\/forms\/(?:d\/e\/|d\/)[\w-]+\/viewform\/?$/u.test(address.pathname))) {
        return res.status(400).json({ error: "Укажите ссылку для прохождения Google Forms." });
      }
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        await db.query("SELECT pg_advisory_xact_lock(59049)");
        const duplicate = await db.query("SELECT 1 FROM rpm_government_links WHERE url=$1 AND key<>$2",[address.href,key]);
        if (duplicate.rowCount) {
          await db.query("ROLLBACK");
          return res.status(409).json({error:"Этот адрес уже есть в каталоге."});
        }
        const sql = create ? "INSERT INTO rpm_government_links(key,label,url,description,category) VALUES($1,$2,$3,COALESCE($4,''),COALESCE($5,'general'))" :
          "UPDATE rpm_government_links SET label=$2,url=$3,description=COALESCE($4,description),category=COALESCE($5,category),updated_at=now() WHERE key=$1";
        const {rows:[item]} = await db.query(sql + " RETURNING key,label,url,description,category",[key,label.trim(),address.href,description?.trim() ?? null,category ?? null]);
        await db.query("COMMIT");
        if (!item) return res.status(404).json({ error: "Ссылка не найдена." });
        res.status(create ? 201 : 200).json(item);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      } finally { db.release(); }
    });
  }
  app.post(governmentLinks, saveGovernmentLink(true));
  app.patch(governmentLinks + "/:key", saveGovernmentLink(false));

  app.get("/api/documents", route(async (req, res) => {
    res.json(getDocuments(await loadLaws()).map(metadata));
  }));
  app.get("/api/documents/resolve", route(async (req, res) => {
    const laws = await loadLaws();
    const result = resolveNorm([...getDocuments(laws), ...(laws.archivedDocuments || [])], String(req.query.q || "").slice(0, 800));
    res.json({ ...result, message: {
      missing: "Норма с указанными реквизитами не найдена.",
      ambiguous: "Найдено несколько норм. Уточните главу, раздел, статью или редакцию.",
      confirmed: "Норма подтверждена."
    }[result.status] });
  }));
  app.get("/api/documents/:id", route(async (req, res) => {
    const laws = await loadLaws();
    const archive = laws.archivedDocuments || [];
    const doc = [...getDocuments(laws), ...archive].find(item => item.id === req.params.id);
    if (!doc) return res.status(404).json({ error: "Документ не найден." });
    res.json({
      ...metadata(doc), fullText: documentDisplayText(doc),
      structure: documentEntries(doc).filter(entry => Number.isInteger(entry.line)), history: archive.filter(item => item.documentId === (doc.documentId || doc.id)).map(metadata)
    });
  }));

  app.get("/api/admin/self", requireSession, route(async (req, res) => {
    const [profile, history, stats] = await Promise.allSettled([
      pool.query(`SELECT ${profileFields} FROM rpm_users WHERE id=$1 AND role='admin' AND status='active'`, [req.userId]),
      pool.query("SELECT action, result, created_at FROM rpm_admin_activity WHERE user_id=$1 ORDER BY id DESC LIMIT 50", [req.userId]),
      pool.query(`SELECT (SELECT count(*) FROM rpm_cases WHERE user_id=$1)::int AS cases,
        (SELECT count(*) FROM rpm_training_attempts WHERE user_id=$1 AND completed_at IS NOT NULL)::int AS training`, [req.userId])
    ]);
    if (profile.status === "rejected") throw profile.reason;
    if (!profile.value.rowCount) return res.status(404).json({ error: "Профиль не найден." });
    res.set("Cache-Control", "no-store").json({ profile: profile.value.rows[0],
      history: history.value?.rows ?? null, stats: stats.value?.rows[0] ?? null });
  }));
  app.patch("/api/admin/self/profile", requireSession, route((req, res) =>
    saveAppearance(pool, req.userId, req.body, res)));
  app.put("/api/admin/self/profile", requireSession, route(async (req, res) => {
    const { rp_nickname: rp, display_name: name, avatar_data: avatar, theme } = req.body || {};
    if ([rp, name].some(value => typeof value !== "string" || !value.trim() || value.length > 64) ||
        (theme !== undefined && !isTheme(theme)) ||
        (avatar != null && !validAvatar(avatar))) {
      return res.status(400).json({ error: "Проверьте имена, тему и формат аватара." });
    }
    const result = await pool.query(`WITH updated AS (
      UPDATE rpm_users SET rp_nickname=$2, display_name=$3, avatar_data=CASE WHEN $4 THEN $5 ELSE avatar_data END, theme=COALESCE($6, theme)
      WHERE id=$1 AND role='admin' AND status='active' RETURNING id, ${profileFields}
    ), logged AS (
      INSERT INTO rpm_admin_activity (user_id, action, result) SELECT id, 'Профиль', 'Сохранён' FROM updated
    ) SELECT username, rp_nickname, display_name, avatar_data, theme, preferences FROM updated`,
    [req.userId, rp.trim(), name.trim(), avatar !== undefined, avatar ?? null, theme ?? null]);
    if (!result.rowCount) return res.status(404).json({ error: "Профиль не найден." });
    res.json({ success: true, profile: result.rows[0] });
  }));
  app.post("/api/admin/self/logout", requireSession, route(async (req, res) => {
    await destroyLoginSession(req, res, { clearDevice: false });
    await recordAdminAuth(pool, req.userId, "Выход");
    res.json({ success: true });
  }));
  app.post("/api/admin/self/password", requireSession, requestLimit(pool, "admin:password", 12, 15 * 60_000, { refundOnSuccess: true }), route(async (req, res) => {
    const { current, password, confirmation } = req.body || {};
    if (typeof current !== "string" || Buffer.byteLength(current) > 72 || typeof password !== "string" ||
        password.length < 12 || Buffer.byteLength(password) > 72 || password !== confirmation) {
      return res.status(400).json({ error: "Пароль должен содержать от 12 символов и до 72 байт. Проверьте подтверждение." });
    }
    const user = (await pool.query("SELECT password_hash FROM rpm_users WHERE id=$1", [req.userId])).rows[0];
    if (!user || !(await bcrypt.compare(current, user.password_hash))) {
      await audit(req.userId, "Смена пароля", "Отклонена");
      return res.status(400).json({ error: "Текущий пароль указан неверно." });
    }
    const updated = await pool.query(`WITH updated AS (
      UPDATE rpm_users SET password_hash=$2 WHERE id=$1 AND password_hash=$3 AND role='admin' AND status='active' RETURNING id
    ), ended AS (
      DELETE FROM rpm_sessions WHERE sid <> $4 AND sess->>'userId' IN (SELECT id::text FROM updated)
    ) INSERT INTO rpm_admin_activity (user_id, action, result) SELECT id, 'Смена пароля', 'Выполнена' FROM updated`,
    [req.userId, await bcrypt.hash(password, 12), user.password_hash, req.sessionID]);
    if (!updated.rowCount) return res.status(409).json({ error: "Пароль уже был изменён. Повторите вход." });
    res.json({ success: true });
  }));
  app.get("/api/admin/self/sessions", requireSession, route(async (req, res) => {
    const result = await pool.query(`SELECT d.device_name, d.last_seen_at, s.expire, s.sid=$2 AS current,
      md5(s.sid) AS id FROM rpm_sessions s JOIN rpm_devices d ON d.id::text=s.sess->>'deviceId'
      WHERE s.sess->>'userId'=$1 AND d.user_id=$1::bigint AND d.revoked_at IS NULL AND s.expire>now()
      ORDER BY d.last_seen_at DESC`, [String(req.userId), req.sessionID]);
    res.json(result.rows);
  }));
  app.get("/api/admin/self/devices", requireSession, route(async (req, res) => {
    const result = await pool.query(`SELECT id, device_name, last_seen_at, id::text=$2 AS current
      FROM rpm_devices WHERE user_id=$1 AND revoked_at IS NULL ORDER BY last_seen_at DESC`,
    [req.userId, req.session.deviceId]);
    res.json(result.rows);
  }));
  app.delete("/api/admin/self/devices/:id", requireSession, route(async (req, res) => {
    const { id } = req.params;
    if (!/^[a-z0-9-]{1,64}$/i.test(id) || id === req.session.deviceId) {
      return res.status(400).json({ error: "Для текущего устройства используйте выход из аккаунта." });
    }
    const result = await pool.query(`WITH revoked AS (
      UPDATE rpm_devices SET revoked_at=now() WHERE id::text=$2 AND user_id=$1 AND revoked_at IS NULL RETURNING id
    ), removed AS (
      DELETE FROM rpm_sessions WHERE sess->>'userId'=$1::bigint::text AND sess->>'deviceId' IN (SELECT id::text FROM revoked)
    ) INSERT INTO rpm_admin_activity (user_id, action, result) SELECT $1, 'Устройство', 'Отключено' FROM revoked`,
    [req.userId, id]);
    res.json({ success: true, revoked: result.rowCount > 0 });
  }));
  app.delete("/api/admin/self/sessions/:id", requireSession, route(async (req, res) => {
    const { id } = req.params;
    if (id !== "others" && !/^[a-f0-9]{32}$/.test(id)) return res.status(400).json({ error: "Сессия не найдена." });
    const result = await pool.query(`WITH removed AS (
      DELETE FROM rpm_sessions WHERE sess->>'userId'=$1 AND sid<>$2 AND ($3='others' OR md5(sid)=$3) RETURNING sid
    ) INSERT INTO rpm_admin_activity (user_id, action, result)
      SELECT $1::bigint, 'Завершение сессий', 'Завершены' WHERE EXISTS (SELECT 1 FROM removed)`, [String(req.userId), req.sessionID, id]);
    res.json({ success: true, revoked: result.rowCount > 0 });
  }));


  const documentLink = (id, anchor) => "/charters?doc=" + encodeURIComponent(id) + (anchor ? "#" + encodeURIComponent(anchor) : "");
  const normResult = (doc, entry) => ({
    category: entry ? (doc.type === "law" ? "law" : "charter") : "document",
    target: entry ? doc.id + ":" + entry.id : doc.id,
    title: entry ? citation(doc, entry) : doc.name,
    href: documentLink(doc.id, entry?.id),
    type: entry ? "article" : doc.type === "law" ? "law" : "document",
    description: entry ? doc.name : doc.organization
  });
  const caseResult = record => ({ category: "case", target: String(record.id), title: record.title,
    href: "/?tab=history&case=" + encodeURIComponent(record.id) });
  const questionResult = (attempt, index) => ({ category: "question", target: attempt.id + ":" + index,
    title: attempt.questions[index].prompt, href: "/training?review=" + attempt.id + "#" + index });
  const ownedCases = (userId, search = "") => pool.query(
    "SELECT id, title FROM rpm_cases WHERE user_id=$1 AND ($2='' OR strpos(lower(title || ' ' || data::text), $2)>0) ORDER BY updated_at DESC LIMIT 15",
    [userId, search]);
  const completed = userId => pool.query(
    "SELECT id, mode, questions, answers, completed_at FROM rpm_training_attempts WHERE user_id=$1 AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 30",
    [userId]);

  app.get("/api/workspace/search", route(async (req, res) => {
    const term = String(req.query.q || "").trim().toLowerCase().slice(0, 120);
    if (term.length < 2) return res.json([]);
    const [laws, cases, attempts, rules] = await Promise.all([loadLaws(), ownedCases(req.userId, term), completed(req.userId), projectRecords(term)]);
    const documents = getDocuments(laws);
    const includes = value => String(value || "").toLowerCase().includes(term);
    const catalog = documents.filter(doc => includes(doc.name) || includes(doc.organization)).map(doc => normResult(doc));
    const provisions = documents.flatMap(doc => searchableEntries(doc).filter(entry =>
      entry.id && (includes(citation(doc, entry)) || includes(entry.text))).slice(0, 4).map(entry => normResult(doc, entry)));
    const materials = attempts.rows.flatMap(attempt => attempt.questions.flatMap((question, index) =>
      includes(question.prompt) ? [questionResult(attempt, index)] : [])).slice(0, 8);
    const project = rules.map(rule => ({ category: "project-rule", type: "project-rule", target: rule.provisionId,
      title: rule.reference, href: rule.href, description: "Правила проекта · OOC" }));
    res.set("Cache-Control", "no-store").json([...catalog.slice(0, 12), ...cases.rows.map(caseResult), ...materials, ...project, ...provisions.slice(0, 20)]);
  }));

  async function resolveFavorite(userId, category, target, documents) {
    if (category === "government-roleplay") {
      if (!uuid.test(target)) return null;
      const {rows:[item]} = await pool.query("SELECT data FROM rpm_roleplay_library WHERE id=$1 AND shared AND NOT archived",[target]);
      return item && {category,target,title:item.data.title,description:item.data.description,href:"/?tab=government&section=roleplay",type:"document"};
    }
    if (category === "government-link") {
      const { rows:[item] } = await pool.query("SELECT label,url,description FROM rpm_government_links WHERE key=$1",[target]);
      return item && { category,target,title:item.label,href:item.url,description:item.description,type:"link" };
    }
    if (category === "case") {
      const { rows: [record] } = await pool.query("SELECT id, title FROM rpm_cases WHERE user_id=$1 AND id::text=$2", [userId, target]);
      return record && caseResult(record);
    }
    if (category === "question") {
      const [id, index, extra] = target.split(":");
      if (!uuid.test(id) || !/^\d+$/.test(index || "") || extra !== undefined) return null;
      const { rows: [attempt] } = await pool.query("SELECT id, questions FROM rpm_training_attempts WHERE user_id=$1 AND id=$2 AND completed_at IS NOT NULL", [userId, id]);
      return attempt?.questions[index] && questionResult(attempt, Number(index));
    }
    if (!["law", "charter", "document"].includes(category)) return null;
    const [id, anchor, extra] = target.split(":");
    if (extra !== undefined) return null;
    const doc = documents.find(item => item.id === id);
    if (!doc) return null;
    if (category === "document") return anchor === undefined ? normResult(doc) : null;
    const entry = searchableEntries(doc).find(item => item.id === anchor);
    const result = entry && normResult(doc, entry);
    return result?.category === category ? result : null;
  }

  app.get("/api/workspace/favorites", route(async (req, res) => {
    const [laws, favorite] = await Promise.all([
      loadLaws(),
      pool.query("SELECT category,target,created_at FROM rpm_workspace_favorites WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [req.userId])
    ]);
    const documents = getDocuments(laws);
    const results = await Promise.all(favorite.rows.map(async ({ category, target, created_at }) => {
      const item = await resolveFavorite(req.userId, category, target, documents);
      return item && { ...item, created_at };
    }));
    res.set("Cache-Control", "no-store").json(results.filter(Boolean));
  }));
  app.put("/api/workspace/favorites", route(async (req, res) => {
    const { category, target, saved } = req.body || {};
    if (typeof category !== "string" || typeof target !== "string" || target.length > 160 || typeof saved !== "boolean") {
      return res.status(400).json({ error: "Проверьте параметры избранного." });
    }
    if (saved) {
      const result = await resolveFavorite(req.userId, category, target, getDocuments(await loadLaws()));
      if (!result) return res.status(404).json({ error: "Материал не найден." });
      await pool.query("INSERT INTO rpm_workspace_favorites(user_id,category,target) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [req.userId, category, target]);
    } else {
      await pool.query("DELETE FROM rpm_workspace_favorites WHERE user_id=$1 AND category=$2 AND target=$3", [req.userId, category, target]);
    }
    res.json({ saved });
  }));

  const upcomingEvents = userId => pool.query(`SELECT e.id,e.title,e.starts_at,e.category,c.id::text AS case_id,e.crm_kind
    FROM rpm_workspace_events e LEFT JOIN rpm_cases c ON c.user_id=e.user_id AND c.id::text=e.case_id
    WHERE e.user_id=$1 AND e.starts_at>=now() ORDER BY e.starts_at LIMIT 30`, [userId]);
  app.get("/api/workspace/events", route(async (req, res) => {
    if (req.query.from === undefined && req.query.to === undefined) {
      return res.set("Cache-Control", "no-store").json((await upcomingEvents(req.userId)).rows);
    }
    const from = new Date(String(req.query.from));
    const to = new Date(String(req.query.to));
    if (!Number.isFinite(+from) || !Number.isFinite(+to) || to <= from || to - from > 370 * 86_400_000) {
      return res.status(400).json({ error: "Укажите корректный период календаря." });
    }
    const { rows } = await pool.query(`SELECT e.id,e.title,e.starts_at,e.category,c.id::text AS case_id
      FROM rpm_workspace_events e LEFT JOIN rpm_cases c ON c.user_id=e.user_id AND c.id::text=e.case_id
      WHERE e.user_id=$1 AND e.starts_at >= $2 AND e.starts_at < $3 ORDER BY e.starts_at`, [req.userId, from, to]);
    res.set("Cache-Control", "no-store").json(rows);
  }));
  app.get("/api/workspace/event-cases", route(async (req, res) => {
    const { rows } = await pool.query(`SELECT id::text, title FROM rpm_cases
      WHERE user_id=$1 AND (NOT $2::boolean OR crm_client_id IS NULL) ORDER BY updated_at DESC`,
    [req.userId, req.query.unlinked === "true"]);
    res.set("Cache-Control", "no-store").json(rows);
  }));
  function eventFields(body, updating) {
    const { title, startsAt, category = "personal", caseId = null } = body || {};
    const date = typeof startsAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(startsAt) ? new Date(startsAt) : null;
    if (typeof title !== "string" || !title.trim() || title.length > 120 || !date || !Number.isFinite(+date) ||
        (!updating && +date <= Date.now()) || !["court", "meeting", "consultation", "deadline", "personal"].includes(category) ||
        (caseId !== null && (typeof caseId !== "string" || !caseId || caseId.length > 200))) return null;
    return [title.trim(), date, category, caseId];
  }
  app.post("/api/workspace/events", route(async (req, res) => {
    const values = eventFields(req.body, false);
    if (!values) return res.status(400).json({ error: "Проверьте название, категорию и будущую дату события." });
    const { rows: [event] } = await pool.query(`INSERT INTO rpm_workspace_events(id,user_id,title,starts_at,category,case_id)
      SELECT $1,$2,$3,$4,$5,$6 WHERE $6::text IS NULL OR EXISTS
        (SELECT 1 FROM rpm_cases WHERE user_id=$2 AND id::text=$6)
      RETURNING id,title,starts_at,category,case_id`, [randomUUID(), req.userId, ...values]);
    if (!event) return res.status(404).json({ error: "Дело не найдено." });
    res.status(201).json(event);
  }));
  app.patch("/api/workspace/events/:id", route(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.status(404).json({ error: "Событие не найдено." });
    const values = eventFields(req.body, true);
    if (!values) return res.status(400).json({ error: "Проверьте название, категорию и дату события." });
    const { rows: [event] } = await pool.query(`UPDATE rpm_workspace_events SET title=$3,starts_at=$4,category=$5,case_id=$6
      WHERE id=$1 AND user_id=$2 AND ($6::text IS NULL OR EXISTS
        (SELECT 1 FROM rpm_cases WHERE user_id=$2 AND id::text=$6
          AND (rpm_workspace_events.crm_client_id IS NULL OR crm_client_id=rpm_workspace_events.crm_client_id)))
      RETURNING id,title,starts_at,category,case_id`, [req.params.id, req.userId, ...values]);
    if (!event) return res.status(404).json({ error: "Событие или дело не найдено." });
    res.json(event);
  }));
  app.delete("/api/workspace/events/:id", route(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.status(404).json({ error: "Событие не найдено." });
    const result = await pool.query("DELETE FROM rpm_workspace_events WHERE id=$1 AND user_id=$2", [req.params.id, req.userId]);
    if (!result.rowCount) return res.status(404).json({ error: "Событие не найдено." });
    res.json({ removed: true });
  }));
  registerRichAnnouncements(app,pool,route);
  app.get("/api/workspace/announcements", route(async (req, res) => {
    if (!req.isOwner || !req.adminSessionVerified) return res.status(403).json({ error: "Доступно владельцу." });
    const { rows } = await pool.query(`SELECT id,title,body,published_at,archived_at
      FROM rpm_workspace_announcements ORDER BY published_at DESC,id DESC`);
    res.set("Cache-Control", "no-store").json(rows.map(item => ({
      ...item,
      ...(item.id === crmAnnouncementId ? { title: crmAnnouncementTitle, body: crmAnnouncement.paragraphs.join("\n\n"), audience: "Покупатели с действующей лицензией" } :
        buyerAnnouncementIds.includes(item.id) ? { audience: "Покупатели с действующей лицензией" } :
        item.id === ankAnnouncementId ? { body: ankAnnouncement.paragraphs.join("\n\n"), audience: "Пользователи библиотеки" } :
        { audience: "Все пользователи" })
    })));
  }));
  app.post("/api/workspace/announcements", route(async (req, res) => {
    if (!req.isOwner || !req.adminSessionVerified) return res.status(403).json({ error: "Доступно владельцу." });
    const { title, body = "" } = req.body || {};
    if (typeof title !== "string" || !title.trim() || title.length > 240) return res.status(400).json({ error: "Введите сообщение." });
    if (typeof body !== "string" || body.length > 4000) return res.status(400).json({ error: "Текст должен содержать до 4000 символов." });
    await pool.query("INSERT INTO rpm_workspace_announcements(id,title,body) VALUES($1,$2,$3)", [randomUUID(), title.trim(), body.trim() || null]);
    res.status(201).json({ published: true });
  }));
  app.patch("/api/workspace/announcements/:id", route(async (req, res) => {
    if (!req.isOwner || !req.adminSessionVerified) return res.status(403).json({ error: "Доступно владельцу." });
    const { archived } = req.body || {};
    if (!uuid.test(req.params.id) || typeof archived !== "boolean") return res.status(400).json({ error: "Проверьте объявление и действие." });
    const updated = await pool.query(`UPDATE rpm_workspace_announcements
      SET archived_at=CASE WHEN $2 THEN COALESCE(archived_at,now()) ELSE NULL END WHERE id=$1`, [req.params.id, archived]);
    if (!updated.rowCount) return res.status(404).json({ error: "Объявление не найдено." });
    res.json({ archived });
  }));

  async function personalOverview(userId) {
    const [profile, license, cases, attempts, events] = await Promise.all([
      pool.query("SELECT COALESCE(display_name, rp_nickname, username) AS name FROM rpm_users WHERE id=$1", [userId]),
      pool.query("SELECT expires_at FROM rpm_licenses WHERE user_id=$1 AND status='active' AND expires_at>now() ORDER BY expires_at DESC LIMIT 1", [userId]),
      ownedCases(userId), completed(userId), upcomingEvents(userId)
    ]);
    return { name: profile.rows[0]?.name, expires: license.rows[0]?.expires_at,
      cases: cases.rows.slice(0, 5).map(caseResult), attempts: attempts.rows, events: events.rows.slice(0, 5) };
  }
  const exportTypes = {
    analysis: ["Анализ дела (PDF)", "/?tab=analysis#documentExport"],
    police: ["Проверка полиции (PDF)", "/?tab=police"],
    case: ["Материалы дела (PDF)", "/?tab=history"],
    archive: ["Архив дел (PDF)", "/?tab=history"]
  };
  app.post("/api/workspace/exports", route(async (req, res) => {
    const kind = req.body?.kind;
    if (typeof kind !== "string" || !Object.hasOwn(exportTypes, kind)) {
      return res.status(400).json({ error: "Неизвестный тип документа." });
    }
    await pool.query("INSERT INTO rpm_workspace_exports(id,user_id,kind) VALUES($1,$2,$3)",
      [randomUUID(), req.userId, kind]);
    res.status(201).json({ recorded: true });
  }));
  app.get("/api/workspace/dashboard", route(async (req, res) => {
    const id = req.userId;
    const [{ attempts, ...overview }, { rows: [counts] }, { rows: exports }, { rows: announcements }] = await Promise.all([
      personalOverview(id),
      pool.query(`SELECT
        (SELECT count(*) FROM rpm_cases WHERE user_id=$1)::int AS cases,
        (SELECT count(*) FROM rpm_workspace_exports WHERE user_id=$1)::int AS documents,
        (SELECT count(*) FROM rpm_training_attempts WHERE user_id=$1 AND mode='exam' AND completed_at IS NOT NULL)::int AS exams,
        (SELECT count(*) FROM rpm_workspace_favorites WHERE user_id=$1 AND category IN ('law','charter'))::int AS norms`, [id]),
      pool.query("SELECT kind,created_at FROM rpm_workspace_exports WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5", [id]),
      pool.query(`SELECT id,title FROM rpm_workspace_announcements a WHERE published_at<=now() AND NOT draft
        AND (NOT (metadata ? 'audience') OR EXISTS (SELECT 1 FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id AND r.user_id=$2))
        AND (id<>ALL($1::uuid[]) OR EXISTS (SELECT 1 FROM rpm_licenses WHERE user_id=$2 AND status='active' AND expires_at>now()))
        AND archived_at IS NULL ORDER BY published_at DESC LIMIT 3`, [buyerAnnouncementIds,id])
    ]);
    const recentDocuments = exports.map(({ kind, created_at }) => ({
      category: "document", title: exportTypes[kind][0], href: exportTypes[kind][1], created_at
    }));
    res.set("Cache-Control", "no-store").json({ ...overview, progress: summarizeTraining(attempts), recentDocuments,
      counts, announcements: announcements.map(item => item.id === crmAnnouncementId ? { ...item, title: crmAnnouncementTitle } : item), isAdmin: req.isAdmin === true,
      canAnnounce: Boolean(req.isOwner && req.adminSessionVerified) });
  }));
  const ankAnnouncementId = "7c14d063-15c7-458a-b81c-4a6b3a32b538";
  const crmAnnouncementId = "4cb660fd-d4db-4c4c-b1ae-74420fa45609";
  const governmentAnnouncementId = "54a88a13-2a7d-48be-a958-072efbff7bd6";
  const lectureAnnouncementId = "f47121e8-5e1f-49a7-b2cd-86c3ae128f43";
  const governmentAssistantAnnouncementId = "2d22b9da-7e8f-4f3e-8f52-fe40a96cf1ae";
  const buyerAnnouncementIds = [crmAnnouncementId, governmentAnnouncementId, lectureAnnouncementId, governmentAssistantAnnouncementId];
  const governmentAnnouncementTitle = "RPM Attorney Assistant v0.9.1 · Мэрия и государственная служба";
  const governmentAnnouncement = {
    paragraphs: ["Открыт раздел «Мэрия и государственная служба». В нём доступны Устав Мэрии, дресс-код, конструктор удостоверения, RP-отыгровки, помощник по УДО, официальные ссылки на аттестации и калькулятор надбавок."],
    actions: [{ label: "Открыть раздел Мэрии", href: "/?tab=government" }]
  };
  const crmAnnouncementTitle = "RPM Attorney Assistant v0.9.0 · RPM Legal CRM 2.0";
  const crmAnnouncement = {
    paragraphs: ["В версии 0.9.0 появился расширенный кабинет адвокатской практики. Ведите карточки клиентов и дела, учитывайте игровые гонорары, храните документы, планируйте задачи и просматривайте аналитику практики."],
    actions: [{ label: "Открыть адвокатскую практику", href: "/?tab=clients&practice=overview" }]
  };
  function publishRelease(id, title, body = null) {
    return route(async (req, res) => {
      if (!req.isOwner || !req.adminSessionVerified) return res.status(403).json({ error: "Доступно владельцу." });
      if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") return res.status(403).json({ error: "Недопустимый запрос." });
      const created = await pool.query(`INSERT INTO rpm_workspace_announcements(id,title,body)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [id,title,body]);
      res.status(created.rows.length ? 201 : 200).json({ published: true });
    });
  }
  app.post("/api/workspace/announcements/legal-crm", publishRelease(crmAnnouncementId, crmAnnouncementTitle));
  app.post("/api/workspace/announcements/government-091",
    publishRelease(governmentAnnouncementId, governmentAnnouncementTitle, governmentAnnouncement.paragraphs.join("\n\n")));
  app.post("/api/workspace/announcements/government-092", publishRelease(lectureAnnouncementId,
    "RPM Attorney Assistant v0.9.2 · RPM AI Lecture Studio",
    "Открыт конструктор лекций с учебными черновиками Gemini, самостоятельной подготовкой, библиотекой версий и телесуфлёром."));
  app.post("/api/workspace/announcements/government-093", publishRelease(governmentAssistantAnnouncementId,
    "RPM Attorney Assistant v0.9.3 · RPM Government Assistant",
    [
      "RPM Government Assistant объединяет инструменты Мэрии и государственной службы в одном разделе.",
      "Работа в Мэрии. Откройте Устав с оглавлением и поиском, соберите RP-удостоверение или выберите отыгровку по должности. Здесь же можно проверить дресс-код по источнику, рассчитать УДО, сравнить зарплаты с надбавкой и открыть официальные ресурсы.",
      "Лекции и аттестации. RPM AI Lecture Studio сохраняет версии текста и включает телесуфлёр. Для официальных лекций предусмотрена самостоятельная подготовка. Google Forms открываются отдельно. Внутренние аттестации RPM Training дают баллы из 100, историю и разбор ошибок.",
      "Рабочая практика. Government Assistant отвечает со ссылками на положения, а помощник по УДО переносит черновики клиента, дела и услуги в Legal CRM. Фактически полученная комиссия регистрируется вручную."
    ].join("\n\n")));
  const ankAnnouncement = {
    paragraphs: [
      "Административно-надзорный кодекс обновлён до редакции от 27.11.2026.",
      "Новая редакция содержит 6 глав и 43 статьи. Обновлены положения о надзорной деятельности, полномочиях Правительства и ФБР, порядке проведения проверок и критериях оценки государственных структур.",
      "Юридический ИИ, Live Assistant и остальные инструменты используют актуальную редакцию кодекса.",
      "Рекомендуем ознакомиться с обновлённым законодательством."
    ],
    actions: [
      { label: "Ознакомиться с кодексом", href: documentLink("supervision") },
      { label: "Посмотреть изменения", href: "/charters?view=history&doc=supervision#documentHistory" }
    ]
  };

  async function notifications(userId) {
    const [{ attempts, expires, events }, { rows: reads }, laws, { rows: announcements }, { rows: tasks }, {rows: support}] = await Promise.all([
      personalOverview(userId),
      pool.query("SELECT notification_id FROM rpm_workspace_notification_reads WHERE user_id=$1", [userId]),
      loadLaws(), pool.query(`SELECT id,title,body,rich_html,metadata FROM rpm_workspace_announcements a
        WHERE published_at<=now() AND archived_at IS NULL AND NOT draft
        AND (NOT (metadata ? 'audience') OR EXISTS (
          SELECT 1 FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id AND r.user_id=$2))
        ORDER BY (id=$1) DESC, published_at DESC LIMIT 20`, [ankAnnouncementId,userId]),
      pool.query(`SELECT id,title,starts_at FROM rpm_workspace_events WHERE user_id=$1 AND crm_kind IS NOT NULL
        AND crm_status IN ('open','doing') AND starts_at BETWEEN now()-interval '7 days' AND now()+interval '7 days'
        ORDER BY starts_at LIMIT 30`, [userId]),
      pool.query(`SELECT t.id,t.subject,m.id AS message_id,m.sender_label, left(m.message,180) AS snippet,m.created_at
        FROM rpm_support_tickets t JOIN LATERAL (
          SELECT id,sender_label,message,created_at FROM rpm_support_messages
          WHERE ticket_id=t.id AND sender_type='admin' AND read_at IS NULL ORDER BY id DESC LIMIT 1
        ) m ON true WHERE t.user_id=$1 AND t.customer_deleted_at IS NULL ORDER BY m.id DESC LIMIT 20`,[userId])
    ]);
    const result = attempts.filter(item => item.mode === "exam").map(attempt => {
      const percent = Math.round(Object.values(attempt.answers).filter(item => item.correct).length * 100 / attempt.questions.length);
      return { id: "exam:" + attempt.id, title: "Результат экзамена — " + percent + "%", href: "/training?review=" + attempt.id };
    });
    if (expires && new Date(expires).getTime() - Date.now() <= 7 * 86_400_000) {
      result.unshift({ id: "subscription:" + new Date(expires).toISOString(), title: "Подписка действует до " +
        new Intl.DateTimeFormat("ru", { dateStyle: "long", timeZone: "Europe/Riga" }).format(new Date(expires)), href: "/app/account.html" });
    }
    const now = Date.now();
    const withinWeek = time => Number.isFinite(time) && Math.abs(time - now) <= 7 * 86_400_000;
    for (const event of events.filter(item => !item.crm_kind && withinWeek(new Date(item.starts_at).getTime()))) {
      result.push({ id: "event:" + event.id, title: "Скоро · " + event.title, href: "/?tab=calendar" });
    }
    for (const task of tasks) result.push({ id: "event:" + task.id, title: (+new Date(task.starts_at) < now ? "Просрочено · " : "Скоро · ") +
      task.title, href: "/?tab=clients&practice=tasks" });
    const activeDocuments = getDocuments(laws);
    const hasAnkNotice = announcements.some(item => item.id === ankAnnouncementId) &&
      activeDocuments.some(doc => doc.id === "supervision" && doc.revision === "2026-11-27");
    for (const doc of activeDocuments.filter(item => item.revision &&
        !(hasAnkNotice && item.id === "supervision") &&
        (laws.archivedDocuments || []).some(old => old.documentId === item.id) &&
        withinWeek(Date.parse(item.revision)) && Date.parse(item.revision) <= now)) {
      result.push({ id: "revision:" + doc.id + ":" + doc.revision, title: "Новая редакция · " + doc.name,
        href: documentLink(doc.id) });
    }
    for (const { id, title, body, rich_html, metadata } of announcements) {
      if (id === ankAnnouncementId && !hasAnkNotice) continue;
      if (buyerAnnouncementIds.includes(id) && !expires) continue;
      result.push({ id: "system:" + id, title: id === crmAnnouncementId ? crmAnnouncementTitle : title,
        ...(id === ankAnnouncementId ? ankAnnouncement : id === crmAnnouncementId ? crmAnnouncement :
          id === governmentAnnouncementId ? governmentAnnouncement : body ? { paragraphs: body.split(/\n\s*\n/) } : {}),
        ...(rich_html ? { richHtml:rich_html, summary:body.slice(0,200), category:metadata.category, icon:metadata.icon, href:metadata.href || undefined } : {}),
        ...(id === governmentAssistantAnnouncementId ? { actions: [{ label: "Открыть Government Assistant", href: "/?tab=government" }] } : {}) });
    }
    const seen = new Set(reads.map(item => item.notification_id));
    for (const ticket of support) result.push({id:"support:"+ticket.message_id,title:"Ответ поддержки · "+ticket.subject,
      paragraphs:[ticket.sender_label+" · "+new Date(ticket.created_at).toLocaleString("ru"),ticket.snippet],
      href:"/app/account.html?ticket="+encodeURIComponent(ticket.id)+"#supportSection"});
    return result.map(item => ({ ...item, read: seen.has(item.id) }));
  }
  app.get("/api/workspace/notifications", route(async (req, res) => {
    res.set("Cache-Control", "no-store").json(await notifications(req.userId));
  }));
  app.post("/api/workspace/notifications/read", route(async (req, res) => {
    const { id } = req.body || {};
    if (typeof id !== "string" || !((await notifications(req.userId)).some(item => item.id === id))) {
      return res.status(404).json({ error: "Уведомление не найдено." });
    }
    await pool.query("INSERT INTO rpm_workspace_notification_reads(user_id,notification_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [req.userId, id]);
    res.json({ read: true });
  }));

  app.get("/api/training/progress", route(async (req, res) => {
    const result = await pool.query("SELECT id, mode, questions, answers, created_at,completed_at,government_role,passing_score FROM rpm_training_attempts WHERE user_id=$1 ORDER BY created_at DESC", [req.userId]);
    const progress = summarizeTraining(result.rows);
    const scored = new Map(result.rows.map(item => [item.id,trainingResult(item)]));
    res.json({...progress,history:progress.history.map(item => ({...item,...(scored.get(item.id) ? {training:scored.get(item.id)} : {})}))});
  }));
  function publicQuestions(questions, mode) {
    return questions.map(({ text, reference, anchor, prompt, type, choices, documentId }) =>
      mode === "cards" ? { text, reference, anchor, prompt, type, choices, documentId } : { prompt, choices, type });
  }

  app.get("/api/training/attempts/current", route(async (req, res) => {
    const { rows: [attempt] } = await pool.query(`SELECT id, mode, questions, answers FROM rpm_training_attempts
      WHERE user_id=$1 AND completed_at IS NULL ORDER BY created_at DESC LIMIT 1`, [req.userId]);
    if (!attempt || !attempt.questions.every(validateQuestion)) return res.json(null);
    res.set("Cache-Control", "no-store").json({ id: attempt.id, mode: attempt.mode,
      questions: publicQuestions(attempt.questions, attempt.mode),
      index: attempt.questions.findIndex((_, index) => !Object.hasOwn(attempt.answers, index)) });
  }));

  app.get("/api/training/attempts/:id/review", route(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.status(404).json({ error: "Занятие не найдено." });
    const { rows: [attempt] } = await pool.query(`SELECT mode, questions, answers, created_at,completed_at,government_role,passing_score FROM rpm_training_attempts
      WHERE id=$1 AND user_id=$2 AND completed_at IS NOT NULL`, [req.params.id, req.userId]);
    if (!attempt) return res.status(404).json({ error: "Занятие не найдено." });
    res.set("Cache-Control", "no-store").json({...attempt,training:trainingResult(attempt)});
  }));

  async function startAttempt(req, res, mode, questions, governmentRole = null) {
    const id = randomUUID();
    await pool.query(`INSERT INTO rpm_training_attempts (id,user_id,mode,questions,government_role,passing_score)
      VALUES ($1,$2,$3,$4::jsonb,$5,(SELECT passing_score FROM rpm_government_training_settings WHERE role=$5))`,
      [id, req.userId, mode, JSON.stringify(questions),governmentRole]);
    res.json({ id, mode, questions: publicQuestions(questions, mode) });
  }

  app.get("/api/training/documents", route(async (_req, res) => {
    res.set("Cache-Control", "no-store").json([...getDocuments(await loadLaws()), ...await trainingDocs()].map(metadata));
  }));
  app.post("/api/training/attempts", requestLimit(pool, "training:attempt", 15, 60_000), route(async (req, res) => {
    const { mode, size, documentIds, governmentRole } = req.body || {};
    if (!["cards", "quiz", "practice", "exam"].includes(mode) || ![5, 10, 20].includes(size) ||
        !Array.isArray(documentIds) || !documentIds.length || documentIds.length > 50 ||
        documentIds.some(id => typeof id !== "string" || id.length > 100) ||
        (governmentRole !== undefined && !["secretary","chair","lawyer","employee","manager"].includes(governmentRole))) {
      return res.status(400).json({ error: "Выберите документы, режим и размер." });
    }
    const selected = governmentRole === "lawyer" ? ["charter-municipality","advocacy","epk"] :
      governmentRole ? ["charter-municipality"] : documentIds;
    const docs = [...getDocuments(await loadLaws()), ...await trainingDocs()].filter(doc => selected.includes(doc.id));
    const questions = makeQuestions(docs, mode, size, governmentRole);
    if (!questions.length || (["quiz", "exam"].includes(mode) && questions.length !== size)) {
      return res.status(422).json({ error: "Для выбранного размера недостаточно однозначных вопросов. Выберите больше документов или меньший размер." });
    }
    await startAttempt(req, res, mode, questions,governmentRole);
  }));
  app.post("/api/training/attempts/:id/retry", route(async (req, res) => {
    if (!uuid.test(req.params.id)) return res.status(404).json({ error: "Занятие не найдено." });
    const { rows } = await pool.query(
      "SELECT mode, questions, answers,government_role FROM rpm_training_attempts WHERE id=$1 AND user_id=$2 AND completed_at IS NOT NULL",
      [req.params.id, req.userId]
    );
    if (!rows.length) return res.status(404).json({ error: "Завершённое занятие не найдено." });
    const attempt = rows[0];
    const referencedIds = new Set(attempt.questions.map(question => question.documentId));
    const current = new Map([...getDocuments(await loadLaws()), ...await trainingDocs()].filter(doc => referencedIds.has(doc.id)).map(doc =>
      [doc.id, new Map(searchableEntries(doc).map(entry => [citation(doc, entry), entry]))]));
    const questions = attempt.questions.filter((question, index) => {
      if (attempt.answers[index]?.correct) return false;
      const entry = current.get(question.documentId)?.get(question.reference);
      return entry?.text === question.text && entry.id === question.anchor && validateQuestion(question);
    });
    if (!questions.length) return res.status(422).json({ error: "Нет ошибок по действующим документам." });
    await startAttempt(req, res, attempt.mode, questions,attempt.government_role);
  }));
  app.post("/api/training/attempts/:id/answers", route(async (req, res) => {
    const { index, answer } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(index) || index < 0) return res.status(400).json({ error: "Некорректный вопрос." });
    const params = [req.params.id, req.userId];
    const attempt = (await pool.query("SELECT mode, questions, answers,created_at,government_role,passing_score FROM rpm_training_attempts WHERE id=$1 AND user_id=$2", params)).rows[0];
    const question = attempt?.questions[index];
    if (!question || !validateQuestion(question)) return res.status(404).json({ error: "Вопрос не найден." });
    const correct = gradeQuestion(question, attempt.mode, answer);
    if (correct === null) return res.status(400).json({ error: "Выберите ответ." });
    const stored = { answer, correct, at: new Date().toISOString() };
    const updated = await pool.query(`UPDATE rpm_training_attempts SET answers=answers || jsonb_build_object($3::text,$4::jsonb),
      completed_at=CASE WHEN (SELECT count(*) FROM jsonb_object_keys(answers))+1=jsonb_array_length(questions) THEN now() ELSE completed_at END
      WHERE id=$1 AND user_id=$2 AND NOT jsonb_exists(answers,$3::text) RETURNING answers, completed_at`,
    [...params, String(index), JSON.stringify(stored)]);
    const state = updated.rows[0] || (await pool.query("SELECT answers, completed_at FROM rpm_training_attempts WHERE id=$1 AND user_id=$2", params)).rows[0];
    const wrong = state.completed_at ? attempt.questions.filter((_, position) => !state.answers[position]?.correct)
      .map(({ reference, documentId, anchor }) => ({ reference, documentId, anchor })) : [];
    const review = (item, position) => ({
      correct: state.answers[position].correct, selected: state.answers[position].answer, correctChoice: item.correct,
      text: item.text, reference: item.reference, revision: item.revision, source: item.source,
      documentId: item.documentId, anchor: item.anchor, explanation: item.explanation
    });
    const result = state.completed_at ? {
      percent: Math.round((attempt.questions.length - wrong.length) * 100 / attempt.questions.length), wrong,
      review: attempt.questions.map(review),
      ...(attempt.government_role ? {training:trainingResult({...attempt,...state})} : {})
    } : null;
    res.set("Cache-Control", "no-store").json({
      ...(attempt.mode !== "exam" || result ? review(question, index) : { selected: state.answers[index].answer }),
      result
    });
  }));
}
