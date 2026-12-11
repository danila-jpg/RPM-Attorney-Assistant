import { themes, defaultPreferences } from "../public/theme-catalog.js";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { legalSchema } from "../legal-engine.js";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { migrateWorkspace } from "../workspace-migrations.js";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";
import { officialEvent, deliveredAnnouncement, sendOfficialAnnouncement } from "../release-celebration.js";
import pg from "pg";
import bcrypt from "bcryptjs";

const testTools = process.env.WORKSPACE_TEST_TOOLS
  ? pathToFileURL(resolve(process.env.WORKSPACE_TEST_TOOLS) + sep)
  : new URL("../.workspace-test/node_modules/", import.meta.url);
const pgliteModule = new URL("@electric-sql/pglite/dist/index.js", testTools);
const hasPostgres = await access(pgliteModule).then(() => true, () => false);

test("workspace HTTP, PostgreSQL migration, role gates and mobile UI", { skip: !hasPostgres, timeout: 360_000 }, async t => {
  const { PGlite } = await import(pgliteModule);
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE rpm_users (
      id BIGSERIAL PRIMARY KEY, username TEXT UNIQUE, password_hash TEXT, status TEXT DEFAULT 'active', role TEXT DEFAULT 'customer',
      rp_nickname TEXT, display_name TEXT, avatar_data TEXT, theme TEXT, created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE rpm_devices (
      id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES rpm_users, device_token_hash TEXT UNIQUE,
      device_name TEXT, revoked_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now(), last_seen_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE rpm_sessions (sid TEXT PRIMARY KEY, sess JSON NOT NULL, expire TIMESTAMP NOT NULL);
    CREATE TABLE rpm_support_tickets (
      id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES rpm_users, subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ
    );
    CREATE TABLE rpm_support_messages (
      id BIGSERIAL PRIMARY KEY, ticket_id BIGINT NOT NULL REFERENCES rpm_support_tickets,
      sender_type TEXT NOT NULL, sender_label TEXT, message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ
    );
    CREATE TABLE rpm_cases (
      id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, user_id BIGINT REFERENCES rpm_users, title TEXT, data JSONB, updated_at TIMESTAMPTZ
    );
    CREATE TABLE rpm_case_backups (id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES rpm_users,
      cases JSONB, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE rpm_orders (
      id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES rpm_users, buyer_rp_nickname TEXT NOT NULL,
      plan_code TEXT NOT NULL CHECK (plan_code IN ('7_days', '30_days', '90_days')),
      duration_days INTEGER NOT NULL CHECK (duration_days IN (7, 30, 90)),
      amount BIGINT NOT NULL CHECK (amount > 0), currency TEXT NOT NULL, promo_code TEXT, status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), confirmed_at TIMESTAMPTZ, confirmed_by TEXT
    );
    CREATE TABLE rpm_licenses (
      id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES rpm_users, order_id BIGINT REFERENCES rpm_orders,
      plan_code TEXT NOT NULL CHECK (plan_code IN ('7_days', '30_days', '90_days')),
      status TEXT, starts_at TIMESTAMPTZ, expires_at TIMESTAMPTZ CHECK (expires_at > starts_at)
    );
    CREATE TABLE rpm_partners (id BIGSERIAL PRIMARY KEY, promo_code TEXT, status TEXT, commission_rate NUMERIC,
      display_name TEXT, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE rpm_referrals (user_id BIGINT UNIQUE, partner_id BIGINT, promo_code TEXT);
    CREATE TABLE rpm_commissions (id BIGSERIAL PRIMARY KEY, partner_id BIGINT REFERENCES rpm_partners, order_id BIGINT REFERENCES rpm_orders,
      order_amount BIGINT, commission_rate NUMERIC, commission_amount BIGINT, status TEXT, paid_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE rpm_invites (id BIGSERIAL PRIMARY KEY, code_hash TEXT UNIQUE, order_id BIGINT, expires_at TIMESTAMPTZ, status TEXT, used_at TIMESTAMPTZ);
    CREATE TABLE rpm_license_logs (user_id BIGINT, license_id BIGINT, actor_type TEXT, actor_id TEXT, action TEXT, details JSONB);
  `);
  const password = "fixture-password-original";
  const updatedPassword = "fixture-password-changed";
  await db.query(`INSERT INTO rpm_users (username,password_hash,status,role,rp_nickname)
    VALUES ('workspace-staff',$1,'active','admin','Сотрудник'),
           ('workspace-other',$1,'active','admin','Другой сотрудник'),
           ('workspace-owner',$1,'active','admin','Владелец'),
           ('workspace-customer',$1,'active','customer','Покупатель')`, [await bcrypt.hash(password, 4)]);
  await db.exec(`
    INSERT INTO rpm_orders(user_id,buyer_rp_nickname,plan_code,duration_days,amount,currency,status)
      SELECT id,rp_nickname,'7_days',7,300000,'RP','confirmed' FROM rpm_users WHERE role='customer';
    INSERT INTO rpm_licenses(user_id,order_id,plan_code,status,starts_at,expires_at)
      SELECT user_id,id,plan_code,'active',now()-interval '6 days',now()+interval '1 day' FROM rpm_orders;
  `);
  const legacyOrder = (await db.query("SELECT * FROM rpm_orders")).rows[0];
  const legacyLicense = (await db.query("SELECT * FROM rpm_licenses")).rows[0];
  const query = async (statement, args = []) => {
    const result = typeof statement === "string" ? await db.query(statement, args) : await db.query(statement.text, statement.values || args);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  t.mock.method(pg.Pool.prototype, "query", query);
  t.mock.method(pg.Pool.prototype, "connect", async () => ({ query, release() {} }));
  const migrationPool = {
    connect: async () => ({
      query: (sql, args) => args ? db.query(sql, args) : db.exec(sql),
      release: failed => assert.equal(failed, false)
    })
  };
  const ownerMigration = await readFile(new URL("../migrations/001_owner_partners_profiles.sql", import.meta.url), "utf8");
  await db.exec(ownerMigration);
  await db.exec(ownerMigration);
  await migrateWorkspace(migrationPool);
  await migrateWorkspace(migrationPool);
  assert.equal((await query("SELECT count(*)::int AS count FROM rpm_users")).rows[0].count, 4);
  assert.deepEqual((await query("SELECT * FROM rpm_orders")).rows, [legacyOrder]);
  assert.deepEqual((await query("SELECT * FROM rpm_licenses")).rows, [legacyLicense]);
  const realFetch = globalThis.fetch;
  let modelContext = "";
  const transcript = "CPD, FBI, ФИБ, ЕПК, УК, АК. Alex_Vail назвал статью 12.3.";
  let audioCalls = 0;
  let probeStatus = 200;
  let geminiCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return realFetch(url, options);
    geminiCalls++;
    const payload = JSON.parse(options.body);
    if (String(url).endsWith("/models/gemini-3.5-flash-lite:generateContent")) {
      audioCalls++;
      assert.equal(options.headers["x-goog-api-key"], "fixture-model");
      const [language, { inlineData }] = payload.contents[0].parts;
      assert.match(language.text, /ru-RU|en-US/);
      assert.equal(inlineData.mimeType, "audio/wav");
      assert.equal(Buffer.from(inlineData.data, "base64").toString("ascii", 0, 4), "RIFF");
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: transcript }] } }],
        usageMetadata: { totalTokenCount: 200 } });
    }
    const { messages } = payload;
    if (messages[0].content === 'Reply with a JSON object {"ok":true}.') {
      if (probeStatus !== 200) return Response.json({ error: { message: "Unavailable" } }, { status: probeStatus });
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    }
    assert.ok(!messages[0].content.includes("fixture-case-marker"));
    modelContext = messages[1].content;
    if (messages[0].content.startsWith("Ты готовишь учебный")) {
      return Response.json({ choices: [{ message: { content: "## Введение\nДемонстрационная лекция." } }] });
    }
    if (messages[0].content.startsWith("Проверь одежду RP-персонажа")) {
      const { outfit } = JSON.parse(modelContext);
      const quote = outfit === "fixture-unknown" ? "Вымышленное правило." : "ЗАПРЕЩЕНЫ ПЛАЩИ";
      return Response.json({ choices: [{ message: { content: JSON.stringify({ verdict:"Запрещено",quote }) } }] });
    }
    if (modelContext.includes("mock-provider-unavailable")) {
      return Response.json({ error: { message: "Fixture unavailable" } }, { status: 503 });
    }
    if (messages[0].content.startsWith("Ты адвокат в RP-системе RPM.")) {
      const [source] = JSON.parse(modelContext).sources;
      const content = { summary: "Уточняется основание задержания.", phrase: "Назовите основание задержания.",
        next: "Уточните статус клиента.", confidence: "medium",
        citation: source ? { sourceId: source.sourceId, reference: source.reference, quote: source.text.slice(0, 32) } : null };
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    if (payload.response_format) {
      const { sources } = JSON.parse(modelContext);
      const source = sources[0];
      const content = Object.fromEntries(legalSchema.required.map(key => [key, []]));
      Object.assign(content, { summary: "Сводка", confidence: "low", citations: [
        { sourceId: source.sourceId, reference: source.reference, quote: "" },
        { sourceId: "rpm-99", reference: "Вымышленная норма", quote: "" }
      ] });
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    const legalReasoning = [
      { article: "Устав CPD, глава II, пункт 2.3", whyApplied: "Порядок взаимодействия с гражданами." },
      { article: "Устав CPD, глава II, пункт 2.99" }
    ];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ answer: "Проверка", legalReasoning }) } }] });
  });
  Object.assign(process.env, {
    PORT: "0", DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    GEMINI_API_KEY: "fixture-model", SESSION_SECRET: "workspace-integration-fixture-only-".repeat(3),
    OWNER_USER: "workspace-owner", APP_USER: "workspace-fallback", APP_PASSWORD: "test-only"
  });
  const { server } = await import("../server.js");
  if (!server.listening) await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function send(url, { method = "GET", body, headers = [], cookie = "" } = {}) {
    const response = await fetch(origin + url, {
      method,
      redirect: "manual",
      headers: { cookie, ...Object.fromEntries(headers), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const responseBody = response.headers.get("Content-Type")?.includes("application/json") ? await response.json() : await response.text();
    const setCookies = response.headers.getSetCookie();
    return { status: response.status, data: responseBody, location: response.headers.get("location"), setCookies, cookie: setCookies.map(value => value.split(";")[0]).join("; ") };
  }
  const login = (username, input, role = "admin") => send(`/api/${role}/login`, { method: "POST", body: { username, password: input } });

  await t.test("public pages, account CSP and same-origin writes", async () => {
    for (const url of ["/", "/privacy", "/agreement", "/terms", "/subscription", "/developer",
      "/contacts", "/support", "/help", "/updates", "/app/", "/admin-login", "/admin-device-recovery", "/favicon.ico",
      "/site/logo.png", "/site/preview.png", "/help-images/analysis.png", "/help-images/reference.png"]) {
      const response = await fetch(origin + url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", url);
      assert.equal(response.headers.get("www-authenticate"), null, url);
    }
    const recoveryPage = await fetch(origin + "/admin-device-recovery");
    assert.match(recoveryPage.headers.get("cache-control"), /no-store/);
    assert.match(await recoveryPage.text(), /autocomplete="current-password"/);
    const root = await fetch(origin);
    const landing = await root.text();
    assert.match(landing, /property="og:image" content="https:\/\/rpm-attorney-assistant\.onrender\.com\/site\/preview\.png"/);
    const preview = await fetch(origin + "/site/preview.png");
    assert.equal(preview.headers.get("content-type"), "image/png");
    const png = Buffer.from(await preview.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
    assert.equal(root.headers.get("x-frame-options"), "DENY");
    assert.match(root.headers.get("content-security-policy"), /form-action 'self'/);
    assert.equal((await send("/api/cases")).status, 401);
    const signIn = await fetch(origin + "/app/");
    assert.match(signIn.headers.get("content-security-policy"), /script-src 'self';/);
    assert.match(await signIn.text(), /method="post" action="\/api\/customer\/login"/);
    assert.equal((await fetch(origin + "/api/customer/login", {
      method: "POST", headers: { Origin: "https://example.test", "Content-Type": "application/json" }, body: "{}"
    })).status, 403);
    assert.equal((await fetch(origin + "/api/admin/login", {
      method: "POST", body: new URLSearchParams({ username: "test" })
    })).status, 415);
  });

  const basic = [["Authorization", "Basic " + Buffer.from("workspace-fallback:test-only").toString("base64")]];
  for (const route of ["/index.html", "/?tab=dashboard", "/charters", "/training", "/owner"]) {
    const guest = await send(route);
    assert.equal(guest.status, 302, route);
    assert.equal(guest.location, route === "/owner" ? "/admin-login?returnTo=%2Fowner" : "/app/", route);
    const withBasic = await send(route, { headers: basic });
    assert.equal(withBasic.status, 302, route);
    assert.equal(withBasic.location, "/admin-login?returnTo=" + encodeURIComponent(route), route);
  }
  for (const route of ["/api/panel/profile", "/api/panel/permissions", "/api/workspace/dashboard"]) {
    assert.equal((await send(route, { headers: basic })).status, 401, route);
  }
  const anonymous = await send("/admin");
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.location, "/admin-login?returnTo=%2Fadmin");
  assert.equal((await send("/api/admin/self")).status, 401);
  assert.equal((await send("/api/documents")).status, 401);
  assert.equal((await send("/api/training/progress")).status, 401);
  assert.equal((await login("workspace-staff", "incorrect")).status, 401);
  const customer = await login("workspace-customer", password, "customer");
  assert.equal(customer.status, 200);
  assert.equal((await send("/admin", { cookie: customer.cookie })).status, 403);
  assert.equal((await send("/training", { cookie: customer.cookie })).status, 200);
  assert.equal((await send("/api/panel/permissions", { cookie: customer.cookie })).data.isCustomer, true);
  assert.equal((await send("/owner", { cookie: customer.cookie })).status, 403);
  const staff = await login("workspace-staff", password);
  assert.equal(staff.status, 200);
  const { cookie } = staff;
  assert.equal((await send("/api/panel/permissions", { cookie, headers: basic })).data.isAdmin, true);
  assert.equal((await send("/owner", { cookie })).status, 403);
  assert.equal((await send("/index%5Fbackup_before_rewrite.html", { cookie })).status, 404);
  assert.equal((await send("/index.html.backup", { cookie })).status, 404);
  const workspace = await fetch(origin + "/index.html", { headers: { Cookie: cookie } });
  const workspaceCsp = workspace.headers.get("content-security-policy");
  const nonce = workspaceCsp.match(/script-src 'self' 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce);
  assert.match(workspaceCsp, /script-src-attr 'none'/);
  assert.ok((await workspace.text()).includes('<script nonce="' + nonce + '"'));
  const nextWorkspace = await fetch(origin + "/index.html", { headers: { Cookie: cookie } });
  assert.notEqual(nextWorkspace.headers.get("content-security-policy"), workspaceCsp);
  await nextWorkspace.body.cancel();
  const clientsUrl = "/api/workspace/clients";
  assert.equal((await send(clientsUrl)).status, 401);
  const clientData = { rp_name: "Клиент <em>CPD</em>", organization: "CPD", notes: "Приватная заметка",
    position: "Адвокат", rp_passport: "RP-12", first_contact_on: "2026-11-27", category: "public_servant",
    status: "active", tags: ["первое обращение", "первое обращение"] };
  const createdClient = await send(clientsUrl, { method: "POST", cookie, body: clientData });
  assert.equal(createdClient.status, 201);
  const clientUrl = `${clientsUrl}/${createdClient.data.client.id}`;
  assert.equal((await send(clientUrl, { cookie: customer.cookie })).status, 404);
  assert.equal((await send(clientUrl, { method: "PUT", cookie: customer.cookie, body: clientData })).status, 404);
  assert.deepEqual((await send(clientsUrl, { cookie: customer.cookie })).data.clients, []);
  const foundClient = (await send(`${clientsUrl}?q=CPD&sort=name`, { cookie })).data.clients[0];
  assert.equal(foundClient.rp_name, clientData.rp_name);
  assert.equal(foundClient.notes, undefined);
  assert.equal(foundClient.rp_passport, undefined);
  const details = (await send(clientUrl, { cookie })).data;
  assert.equal(details.client.notes, clientData.notes);
  assert.equal(details.client.first_contact_on, clientData.first_contact_on);
  assert.deepEqual(details.client.tags, ["первое обращение"]);
  assert.deepEqual(details.history.map(event => event.action), ["created"]);
  assert.equal((await send(clientUrl, { method: "PUT", cookie, body: { ...clientData, first_contact_on: "2026-02-30" } })).status, 400);
  assert.equal((await send(clientUrl, { method: "PUT", cookie, body: { ...clientData, archived: true } })).status, 200);
  assert.deepEqual((await send(clientsUrl, { cookie })).data.clients, []);
  assert.equal((await send(`${clientsUrl}?archived=true`, { cookie })).data.clients[0].id, createdClient.data.client.id);
  assert.deepEqual((await send(clientUrl, { cookie })).data.history.map(event => event.action), ["archived", "created"]);
  const practiceCasesUrl = "/api/workspace/practice/cases";
  const caseBody = { title: "Практика: заседание", details: { stage: "new", category: "civil", priority: "high",
    hearing: "2026-12-01", description: "Обстоятельства", grounds: "", evidence: "", notes: "", nextAction: "", outcome: "" } };
  assert.equal((await send(practiceCasesUrl, { method: "POST", cookie: customer.cookie,
    body: { ...caseBody, clientId: createdClient.data.client.id } })).status, 404);
  const practiceCase = await send(practiceCasesUrl, { method: "POST", cookie, body: caseBody });
  assert.equal(practiceCase.status, 201);
  const stageUrl = `${practiceCasesUrl}/${practiceCase.data.id}/stage`;
  assert.equal((await send(stageUrl, { method: "PATCH", cookie: customer.cookie, body: { stage: "completed" } })).status, 404);
  const movedCase = await send(stageUrl, { method: "PATCH", cookie, body: { stage: "hearing" } });
  assert.equal(movedCase.data.details.stage, "hearing");
  assert.equal(movedCase.data.details.description, caseBody.details.description);
  const financeUrl = "/api/workspace/practice/finance";
  const financeClient = await send(clientsUrl, { method: "POST", cookie, body: { rp_name: "Финансовый клиент" } });
  const createService = await send(financeUrl, { method: "POST", cookie, body: {
    clientId: financeClient.data.client.id, title: "=1+1", kind: "consultation", price: "500000",
    providedOn: "2026-11-27", dueOn: "2099-11-27"
  } });
  assert.equal(createService.status, 201);
  const paymentUrl = `${financeUrl}/${createService.data.id}/payments`;
  const firstPayment = { paymentId: "b384c7d6-f0fe-4519-afc0-65666aad9072", value: "200000" };
  assert.equal((await send(paymentUrl, { method: "POST", cookie: customer.cookie, body: firstPayment })).status, 404);
  assert.equal((await send(paymentUrl, { method: "POST", cookie, body: firstPayment })).status, 201);
  assert.equal((await send(paymentUrl, { method: "POST", cookie, body: firstPayment })).status, 200);
  let service = (await send(financeUrl, { cookie })).data[0];
  assert.equal(service.balance, "300000");
  assert.equal(service.status, "partial");
  assert.equal(service.payments.length, 1);
  const lastPayment = { paymentId: "aec329da-e20f-445b-be5b-9d5102c283ac", value: "300000" };
  assert.equal((await send(paymentUrl, { method: "POST", cookie, body: { ...lastPayment, value: "300001" } })).status, 409);
  assert.equal((await send(paymentUrl, { method: "POST", cookie, body: lastPayment })).status, 201);
  service = (await send(financeUrl, { cookie })).data[0];
  assert.equal(service.paid, "500000");
  assert.equal(service.balance, "0");
  assert.equal(service.status, "paid");
  assert.equal((await send(`${financeUrl}/${createService.data.id}/cancel`, { method: "POST", cookie, body: {} })).status, 409);
  const csvExport = await realFetch(origin + financeUrl + "/export", { headers: { Cookie: cookie } });
  assert.match(await csvExport.text(), /'=1\+1/);
  const practiceOverview = await send("/api/workspace/practice/overview", { cookie });
  assert.equal(practiceOverview.data.metrics.income, "500000");
  assert.equal(practiceOverview.data.metrics.unpaid, "0");
  assert.equal((await send("/api/workspace/practice/overview", { cookie: customer.cookie })).data.metrics.income, "0");
  const tasksUrl = "/api/workspace/practice/tasks";
  const taskBody = { title: "Заседание из CRM", kind: "court", priority: "high", status: "open",
    startsAt: new Date(Date.now() + 86400100).toISOString(), caseId: practiceCase.data.id };
  assert.equal((await send(tasksUrl, { method: "POST", cookie: customer.cookie, body: taskBody })).status, 404);
  const task = await send(tasksUrl, { method: "POST", cookie, body: taskBody });
  assert.equal(task.status, 201);
  const calendarTask = (await send("/api/workspace/events", { cookie })).data.find(item => item.id === task.data.id);
  assert.equal(calendarTask.category, "court");
  const notices = await send("/api/workspace/notifications", { cookie });
  assert.equal(notices.data.filter(item => item.id === "event:" + task.data.id).length, 1);
  assert.equal((await send(tasksUrl + "/" + task.data.id, { method: "PUT", cookie,
    body: { ...taskBody, status: "done" } })).status, 200);
  const updatedNotices = await send("/api/workspace/notifications", { cookie });
  assert.equal(updatedNotices.data.filter(item => item.id === "event:" + task.data.id).length, 0);
  const practiceLive = "/api/workspace/practice/live";
  const liveBody = { sessionId: "950b9fb9-9484-4ef8-a5c7-95be95e60dec", caseId: practiceCase.data.id,
    title: "Live CRM", analysis: "Проверенный анализ", transcript: "Подтверждённый текст" };
  assert.equal((await send(practiceLive, { method: "POST", cookie: customer.cookie, body: liveBody })).status, 404);
  assert.equal((await send(practiceLive, { method: "POST", cookie, body: liveBody })).status, 200);
  assert.equal((await send(practiceLive, { method: "POST", cookie, body: liveBody })).status, 200);
  const practiceMaterials = await send(practiceCasesUrl + "/" + practiceCase.data.id, { cookie });
  assert.deepEqual(Object.keys(practiceMaterials.data.details.liveMaterials), [liveBody.sessionId]);
  assert.equal((await send(practiceCasesUrl + "/" + practiceCase.data.id, { cookie: customer.cookie })).status, 404);
  const docsUrl = "/api/workspace/practice/documents";
  const docBody = { title: "Ходатайство по делу", kind: "petition", caseId: practiceCase.data.id, body: "<b>Черновик</b>",
    discordUrl: "https://discord.com/channels/123/456/789" };
  assert.equal((await send(docsUrl, { method: "POST", cookie: customer.cookie, body: docBody })).status, 404);
  assert.equal((await send(docsUrl, { method: "POST", cookie, body: { ...docBody, discordUrl: "javascript:alert(1)" } })).status, 400);
  assert.equal((await send(docsUrl, { method: "POST", cookie, body: docBody })).status, 201);
  assert.deepEqual((await send(docsUrl, { cookie: customer.cookie })).data, []);
  const newLiveBody = { ...liveBody, sessionId: "b3d90caf-bae8-4c66-89f0-327d490dc462", caseId: "",
    clientId: financeClient.data.client.id, transcript: "" };
  assert.equal((await send(practiceLive, { method: "POST", cookie, body: newLiveBody })).status, 200);
  assert.equal((await send(practiceLive, { method: "POST", cookie, body: newLiveBody })).status, 200);
  const liveDraft = (await send(practiceCasesUrl + "/" + newLiveBody.sessionId, { cookie })).data;
  assert.equal(liveDraft.client_id, newLiveBody.clientId);
  assert.equal(liveDraft.details.liveMaterials[newLiveBody.sessionId].transcript, "");
  const restoreClient = await send(clientsUrl, { method: "POST", cookie: customer.cookie, body: { rp_name: "Архив CRM" } });
  const restoredPractice = await send(practiceCasesUrl, { method: "POST", cookie: customer.cookie,
    body: { ...caseBody, clientId: restoreClient.data.client.id } });
  assert.equal(restoredPractice.status, 201);
  const { rows: [historicalBackup] } = await query(`INSERT INTO rpm_case_backups(user_id,cases)
    SELECT id,$1::jsonb FROM rpm_users WHERE username='workspace-customer' RETURNING id`, [JSON.stringify([
    { id: restoredPractice.data.id, title: "Старое название дела", data: { description: "Исторические материалы" } }
  ])]);
  assert.equal((await send("/api/case-backups/restore", { method: "POST", cookie: customer.cookie,
    body: { filename: historicalBackup.id } })).status, 200);
  const afterRestore = (await send(practiceCasesUrl + "/" + restoredPractice.data.id, { cookie: customer.cookie })).data;
  assert.equal(afterRestore.title, "Старое название дела");
  assert.equal(afterRestore.client_id, restoreClient.data.client.id);
  assert.equal(afterRestore.details.priority, "high");
  const customerAppearance = { theme: "ivory", preferences: { ...defaultPreferences, text: "large" } };
  const patchCustomer = await send("/api/customer/profile", { method: "PATCH", cookie: customer.cookie, body: customerAppearance });
  assert.equal(patchCustomer.status, 200);
  assert.deepEqual(patchCustomer.data.appearance, customerAppearance);
  assert.equal((await send("/api/customer/profile", { cookie: customer.cookie })).data.profile.theme, "ivory");
  const customerRevision = (await send("/api/customer/profile", { cookie: customer.cookie })).data.profile.appearance_revision;
  const staffRevision = (await send("/api/admin/self", { cookie })).data.profile.appearance_revision;
  const changeTheme = revision => send("/api/admin/self/profile", {
    method: "PATCH", cookie, body: customerAppearance, headers: [["If-Match", '"' + revision + '"']]
  });
  assert.notEqual(customerRevision, staffRevision);
  assert.equal((await changeTheme(customerRevision)).status, 409);
  assert.equal((await changeTheme(staffRevision)).status, 200);
  assert.equal((await changeTheme(staffRevision)).status, 409);
  assert.equal((await send("/api/admin/self/profile", { method: "PATCH", cookie: customer.cookie, body: customerAppearance })).status, 403);
  assert.equal((await send("/api/admin/self/profile", { method: "PATCH", cookie, body: { ...customerAppearance, theme: "invalid" } })).status, 400);
  assert.equal((await send("/api/admin/self/profile", { method: "PATCH", cookie, body: customerAppearance, headers: [["Sec-Fetch-Site","cross-site"]] })).status, 403);
  const owner = await login("workspace-owner", password);
  const publicHome = await send("/", { cookie: owner.cookie });
  assert.equal(publicHome.status, 200);
  assert.match(publicHome.data, /id="publicPlanCards"/);
  const ownerWorkspace = await send("/?tab=dashboard", { cookie: owner.cookie });
  assert.equal(ownerWorkspace.status, 200);
  assert.match(ownerWorkspace.data, /id="ownerAssistantLink"/);
  assert.match(ownerWorkspace.data, /id="ownerAssistantLink" href="\/\?tab=dashboard"/);
  assert.equal((await send("/app/", { cookie: owner.cookie })).status, 200);
  assert.match((await send("/?tab=admin", { cookie: owner.cookie })).data, /id="adminWorkspaceLink"/);
  const ownerPanel = await send("/owner", { cookie: owner.cookie });
  assert.equal(ownerPanel.status, 200);
  assert.match(ownerPanel.data, /href="\/\?tab=dashboard"/);
  assert.match(ownerPanel.data, /href="\/\?view=public"/);
  assert.equal((await send("/admin", { cookie: owner.cookie })).location, "/?tab=dashboard");
  assert.equal((await send("/api/panel/profile", { cookie: owner.cookie })).data.profile.is_owner, true);
  for (const route of ["/api/panel/permissions", "/api/panel/profile", "/api/laws", "/api/cases"]) {
    const response = await send(route, { cookie: owner.cookie });
    assert.notEqual(response.status, 401, `Owner workspace request ${route} must retain the verified session`);
  }
  const aiSettings = "/api/owner/ai-settings";
  assert.equal((await send(aiSettings, { cookie })).status, 403);
  assert.equal((await send(aiSettings, { cookie: customer.cookie })).status, 403);
  const aiBefore = await send(aiSettings, { cookie: owner.cookie });
  assert.equal(aiBefore.status, 200);
  assert.equal(aiBefore.data.configured, true);
  assert.equal(JSON.stringify(aiBefore.data).includes("fixture-model"), false);
  const aiModels = { primary: "gemini-3.1-flash-lite", fallback: "gemini-2.5-flash-lite" };
  assert.equal((await send(aiSettings, { method: "PUT", cookie: owner.cookie, body: aiModels,
    headers: [["Sec-Fetch-Site", "cross-site"]] })).status, 403);
  assert.equal((await send(aiSettings, { method: "PUT", cookie: owner.cookie,
    body: { primary: aiModels.fallback, fallback: aiModels.primary } })).status, 400);
  assert.equal((await send(aiSettings, { method: "PUT", cookie: owner.cookie, body: aiModels })).status, 200);
  assert.equal((await send(aiSettings, { cookie: owner.cookie })).data.fallback, aiModels.fallback);
  const aiCheck = await send(aiSettings + "/check", { method: "POST", cookie: owner.cookie, body: {} });
  assert.equal(aiCheck.status, 200);
  assert.deepEqual(aiCheck.data.lastCheck.models.map(({ model, status }) => [model, status]),
    [[aiModels.primary, 200], [aiModels.fallback, 200]]);
  assert.equal((await send(aiSettings, { method: "PUT", cookie: owner.cookie,
    body: { primary: aiBefore.data.primary, fallback: "" } })).status, 200);
  await t.test("reference searches exact local norms during a Gemini outage", async () => {
    probeStatus = 503;
    const availability = await send("/api/ai/availability", { cookie: owner.cookie });
    assert.equal(availability.status, 200);
    assert.deepEqual(availability.data, { state: "offline", lastSuccessAt: null });
    const calls = geminiCalls;
    const laws = JSON.parse(await readFile(new URL("../laws.json", import.meta.url), "utf8"));
    const source = laws.documents.find(doc => doc.id === "access_rules").sections
      .find(section => section.title.startsWith("Глава III")).articles.find(article => article.number === "2");
    for (const question of ["Могу ли я как адвокат находиться на парковке ЦПД?",
      "Может ли защитник пользоваться стоянкой полицейского участка?"]) {
      const { status, data } = await send("/api/laws/search?view=reference&q=" + encodeURIComponent(question), { cookie: owner.cookie });
      assert.equal(status, 200);
      const [norm] = data.results;
      assert.equal(norm.documentId, "access_rules");
      assert.match(norm.reference, /Глава III.*статья 2/u);
      assert.equal(norm.text, source.text);
      assert.match(norm.edition.checksum, /^[a-f0-9]{64}$/);
      assert.equal(norm.href, "/charters?doc=access_rules");
    }
    assert.equal(geminiCalls, calls);
    probeStatus = 200;
  });
  const guest = await send("/api/guest-support",{method:"POST",body:{
    nickname:"Fixture Guest",category:"technical",subject:"Гостевое обращение",message:"Проверка гостевой переписки"
  }});
  assert.equal(guest.status,201);
  const capability = guest.data.url.split("#")[1];
  const guestHeaders = [["Authorization","Bearer "+capability]];
  const thread = "/api/guest-support/thread";
  assert.equal((await send(thread,{})).status,404);
  const adminThread = "/api/admin/support/tickets/"+guest.data.id+"/messages";
  assert.equal((await send(adminThread,{cookie:customer.cookie})).status,403);
  assert.equal((await send(adminThread,{method:"POST",cookie:owner.cookie,body:{message:"Ответ владельца",sender_label:"Подмена"}})).status,200);
  const reply = (await send(thread,{headers:guestHeaders})).data.messages.at(-1);
  assert.equal(reply.message,"Ответ владельца");
  assert.notEqual(reply.sender_label,"Подмена");
  assert.equal((await send(thread,{method:"POST",headers:guestHeaders,body:{message:"Ответ гостя"}})).status,204);
  const supportPath = "/api/customer/support/tickets";
  const customerTicket = await send(supportPath,{method:"POST",cookie:customer.cookie,body:{subject:"Тест архива",message:"Сохраняем переписку"}});
  assert.equal(customerTicket.status,201);
  const ticketId = customerTicket.data.ticket.id;
  const adminTicket = "/api/admin/support/tickets/"+ticketId;
  assert.equal((await send(adminTicket+"/messages",{method:"POST",cookie:owner.cookie,body:{message:"Ответ для колокольчика"}})).status,200);
  assert.ok((await send("/api/workspace/notifications",{cookie:customer.cookie})).data.some(item=>item.href?.includes("ticket="+ticketId)));
  assert.equal((await send(adminTicket+"/status",{method:"POST",cookie:owner.cookie,body:{status:"closed"}})).status,200);
  assert.equal((await send(supportPath+"/"+ticketId,{method:"DELETE",cookie:customer.cookie})).status,200);
  assert.ok((await send("/api/admin/support/tickets?archive=1",{cookie:owner.cookie})).data.tickets.some(item=>item.id===ticketId));
  assert.ok((await send(adminTicket+"/messages",{cookie:owner.cookie})).data.messages.some(item=>item.message==="Сохраняем переписку"));
  assert.equal((await send(adminTicket+"/restore",{method:"POST",cookie:owner.cookie})).status,204);
  const normative = "/api/owner/legislative";
  assert.equal((await send(normative,{cookie:customer.cookie})).status,403);
  const normativeRows = (await send(normative,{cookie:owner.cookie})).data;
  assert.ok(normativeRows.some(item=>item.id==="judicial" && item.status==="library"));
  assert.ok(normativeRows.some(item=>item.id==="judicial" && item.status==="pending"));
  assert.ok(normativeRows.some(item=>item.id==="charter-municipality"));
  assert.match((await send(normative+"/library/judicial",{cookie:owner.cookie})).data.original,/Глава XIV/u);
  const richPath = "/api/workspace/rich-announcements";
  const richId = "d7023d55-70ea-4cb0-b299-4e424598e892";
  const richData = {title:"Форматированный тест",source:"<p><strong>Важное</strong><script>bad()</script></p>",format:"html",
    draft:true,audience:"specific",usernames:["workspace-customer"]};
  const writeRich = body => send(richPath+"/"+richId,{method:"PUT",cookie:owner.cookie,body});
  const readRich = async session => (await send("/api/workspace/notifications",{cookie:session})).data.find(item=>item.id==="system:"+richId);
  assert.equal((await send(richPath,{cookie:customer.cookie})).status,403);
  assert.equal((await writeRich(richData)).status,200);
  assert.equal(await readRich(customer.cookie),undefined);
  assert.equal((await writeRich({...richData,draft:false})).status,400);
  assert.equal((await writeRich({...richData,draft:false,confirmed:true})).status,200);
  assert.equal((await readRich(customer.cookie)).richHtml,"<p><strong>Важное</strong></p>");
  assert.equal(await readRich(owner.cookie),undefined);
  assert.equal((await send("/api/workspace/notifications/read",{method:"POST",cookie:customer.cookie,body:{id:"system:"+richId}})).status,200);
  assert.equal((await writeRich({...richData,title:"Изменённый тест",draft:false})).status,200);
  assert.equal((await readRich(customer.cookie)).read,true);
  assert.equal((await readRich(customer.cookie)).title,"Изменённый тест");
  assert.equal((await send(richPath+"/"+richId+"/history",{cookie:owner.cookie})).data.length,2);
  await send("/api/workspace/announcements/"+richId,{method:"PATCH",cookie:owner.cookie,body:{archived:true}});
  const rpEndpoint = "/api/workspace/roleplay";
  const rpData = {title:"Fixture RP",description:"",category:"",roles:[],icon:"",source:"",order:0,
    male:[{type:"mee",text:"положил бланк"}],female:[{type:"mee",text:"положила бланк"}],universal:[]};
  const privateRp = await send(rpEndpoint,{method:"POST",cookie,body:{data:rpData}});
  const rpPreference = rpEndpoint+"/preference";
  assert.equal((await send(rpPreference,{cookie})).data.variant,"male");
  assert.equal((await send(rpPreference,{method:"PUT",cookie,body:{variant:"female"}})).status,200);
  assert.equal((await send(rpPreference,{cookie})).data.variant,"female");
  assert.equal((await send(rpPreference,{cookie:owner.cookie})).data.variant,"male");
  assert.equal((await send(rpPreference,{method:"PUT",cookie,body:{variant:"unknown"}})).status,400);
  await send(rpPreference,{method:"PUT",cookie,body:{variant:"male"}});
  assert.equal(privateRp.status,201);
  assert.ok((await send(rpEndpoint,{cookie})).data.some(item => item.id === privateRp.data.id));
  assert.ok(!(await send(rpEndpoint,{cookie:owner.cookie})).data.some(item => item.id === privateRp.data.id));
  assert.equal((await send(rpEndpoint+"/"+privateRp.data.id+"/history",{cookie:owner.cookie})).status,404);
  assert.equal((await send(rpEndpoint,{method:"POST",cookie,body:{data:rpData,shared:true}})).status,403);
  const sharedRp = await send(rpEndpoint,{method:"POST",cookie:owner.cookie,body:{data:rpData,shared:true}});
  assert.equal(sharedRp.status,201);
  assert.ok((await send(rpEndpoint,{cookie})).data.some(item => item.id === sharedRp.data.id));
  assert.equal((await send(rpEndpoint+"/"+sharedRp.data.id,{method:"PUT",cookie:owner.cookie,
    body:{data:rpData,shared:true,archived:true,revision:1}})).status,200);
  assert.ok(!(await send(rpEndpoint,{cookie})).data.some(item => item.id === sharedRp.data.id));
  const usageUrl = "/api/workspace/practice/usage";
  assert.equal((await send(usageUrl, { cookie: customer.cookie })).status, 403);
  const practiceUsage = await send(usageUrl, { cookie: owner.cookie });
  assert.equal(practiceUsage.status, 200);
  assert.deepEqual(Object.keys(practiceUsage.data).sort(), ["cases","clients","documents","practices","services","tasks"]);
  assert.equal(owner.status, 200);
  assert.equal((await send("/owner", { cookie: owner.cookie })).status, 200);
  assert.equal((await send("/api/panel/permissions", { cookie: owner.cookie })).data.isOwner, true);
  assert.equal((await send("/owner", { cookie: owner.cookie })).status, 200);
  assert.equal((await send("/api/admin/self/profile", { method: "PATCH", cookie: owner.cookie, body: customerAppearance })).status, 200);
  assert.equal((await send("/api/panel/profile", { cookie: owner.cookie })).data.profile.theme, "ivory");

  await query(`INSERT INTO rpm_users (username,password_hash,status,role,rp_nickname)
    SELECT 'workspace-recovery',password_hash,'active','admin','Recovery test'
    FROM rpm_users WHERE username='workspace-staff'`);
  const recoveryUserId = (await query("SELECT id FROM rpm_users WHERE username='workspace-recovery'")).rows[0].id;
  const recoveryLogin = await login("workspace-recovery", password);
  assert.equal(recoveryLogin.status, 200);
  const extraDevice = await query(`INSERT INTO rpm_devices(user_id,device_token_hash,device_name)
    VALUES ($1,$2,'Recovery test second device') RETURNING id`, [recoveryUserId, "f".repeat(64)]);
  await query("INSERT INTO rpm_sessions(sid,sess,expire) VALUES ($1,$2::json,now()+interval '1 day')",
    ["workspace-recovery-other-session", JSON.stringify({ userId: recoveryUserId, deviceId: String(extraDevice.rows[0].id) })]);
  const recoveryState = async () => ({
    devices: (await query("SELECT count(*)::int AS count FROM rpm_devices WHERE user_id=$1 AND revoked_at IS NULL", [recoveryUserId])).rows[0].count,
    sessions: (await query("SELECT count(*)::int AS count FROM rpm_sessions WHERE sess->>'userId'=$1", [String(recoveryUserId)])).rows[0].count
  });
  assert.deepEqual(await recoveryState(), { devices: 2, sessions: 2 });
  const recover = (body, headers = []) => send("/api/admin/device-recovery", {
    method: "POST", body, headers: [["Origin", origin], ...headers]
  });
  const proof = { username: "workspace-recovery", password, confirmation: "revoke-selected-device", deviceId: String(extraDevice.rows[0].id) };
  assert.equal((await recover({ ...proof, password: "wrong-password" })).status, 401);
  assert.equal((await recoveryState()).devices, 2);
  assert.equal((await recover({ ...proof, confirmation: "" })).status, 400);
  assert.equal((await recover(proof, [["Sec-Fetch-Site", "cross-site"]])).status, 403);
  const recoveryDevices = await recover({ username: proof.username, password, action: "list" });
  assert.equal(recoveryDevices.status, 200);
  assert.equal(recoveryDevices.data.devices.length, 2);
  assert.deepEqual(Object.keys(recoveryDevices.data.devices[0]).sort(), ["created_at", "device_name", "id", "last_seen_at"]);
  assert.deepEqual(await recoveryState(), { devices: 2, sessions: 2 });
  assert.equal((await login(proof.username, password)).status, 403, "unknown browser is blocked at the two-device limit");
  const recovered = await recover(proof);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data));
  assert.deepEqual(recovered.data, { success: true, revokedDevices: 1, endedSessions: 1 });
  assert.deepEqual(await recoveryState(), { devices: 1, sessions: 1 });
  assert.equal((await send("/api/admin/self", { cookie: recoveryLogin.cookie })).status, 200);
  const legacyAdminCookie = recoveryLogin.cookie.replace(`rpm.admin-device.${recoveryUserId}=`, "rpm.device=");
  assert.equal((await send("/api/admin/self", { cookie: legacyAdminCookie })).status, 200);
  assert.equal((await send("/api/admin/self", { cookie })).status, 200, "recovery leaves other admin accounts untouched");
  const recoveryAgain = await login("workspace-recovery", password);
  assert.equal(recoveryAgain.status, 200);
  assert.deepEqual(await recoveryState(), { devices: 2, sessions: 2 });
  const adminDeviceCookie = recoveryAgain.cookie.split("; ").find(value => value.startsWith(`rpm.admin-device.${recoveryUserId}=`));
  assert.ok(adminDeviceCookie);
  const adminLogout = await send("/api/admin/self/logout", { method: "POST", cookie: recoveryAgain.cookie });
  assert.equal(adminLogout.status, 200);
  assert.ok(!adminLogout.setCookies.some(value => value.startsWith(`rpm.admin-device.${recoveryUserId}=`)));
  const customerDeviceCookie = customer.cookie.split("; ").find(value => value.startsWith("rpm.device="));
  assert.ok(customerDeviceCookie);
  const adminAgain = await send("/api/admin/login", {
    method: "POST", cookie: `${adminDeviceCookie}; ${customerDeviceCookie}`,
    body: { username: proof.username, password }
  });
  assert.equal(adminAgain.status, 200);
  assert.equal((await send("/api/admin/self", { cookie: adminAgain.cookie })).status, 200);
  assert.deepEqual(await recoveryState(), { devices: 2, sessions: 2 });

  await t.test("owner can sign in twice and navigate between the assistant, Owner Panel and profile", {
    skip: !process.env.WORKSPACE_TEST_BROWSER
  }, async () => {
    const { chromium } = await import(new URL("playwright-core/index.mjs", testTools));
    const browser = await chromium.launch({ executablePath: process.env.WORKSPACE_TEST_BROWSER, headless: true });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const unauthorizedRequests = [];
      page.on("response", response => {
        if (response.status() === 401 && response.url().startsWith(origin + "/api/")) {
          unauthorizedRequests.push(new URL(response.url()).pathname);
        }
      });
      const deviceCount = async () => (await query(
        `SELECT count(*)::int AS count FROM rpm_devices
         WHERE user_id=(SELECT id FROM rpm_users WHERE username='workspace-owner') AND revoked_at IS NULL`
      )).rows[0].count;
      const before = await deviceCount();
      for (let attempt = 0; attempt < 2; attempt++) {
        const loginTarget = attempt === 0
          ? "/admin-login?returnTo=" + encodeURIComponent("/?tab=admin#profile")
          : "/admin-login";
        await page.goto(origin + loginTarget);
        await page.locator('[name="username"]').fill("workspace-owner");
        await page.locator('[name="password"]').fill(password);
        await page.getByRole("button", { name: "Войти", exact: true }).click();
        await page.waitForURL(attempt === 0 ? origin + "/?tab=admin#profile" : origin + "/owner");
        assert.equal((await context.request.get(origin + "/api/owner/community-news")).status(), 200);
        assert.equal(await deviceCount(), before + 1);
        await page.goto(origin + "/owner");
        await page.locator('a[href="/?tab=dashboard"]').first().click();
        await page.waitForURL(origin + "/?tab=dashboard");
        await page.locator("#panelProfile summary").click();
        await page.locator("#ownerPanelLink").click();
        await page.waitForURL(origin + "/owner");
        const profile = page.waitForResponse(response => response.url() === origin + "/api/admin/self");
        await page.locator('a[href="/?tab=admin#profile"]').first().click();
        await page.waitForURL(origin + "/?tab=admin#profile");
        assert.equal((await profile).status(), 200);
        await page.locator('#appearanceSettings[data-ready]').waitFor();
        await page.locator("#panelProfile summary").click();
        assert.equal(await page.locator("#workspaceSettings").getAttribute("href"), "/?tab=admin#profile");
        assert.deepEqual(unauthorizedRequests, [], "Owner navigation and shell APIs must not return 401");
        assert.equal((await context.request.post(origin + "/api/admin/self/logout", { headers: { Origin: origin } })).status(), 200);
        if (attempt === 0) {
          const [permissions] = await Promise.all([
            page.waitForResponse(response => response.url() === origin + "/api/panel/permissions" && response.status() === 401),
            page.evaluate(async () => window.rpmRedirectExpiredSession(await fetch("/api/panel/permissions")))
          ]);
          assert.equal(permissions.status(), 401);
          await page.waitForURL(origin + "/admin-login?returnTo=" + encodeURIComponent("/?tab=admin#profile"));
          unauthorizedRequests.length = 0;
        }
      }
    } finally {
      await browser.close();
    }
  });

  assert.equal((await send("/api/customer/profile", { method: "PUT", cookie: customer.cookie, body: {
    username: "workspace-customer", display_name: "Новое имя", rp_nickname: "Покупатель"
  } })).status, 200);
  const customerLogout = await send("/api/customer/logout", { method: "POST", cookie: customer.cookie });
  assert.equal(customerLogout.status, 200);
  assert.ok(!customerLogout.setCookies.some(value => value.startsWith("rpm.device=")), "logout retains the trusted device cookie");
  const customerAgain = await send("/api/customer/login", {
    method: "POST", cookie: customerDeviceCookie, body: { username: "workspace-customer", password }
  });
  assert.equal(customerAgain.status, 200);
  assert.equal((await query("SELECT count(*)::int AS count FROM rpm_devices WHERE user_id=(SELECT id FROM rpm_users WHERE username='workspace-customer') AND revoked_at IS NULL")).rows[0].count, 1);
  const customerProfile = (await send("/api/customer/profile", { cookie: customerAgain.cookie })).data.profile;
  assert.equal(customerProfile.theme, "ivory");
  assert.equal(customerProfile.preferences.text, "large");
  const other = await login("workspace-other", password);
  assert.equal(other.status, 200);
  assert.equal((await send("/owner", { cookie })).status, 403);
  assert.equal((await send("/api/owner/admins", { method: "POST", cookie, body: {} })).status, 403);
  assert.equal((await send("/api/laws", { method: "PUT", cookie, body: {} })).status, 403);
  assert.equal((await send("/admin", { cookie })).location, "/?tab=admin");
  assert.equal((await send("/api/admin/self", { cookie })).data.profile.username, "workspace-staff");
  const profile = await send("/api/admin/self/profile", { method: "PUT", cookie, body: { rp_nickname: "RP", display_name: "<em>Имя</em>" } });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.profile.display_name, "<em>Имя</em>");
  assert.equal((await send("/api/admin/self/profile", { method: "PUT", cookie, body: {
    rp_nickname: "RP", display_name: "Invalid image", avatar_data: "data:image/png;base64,AAAA"
  } })).status, 400);
  const catalog = (await send("/api/documents", { cookie })).data;
  const imported = catalog.filter(doc => ["charter", "oath", "policy"].includes(doc.type));
  assert.equal(imported.length, 9);
  assert.equal(catalog.filter(doc => doc.organization === "Мэрия" && !doc.id.startsWith("municipality-rp-")).length, 7);
  assert.equal(catalog.filter(doc => doc.id.startsWith("municipality-rp-")).length,9);
  assert.ok(catalog.some(doc => doc.id === "municipality-rp-present-identity"));
  const municipalitySearch = await send("/api/workspace/search?q=" + encodeURIComponent("Устав Мэрии"), { cookie });
  assert.ok(municipalitySearch.data.some(item => item.href === "/charters?doc=charter-municipality"));
  const governmentLinks = "/api/workspace/government/links";
  const { data: officialLinks } = await send(governmentLinks, { cookie });
  assert.equal(officialLinks.length, 9);
  assert.ok(officialLinks.some(link => link.key === "lawyer" && link.url.includes("1FAIpQLSe6RMC69V")));
  assert.ok(officialLinks.some(link => link.key === "court-claim-guide" && link.category === "legal"));
  assert.ok(officialLinks.some(link => link.key === "rpm-doc-generator" && link.category === "documents"));
  assert.ok(officialLinks.some(link => link.url === "https://discord.com/channels/1511434759664828518/1511632380509683732"));
  assert.ok(officialLinks.some(link => link.url === "https://discord.com/channels/1511434759664828518/1511726124772884652"));
  const newLink = { method: "POST", body: { label: "Fixture", url: "https://example.com/government" } };
  assert.equal((await send(governmentLinks, { ...newLink, cookie })).status, 403);
  assert.equal((await send(governmentLinks, { ...newLink, cookie: owner.cookie, body: { ...newLink.body, url: "javascript:alert(1)" } })).status, 400);
  const savedLink = await send(governmentLinks, { ...newLink, cookie: owner.cookie });
  assert.equal(savedLink.status, 201);
  assert.equal((await send(governmentLinks,{ ...newLink,cookie:owner.cookie })).status,409);
  const updatedLink = await send(governmentLinks + "/" + savedLink.data.key, {
    method: "PATCH", cookie: owner.cookie, body: { label: "Updated fixture", url: newLink.body.url }
  });
  assert.equal(updatedLink.data.label, "Updated fixture");
  const lectures = "/api/workspace/lectures";
  assert.equal((await send(lectures)).status, 401);
  const lesson = { title: "Fixture lecture", topic: "Мэрия", body: "Личный черновик", aiDraft: false };
  const createdLecture = await send(lectures, { method: "POST", cookie, body: lesson });
  assert.equal(createdLecture.status, 201);
  const lecturePath = lectures + "/" + createdLecture.data.id;
  assert.equal((await send(lecturePath, { cookie: other.cookie })).status, 404);
  assert.ok(!(await send(lectures, { cookie: other.cookie })).data.some(item => item.id === createdLecture.data.id));
  const reviseLecture = { method: "PUT", cookie, body: { ...lesson, revision: 1, aiDraft: true, body: "## Новый раздел" } };
  assert.equal((await send(lecturePath, reviseLecture)).data.revision, 2);
  assert.equal((await send(lecturePath, reviseLecture)).status, 409);
  const lectureDetail = (await send(lecturePath, { cookie })).data;
  assert.equal(lectureDetail.ai_draft, true);
  assert.deepEqual(lectureDetail.versions.map(item => item.revision), [2,1]);
  const generation = await send(lectures + "/generate", { method: "POST", cookie,
    body: { mode: "draft", topic: "Мэрия", duration: 5, sourceIds: ["charter-municipality"] } });
  assert.equal(generation.status, 200);
  assert.equal(generation.data.aiDraft, true);
  assert.match(modelContext, /Устав Мэрии/u);
  const checkDress = outfit => send("/api/workspace/government/dress-check", {
    method:"POST",cookie,body:{outfit,situation:"work"}
  });
  assert.equal((await checkDress("Плащ")).data.verdict, "Запрещено");
  assert.equal((await checkDress("fixture-unknown")).data.verdict, "Недостаточно информации");
  const governmentQuestion = await send("/api/attorney-assist", { method:"POST",cookie,body:{
    mode:"government",format:"structured",caseData:{ description:"Устав Мэрии, глава VI, статья 16" }
  } });
  assert.equal(governmentQuestion.status, 200);
  assert.ok(governmentQuestion.data.citations.some(citation => citation.status === "Подтверждено" && citation.source.documentId === "charter-municipality"));
  const editionPath = "/api/workspace/government/editions";
  const draftEdition = { documentId:"municipality-fixture",name:"Справка для теста редакций",category:"reference",
    source:"Тестовый источник",date:"2026-11-29",body:"Точное содержание первого экземпляра." };
  assert.equal((await send(editionPath,{method:"POST",cookie,body:draftEdition})).status,403);
  const addEdition = body => send(editionPath,{method:"POST",cookie:owner.cookie,body});
  const editionStatus = (id,action) => send(editionPath + "/" + id,{ method:"PATCH",cookie:owner.cookie,body:{action} });
  const firstEdition = await addEdition(draftEdition);
  assert.equal(firstEdition.status,201);
  assert.equal((await addEdition(draftEdition)).status,409);
  const metadataUpdate = await send(editionPath + "/" + firstEdition.data.id,{
    method:"PATCH",cookie:owner.cookie,body:{ ...draftEdition,action:"metadata",source:"Уточнённый источник" }
  });
  assert.equal(metadataUpdate.data.source,"Уточнённый источник");
  assert.equal((await editionStatus(firstEdition.data.id,"publish")).status,200);
  assert.equal((await send("/api/documents/municipality-fixture",{cookie})).data.fullText,draftEdition.body);
  const secondEdition = await addEdition({ ...draftEdition,body:"Точное содержание второго экземпляра." });
  assert.equal(secondEdition.status,201);
  assert.equal((await editionStatus(secondEdition.data.id,"publish")).status,200);
  const mergedEdition = await send("/api/documents/municipality-fixture",{cookie});
  assert.match(mergedEdition.data.fullText,/второго/u);
  assert.equal(mergedEdition.data.history.length,1);
  assert.equal((await editionStatus(secondEdition.data.id,"archive")).status,200);
  assert.equal((await send("/api/documents/municipality-fixture",{cookie})).status,404);
  const bundledAttestation = (await send("/api/documents/municipality-attestation",{cookie})).data;
  const archivedBundled = await editionStatus("municipality-attestation","archive");
  assert.equal(archivedBundled.status,200);
  assert.equal((await send("/api/documents/municipality-attestation",{cookie})).status,404);
  assert.equal((await editionStatus(archivedBundled.data.id,"publish")).status,200);
  const restoredBundled = (await send("/api/documents/municipality-attestation",{cookie})).data;
  assert.equal(restoredBundled.fullText,bundledAttestation.fullText);
  assert.deepEqual(restoredBundled.history,[]);
  const trainingResults = "/api/workspace/government/training-results";
  assert.equal((await send(trainingResults,{cookie})).status,403);
  await send(trainingResults + "/settings/secretary",{method:"PUT",cookie:owner.cookie,body:{score:85}});
  const governmentPractice = await send("/api/training/attempts",{ method:"POST",cookie:owner.cookie,
    body:{ mode:"quiz",size:5,documentIds:["charter-municipality"],governmentRole:"secretary" } });
  assert.equal(governmentPractice.status,200);
  const trainingId = governmentPractice.data.id;
  const governmentQuestions = (await query("SELECT questions FROM rpm_training_attempts WHERE id=$1",[trainingId])).rows[0].questions;
  let governmentScore;
  for (const [index,question] of governmentQuestions.entries()) {
    governmentScore = await send("/api/training/attempts/" + trainingId + "/answers",{
      method:"POST",cookie:owner.cookie,body:{ index,answer:question.correct }
    });
    assert.equal(governmentScore.status,200);
  }
  assert.equal(governmentScore.data.result.training.score,100);
  assert.equal(governmentScore.data.result.training.passingScore,85);
  const internalRows = await send(trainingResults + "?role=secretary",{cookie:owner.cookie});
  assert.equal(internalRows.status,200);
  assert.equal(internalRows.data[0].score,100);
  assert.equal(internalRows.data[0].best,100);
  assert.match((await send(trainingResults + "/export.csv?role=secretary",{cookie:owner.cookie})).data,/Тренировочная аттестация/u);
  for (const doc of imported) {
    const result = await send("/api/documents/" + doc.id, { cookie });
    assert.equal(result.status, 200);
    assert.ok(result.data.fullText.length > 100);
    assert.ok(!result.data.fullText.includes("\uFFFD"));
  }
  assert.equal((await send("/api/documents/missing", { cookie })).status, 404);
  await db.exec("ALTER TABLE rpm_training_attempts RENAME TO rpm_training_attempts_fixture");
  try {
    const unavailable = await send("/api/training/progress", { cookie });
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.data.error, /002_workspace.sql/);
  } finally {
    await db.exec("ALTER TABLE rpm_training_attempts_fixture RENAME TO rpm_training_attempts");
  }
  await db.exec("ALTER TABLE rpm_admin_activity RENAME TO rpm_admin_activity_fixture");
  try {
    const unavailable = await send("/api/admin/self/profile", { method: "PUT", cookie, body: {
      rp_nickname: "RP", display_name: "Должно откатиться", theme: "graphite"
    } });
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.data.error, /002_workspace.sql/);
    assert.equal((await send("/api/admin/self", { cookie })).data.profile.display_name, "<em>Имя</em>");
  } finally {
    await db.exec("ALTER TABLE rpm_admin_activity_fixture RENAME TO rpm_admin_activity");
  }
  await t.test("the ANK announcement appears once and read state belongs to each account", async () => {
    const path = "/api/workspace/notifications";
    const id = "system:7c14d063-15c7-458a-b81c-4a6b3a32b538";
    const notices = async auth => (await send(path, { cookie: auth })).data.filter(item => item.id === id);
    const [notice] = await notices(cookie);
    assert.equal(notice.read, false);
    assert.equal(notice.paragraphs.length, 4);
    assert.deepEqual(notice.actions.map(action => action.href), [
      "/charters?doc=supervision", "/charters?view=history&doc=supervision#documentHistory"
    ]);
    for (let i = 0; i < 2; i++) {
      assert.equal((await send(path + "/read", { cookie, method: "POST", body: { id } })).status, 200);
    }
    assert.deepEqual((await notices(cookie)).map(item => item.read), [true]);
    assert.deepEqual((await notices(customerAgain.cookie)).map(item => item.read), [false]);
    const { rows } = await query("SELECT count(*)::int AS count FROM rpm_workspace_announcements WHERE id=$1", [id.slice(7)]);
    assert.equal(rows[0].count, 1);
  });
  const library = await send("/api/laws", { cookie });
  assert.equal(library.status, 200);
  assert.equal(library.data.articleIndex.epk.length, 51);
  assert.equal(library.data.archivedDocuments.find(doc => doc.id === "epk-archive-1").articles.length, 53);
  const removedEpk = await send("/api/laws", { method: "PUT", cookie: owner.cookie,
    body: { documents: library.data.documents.filter(doc => doc.id !== "epk") } });
  assert.equal(removedEpk.status, 400);
  const epkSearch = await send("/api/laws/search?" + new URLSearchParams({ q: "ЕПК, глава III, статья 3, пункт 3.4" }), { cookie });
  assert.equal(epkSearch.data.totalArticles, 516 + 50);
  assert.equal(library.data.articleIndex["state-organizations"].length, 50);
  assert.equal(epkSearch.data.exact.matches[0]?.documentId, "epk");
  assert.ok(epkSearch.data.results.some(article => article.documentId === "epk" && article.anchor));
  const exact = await send("/api/documents/resolve?q=" + encodeURIComponent("ЕПК, глава III, статья 3, пункт 3.4"), { cookie });
  assert.equal(exact.data.status, "confirmed");
  assert.equal((await send("/api/documents/epk", { cookie })).data.history[0].revision, "2026-10-09");
  const search = await send("/api/laws/search?q=" + encodeURIComponent("CPD сотрудники гражданами"), { cookie });
  assert.ok(search.data.results.some(norm => norm.documentId === "charter-cpd"));
  assert.ok(search.data.results.every(norm => !norm.documentId.includes("archive")));
  const analysis = await send("/api/attorney-assist", { method: "POST", cookie, body: {
    mode: "analyze", caseData: { description: "Сотрудники CPD должны уважительно взаимодействовать с гражданами.", notes: "fixture-case-marker" }
  } });
  assert.equal(analysis.status, 200);
  assert.match(modelContext, /Устав ЦПД/u);
  assert.match(modelContext, /fixture-case-marker/);
  assert.match(analysis.data.legalReasoning[0].normText, /уважительно взаимодействовать/u);
  assert.equal(analysis.data.referenceAudit[1].status, "Недостаточно данных для подтверждения");
  assert.equal(analysis.data.legalReasoning[1].normText, "");
  const revisions = (await send("/api/law-revisions", { cookie })).data.revisions;
  const archivedEpk = revisions.find(item => item.documentId === "epk" && item.status === "archived");
  assert.match(archivedEpk.checksum, /^[a-f0-9]{64}$/);
  const compare = await send("/api/law-revisions?" + new URLSearchParams({ before: archivedEpk.id, after: "epk" }), { cookie });
  assert.equal(compare.status, 200);
  assert.ok(compare.data.changes.some(item => item.status !== "unchanged"));
  const archivedAnalysis = await send("/api/attorney-assist", { method: "POST", cookie, body: {
    revisionId: archivedEpk.id, caseData: { description: "ЕПК, статья 4" }
  } });
  assert.equal(archivedAnalysis.status, 200);
  assert.equal(archivedAnalysis.data.sourceEdition.checksum, archivedEpk.checksum);
  assert.doesNotMatch(JSON.parse(modelContext).sources, /Устав ЦПД/u);
  const structuredBody = { format: "structured", mode: "evidence", caseData: {
    description: "Проверка документов сотрудником CPD, fixture-case-marker"
  } };
  const structured = await send("/api/attorney-assist", { method: "POST", cookie: customerAgain.cookie, body: structuredBody });
  assert.equal(structured.status, 200);
  assert.ok(structured.data.citations[0].source.text);
  assert.deepEqual(structured.data.citations.map(item => item.status), ["Подтверждено", "Не найдено"]);
  assert.equal((await send("/api/attorney-assist", { method: "POST", cookie, body: { ...structuredBody, mode: "toString" } })).status, 400);
  assert.equal((await send("/api/attorney-assist", { method: "POST", cookie, body: { revisionId: "unknown" } })).status, 422);
  assert.equal((await send("/api/attorney-assist", { method: "POST", cookie, body: { caseData: [] } })).status, 400);
  assert.equal((await send("/api/attorney-assist", {
    method: "POST", cookie, body: {}, headers: [["Sec-Fetch-Site", "cross-site"]]
  })).status, 403);
  let limited;
  for (let index = 0; index <= 20; index++) {
    limited = await send("/api/attorney-assist", { method: "POST", cookie: other.cookie, body: { caseData: [] } });
    if (limited.status === 429) break;
    assert.equal(limited.status, 400);
  }
  assert.equal(limited.status, 429);

  const changePassword = current => send("/api/admin/self/password", {
    method: "POST", cookie, body: { current, password: updatedPassword, confirmation: updatedPassword }
  });
  assert.equal((await changePassword("incorrect")).status, 400);
  assert.equal((await changePassword(password)).status, 200);
  assert.equal((await login("workspace-staff", password)).status, 401);
  const anotherSession = await login("workspace-staff", updatedPassword);
  assert.equal(anotherSession.status, 200);
  const sessions = await send("/api/admin/self/sessions", { cookie });
  assert.equal(sessions.data.length, 2);
  const selected = sessions.data.find(row => !row.current);
  assert.equal((await send(`/api/admin/self/sessions/${selected.id}`, { method: "DELETE", cookie })).status, 200);
  assert.equal((await send("/admin", { cookie: anotherSession.cookie })).status, 302);
  assert.equal((await send("/admin", { cookie })).location, "/?tab=admin");
  assert.equal((await send("/?tab=admin", { cookie })).status, 200);
  const devices = await send("/api/admin/self/devices", { cookie });
  assert.equal(devices.data.length, 2);
  assert.equal((await send(`/api/admin/self/devices/${devices.data.find(row => !row.current).id}`, { method: "DELETE", cookie })).status, 200);

  const begin = await send("/api/training/attempts", {
    method: "POST", cookie, body: { mode: "quiz", size: 5, documentIds: ["epk", "charter-cpd", "epk-archive-1"] }
  });
  assert.equal(begin.status, 200);
  assert.equal(begin.data.questions.length, 5);
  assert.ok(begin.data.questions.every(question => typeof question.correct === "undefined" && typeof question.choiceSources === "undefined"));
  assert.equal((await send("/api/training/attempts", {
    method: "POST", cookie, body: { mode: "quiz", size: 5, documentIds: ["epk-archive-1"] }
  })).status, 422);
  const answerUrl = `/api/training/attempts/${begin.data.id}/answers`;
  assert.equal((await send(answerUrl, { method: "POST", cookie: other.cookie, body: { index: 0, answer: 0 } })).status, 404);
  const stored = (await db.query("SELECT questions FROM rpm_training_attempts WHERE id=$1", [begin.data.id])).rows[0].questions;
  for (const [index, question] of stored.entries()) {
    const answer = await send(answerUrl, { method: "POST", cookie, body: { index, answer: question.correct } });
    assert.equal(answer.status, 200);
    assert.equal(answer.data.correct, true);
    if (index === 4) assert.equal(answer.data.result.percent, 100);
  }
  assert.equal((await send("/api/training/progress", { cookie })).data.tests, 1);
  assert.equal((await send(`/api/training/attempts/${begin.data.id}/retry`, { method: "POST", cookie })).status, 422);
  assert.equal((await send(`/api/training/attempts/${begin.data.id}/retry`, { method: "POST", cookie: other.cookie })).status, 404);
  assert.equal((await send("/api/training/progress", { cookie: other.cookie })).data.tests, 0);
  const exam = await send("/api/training/attempts", {
    method: "POST", cookie, body: { mode: "exam", size: 10, documentIds: ["epk", "charter-cpd"] }
  });
  assert.equal(exam.status, 200);
  assert.equal(exam.data.questions.length, 10);
  await db.exec(`INSERT INTO rpm_cases(user_id,title,data,updated_at)
    SELECT id,'Private case for global search','{}'::jsonb,now() FROM rpm_users WHERE username='workspace-staff'`);
  const searchPath = "/api/workspace/search?q=private%20case%20for%20global%20search";
  const own = await send(searchPath, { cookie });
  assert.equal(own.data.length, 1);
  assert.deepEqual((await send(searchPath, { cookie: other.cookie })).data, []);
  const favorite = { category: "case", target: own.data[0].target, saved: true };
  assert.equal((await send("/api/workspace/favorites", { method: "PUT", cookie: other.cookie, body: favorite })).status, 404);
  assert.equal((await send("/api/workspace/favorites", { method: "PUT", cookie, body: favorite })).status, 200);
  const [{ created_at, ...savedCase }] = (await send("/api/workspace/favorites", { cookie })).data;
  assert.deepEqual([savedCase], own.data);
  assert.ok(Number.isFinite(Date.parse(created_at)));
  assert.deepEqual((await send("/api/workspace/favorites", { cookie: other.cookie })).data, []);
  await t.test("Live analysis, metrics, saved cases and favorite phrases are protected", async () => {
    const path = "/api/live/analyze";
    const body = { mode: "live_quick_analysis", detail: "brief", entries: [
      { kind: "Факт", text: "Задержание сотрудником CPD" },
      { kind: "Реплика", text: "Сотрудник сообщил об ориентировке" }
    ] };
    const analyze = (auth, input = body, headers) => send(path, { method: "POST", cookie: auth, body: input, headers });
    assert.equal((await analyze("")).status, 401);
    assert.equal((await analyze(cookie, body, [["Sec-Fetch-Site", "cross-site"]])).status, 403);
    assert.equal((await analyze(cookie, { ...body, entries: [] })).status, 400);
    const samples = [];
    for (const detail of ["instant", "brief", "full"]) {
      const response = await analyze(customerAgain.cookie, { ...body, detail });
      assert.equal(response.status, 200);
      assert.equal(response.data.grounds.length, 1);
      assert.ok(response.data.elapsedMs >= 0);
      assert.deepEqual((JSON.parse(modelContext).entries || JSON.parse(modelContext).materials.entries), body.entries);
      samples.push({ detail, elapsedMs: response.data.elapsedMs });
    }
    console.log("Live mock server timings:", samples);
    const fallback = await analyze(customerAgain.cookie, { ...body, detail: "instant",
      entries: [{ kind: "Факт", text: "mock-provider-unavailable" }] });
    assert.equal(fallback.status, 200);
    assert.equal(fallback.data.fallback, true);
    assert.deepEqual(fallback.data.grounds, []);
    const phrases = "/api/live/phrases";
    assert.equal((await send(phrases, { method: "POST", cookie, body: { slot: 0, text: "Личная фраза" } })).status, 204);
    assert.equal((await send(phrases, { cookie })).data.phrases[0].text, "Личная фраза");
    assert.deepEqual((await send(phrases, { cookie: other.cookie })).data.phrases, []);
    const caseId = "ef9438a9-9871-4f94-8fd6-5a748e2a3221";
    const saved = { id: caseId, title: "Live fixture", data: { liveSession: body.entries } };
    assert.equal((await send("/api/cases", { method: "POST", cookie, body: saved })).status, 200);
    assert.equal((await send("/api/cases", { method: "POST", cookie: other.cookie, body: saved })).status, 409);
    assert.ok((await send("/api/cases", { cookie })).data.some(item => item.id === caseId));
    assert.ok(!(await send("/api/cases", { cookie: other.cookie })).data.some(item => item.id === caseId));
    const practiceClient = await send(clientsUrl, { method: "POST", cookie, body: { rp_name: "Клиент Live" } });
    const practiceClientUrl = `${clientsUrl}/${practiceClient.data.client.id}`;
    const link = { method: "PUT", body: { caseId } };
    assert.equal((await send(practiceClientUrl + "/case", { ...link, cookie: other.cookie })).status, 404);
    assert.equal((await send(practiceClientUrl + "/case", { ...link, cookie })).status, 200);
    assert.equal((await send(practiceClientUrl + "/case", { ...link, cookie })).status, 200);
    const practiceDetails = (await send(practiceClientUrl, { cookie })).data;
    assert.deepEqual(practiceDetails.cases, [{ id: caseId, title: saved.title }]);
    assert.deepEqual(practiceDetails.history.map(event => event.action), ["case_linked", "created"]);
    assert.equal((await send("/api/owner/live-metrics", { cookie })).status, 403);
    const metrics = await send("/api/owner/live-metrics", { cookie: owner.cookie });
    assert.equal(metrics.status, 200);
    assert.equal(metrics.data.metrics.filter(item => item.event === "ai_success").length, 3);
    assert.doesNotMatch(JSON.stringify(metrics.data), /ориентировке|Личная фраза/);
  });
  await t.test("Live transcription checks licenses, origin, WAV framing and request limits", async () => {
    const wav = Buffer.alloc(44 + 3200);
    wav.write("RIFF", 0);
    wav.write("WAVEfmt ", 8);
    wav.write("data", 36);
    for (const [offset, value] of [[4, wav.length - 8], [16, 16], [24, 16000], [28, 32000], [40, 3200]]) wav.writeUInt32LE(value, offset);
    for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.writeUInt16LE(value, offset);
    const upload = (auth, body = wav, headers = {}) => realFetch(origin + "/api/live/transcribe", {
      method: "POST", body, headers: { Cookie: auth, "Content-Type": "audio/wav", "X-RPM-Speech-Language": "ru-RU", ...headers }
    });
    assert.equal((await upload("")).status, 401);
    const customerId = (await query("SELECT id FROM rpm_users WHERE username = 'workspace-customer'")).rows[0].id;
    await query("UPDATE rpm_licenses SET status = 'expired' WHERE user_id = $1 AND status = 'active'", [customerId]);
    try {
      assert.equal((await upload(customerAgain.cookie)).status, 401);
    } finally {
      await query("UPDATE rpm_licenses SET status = 'active' WHERE user_id = $1 AND status = 'expired' AND expires_at > now()", [customerId]);
    }
    assert.equal((await upload(cookie, wav, { Origin: "https://example.test" })).status, 403);
    assert.equal((await upload(cookie, wav, { "Content-Type": "audio/webm" })).status, 415);
    assert.equal((await upload(cookie, wav, { "X-RPM-Speech-Language": "de-DE" })).status, 400);
    assert.equal((await upload(other.cookie, Buffer.alloc(960045))).status, 413);
    assert.equal((await upload(other.cookie, Buffer.alloc(100))).status, 400);
    assert.equal(audioCalls, 0);
    const response = await upload(customerAgain.cookie, wav, { Origin: origin, "X-RPM-Speech-Language": "en-US" });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.transcript, transcript);
    assert.ok(result.elapsedMs >= 0);
    for (let i = 0; i < 4; i++) assert.equal((await upload(other.cookie)).status, 200);
    assert.equal((await upload(other.cookie)).status, 429);
    assert.equal(audioCalls, 5);
  });
  const inbox = (await send("/api/workspace/notifications", { cookie: customerAgain.cookie })).data.filter(item => item.id.startsWith("subscription:"));
  assert.equal(inbox.length, 1);
  const read = "/api/workspace/notifications/read";
  assert.equal((await send(read, { method: "POST", cookie, body: { id: inbox[0].id } })).status, 404);
  assert.equal((await send(read, { method: "POST", cookie: customerAgain.cookie, body: { id: inbox[0].id } })).status, 200);
  assert.equal((await send("/api/workspace/notifications", { cookie: customerAgain.cookie })).data[0].read, true);
  await t.test("CRM announcement is idempotent and limited to active buyers", async () => {
    const publish = "/api/workspace/announcements/legal-crm";
    const post = { method: "POST", body: {} };
    assert.equal((await send(publish, { ...post, cookie: customerAgain.cookie })).status, 403);
    assert.equal((await send(publish, { ...post, cookie: owner.cookie })).status, 201);
    assert.equal((await send(publish, { ...post, cookie: owner.cookie })).status, 200);
    const crmNotices = async session => (await send("/api/workspace/notifications", { cookie: session })).data
      .filter(item => item.title === "RPM Attorney Assistant v0.9.0 · RPM Legal CRM 2.0");
    const buyerNotices = await crmNotices(customerAgain.cookie);
    assert.equal(buyerNotices.length, 1);
    assert.equal(buyerNotices[0].actions[0].href, "/?tab=clients&practice=overview");
    assert.deepEqual(await crmNotices(other.cookie), []);
    const announcements = "/api/workspace/announcements";
    assert.equal((await send(announcements, { cookie: customerAgain.cookie })).status, 403);
    const { data: history } = await send(announcements, { cookie: owner.cookie });
    const release = history.find(item => item.title === buyerNotices[0].title);
    assert.equal(release.audience, "Покупатели с действующей лицензией");
    const archive = { method: "PATCH", body: { archived: true } };
    const releasePath = announcements + "/" + release.id;
    assert.equal((await send(releasePath, { ...archive, cookie: customerAgain.cookie })).status, 403);
    assert.equal((await send(releasePath, { ...archive, cookie: owner.cookie })).status, 200);
    assert.deepEqual(await crmNotices(customerAgain.cookie), []);
    assert.equal((await send(releasePath, { ...archive, cookie: owner.cookie, body: { archived: false } })).status, 200);
    assert.equal((await crmNotices(customerAgain.cookie)).length, 1);
    const government = "/api/workspace/announcements/government-091";
    assert.equal((await send(government, { ...post, cookie: customerAgain.cookie })).status, 403);
    assert.equal((await send(government, { ...post, cookie: owner.cookie })).status, 201);
    assert.equal((await send(government, { ...post, cookie: owner.cookie })).status, 200);
    const releaseNotices = async session => (await send("/api/workspace/notifications", { cookie: session })).data
      .filter(item => item.title.includes("v0.9.1"));
    assert.equal((await releaseNotices(customerAgain.cookie)).length, 1);
    assert.deepEqual(await releaseNotices(other.cookie), []);
    const consolidated = "/api/workspace/announcements/government-093";
    assert.equal((await send(consolidated, { ...post, cookie: owner.cookie })).status, 201);
    assert.equal((await send(consolidated, { ...post, cookie: owner.cookie })).status, 200);
    const consolidatedNotices = (await send("/api/workspace/notifications", { cookie: customerAgain.cookie })).data
      .filter(item => item.title.includes("v0.9.3"));
    assert.equal(consolidatedNotices.length, 1);
    assert.ok(consolidatedNotices[0].paragraphs.some(text => text.includes("Lecture Studio")));
  });
  const event = await send("/api/workspace/events", { method: "POST", cookie,
    body: { title: "Fixture court meeting", startsAt: new Date(Date.now() + 3600_000).toISOString() } });
  assert.equal(event.status, 201);
  const eventPath = "/api/workspace/events/" + event.data.id;
  const eventChanges = { title: event.data.title, startsAt: event.data.starts_at, category: "court", caseId: own.data[0].target };
  assert.equal((await send(eventPath, { method: "PATCH", cookie: other.cookie, body: eventChanges })).status, 404);
  assert.equal((await send(eventPath, { method: "PATCH", cookie, body: { ...eventChanges, caseId: "missing" } })).status, 404);
  const changed = await send(eventPath, { method: "PATCH", cookie, body: eventChanges });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.case_id, eventChanges.caseId);
  const eventRange = new URLSearchParams({ from: new Date().toISOString(), to: new Date(Date.now() + 86400_000).toISOString() });
  assert.ok((await send("/api/workspace/events?" + eventRange, { cookie })).data.some(item => item.category === "court"));
  assert.deepEqual((await send("/api/workspace/events", { cookie: other.cookie })).data, []);
  assert.equal((await send("/api/workspace/events/" + event.data.id, { method: "DELETE", cookie: other.cookie })).status, 404);
  assert.ok((await send("/api/workspace/notifications", { cookie })).data.some(item => item.id === "event:" + event.data.id));
  assert.equal((await send("/api/workspace/announcements", { method: "POST", cookie, body: { title: "Fixture notice" } })).status, 403);
  assert.equal((await send("/api/workspace/announcements", { method: "POST", cookie: owner.cookie, body: { title: "Fixture notice" } })).status, 201);
  assert.ok((await send("/api/workspace/notifications", { cookie: other.cookie })).data.some(item => item.title === "Fixture notice"));
  assert.ok((await send("/api/workspace/dashboard", { cookie })).data.events.some(item => item.id === event.data.id));
  const examUrl = `/api/training/attempts/${exam.data.id}/answers`;
  const progressBefore = await send("/api/training/progress", { cookie });
  const firstAnswer = await send(examUrl, { method: "POST", cookie, body: { index: 0, answer: 0 } });
  assert.deepEqual(firstAnswer.data, { selected: 0, result: null });
  assert.deepEqual((await send("/api/training/progress", { cookie })).data, progressBefore.data);
  assert.equal((await send("/api/training/attempts/current", { cookie })).data.index, 1);
  assert.equal((await send("/api/training/attempts/current", { cookie: other.cookie })).data, null);
  assert.equal((await send("/api/admin/self/logout", { method: "POST", cookie: other.cookie })).status, 200);
  assert.equal((await send("/api/admin/self", { cookie: other.cookie })).status, 401);
  const activity = (await send("/api/admin/self", { cookie })).data.history.map(row => row.action);
  for (const action of ["Вход", "Профиль", "Смена пароля", "Завершение сессий"]) assert.ok(activity.includes(action));

  await t.test("subscription catalog, verified pricing, order snapshots and manual renewal", async () => {
    const catalogUrl = "/api/subscription-plans";
    const ownerUrl = "/api/owner/subscription-plans";
    const renewalUrl = "/api/customer/renewal-orders";
    const plans = (await send(catalogUrl)).data.plans;
    assert.deepEqual(plans.map(plan => [plan.duration_days, plan.amount]),
      [[1, 60000], [3, 150000], [7, 300000], [14, 750000], [30, 2000000], [60, 3600000], [90, 5000000], [180, 9000000]]);
    assert.deepEqual(plans.map(plan => plan.name), ["Пробный", "Старт", "Недельный", "Стандарт", "Месячный", "Премиум", "Квартальный", "Полугодовой"]);
    assert.equal((await send(ownerUrl, { cookie })).status, 403);
    assert.equal((await send(ownerUrl, { method: "POST", cookie: customerAgain.cookie, body: plans[0] })).status, 403);
    const commissionRate = 7.5;
    const { rows: [partner] } = await query(`INSERT INTO rpm_partners (promo_code,status,commission_rate)
      VALUES ('WORKSPACEPARTNER','active',$1) RETURNING id`, [commissionRate]);
    await query(`INSERT INTO rpm_referrals (user_id,partner_id,promo_code)
      SELECT id,$1,'WORKSPACEPARTNER' FROM rpm_users WHERE username='workspace-customer'`, [partner.id]);
    const confirm = (orderId, as = owner.cookie) => send(`/api/admin/orders/${orderId}/confirm`, { method: "POST", cookie: as, body: {} });
    let expiry = +legacyLicense.expires_at;
    for (const plan of plans) {
      const renewal = await send(renewalUrl, { method: "POST", cookie: customerAgain.cookie,
        body: { plan_code: plan.code === "1_days" ? "1_day" : plan.code, duration_days: 3650, amount: 1 } });
      assert.equal(renewal.status, 201, JSON.stringify(renewal.data));
      const { order } = renewal.data;
      assert.equal(order.plan_code, plan.code);
      assert.equal(order.duration_days, plan.duration_days);
      assert.equal(Number(order.amount), plan.amount);
      assert.equal(order.status, "pending");
      assert.equal((await confirm(order.id, cookie)).status, 403);
      const result = await confirm(order.id);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.deepEqual(result.data.commission, { rate: commissionRate, amount: Math.round(plan.amount * commissionRate / 100) });
      assert.equal(+new Date(result.data.license.starts_at), expiry);
      expiry += plan.duration_days * 86_400_000;
      assert.equal(+new Date(result.data.license.expires_at), expiry);
      assert.equal((await confirm(order.id)).status, 409);
      assert.equal((await query("SELECT count(*)::int AS count FROM rpm_licenses WHERE order_id=$1", [order.id])).rows[0].count, 1);
      assert.equal((await query("SELECT count(*)::int AS count FROM rpm_commissions WHERE order_id=$1", [order.id])).rows[0].count, 1);
    }
    assert.deepEqual((await query("SELECT * FROM rpm_licenses WHERE id=$1", [legacyLicense.id])).rows, [legacyLicense]);
    assert.deepEqual((await query("SELECT * FROM rpm_orders WHERE id=$1", [legacyOrder.id])).rows, [legacyOrder]);
    const account = await send("/api/customer/me", { cookie: customerAgain.cookie });
    assert.equal(account.data.user.duration_days, 180);
    assert.equal(+new Date(account.data.user.expires_at), expiry);

    const newPlan = { duration_days: 5, amount: 120000, sort_order: 0, active: true };
    const created = await send(ownerUrl, { method: "POST", cookie: owner.cookie, body: newPlan });
    assert.equal(created.status, 201);
    const code = created.data.plan.code;
    assert.equal((await send(catalogUrl)).data.plans[0].code, code);
    const expired = await query("INSERT INTO rpm_users(username,rp_nickname,status,role) VALUES ('expired-fixture','Expired fixture','active','customer') RETURNING id");
    await query(`INSERT INTO rpm_licenses(user_id,plan_code,status,starts_at,expires_at) VALUES
      ($1,'7_days','active',now()-interval '8 days',now()-interval '1 day')`, [expired.rows[0].id]);
    const ownerOrder = fields => send("/api/admin/orders", { method: "POST", cookie: owner.cookie, body: { plan_code: code, ...fields } });
    const pending = await ownerOrder({ buyer_rp_nickname: "Expired fixture", amount: 1, duration_days: 1 });
    const invite = await ownerOrder({ buyer_rp_nickname: "New buyer" });
    assert.equal(invite.status, 201);
    assert.ok((await confirm(invite.data.order.id)).data.invite_code);
    assert.equal(pending.status, 201);
    assert.equal(Number(pending.data.order.amount), newPlan.amount);
    const patch = body => send(ownerUrl + "/" + code, { method: "PATCH", cookie: owner.cookie, body });
    assert.equal((await patch({ ...newPlan, duration_days: 0 })).status, 400);
    assert.equal((await patch({ ...newPlan, duration_days: 4, amount: 160000, sort_order: 90 })).status, 200);
    assert.equal((await send(catalogUrl)).data.plans.at(-1).code, code);
    assert.equal((await patch({ ...newPlan, active: false })).status, 200);
    assert.equal((await ownerOrder({ buyer_rp_nickname: "New buyer" })).status, 400);
    assert.equal((await send(renewalUrl, { method: "POST", cookie: customerAgain.cookie, body: { plan_code: code } })).status, 400);
    const before = Date.now();
    const confirmed = await confirm(pending.data.order.id);
    assert.equal(confirmed.status, 200);
    const start = +new Date(confirmed.data.license.starts_at);
    assert.ok(start >= before - 100 && start <= Date.now());
    assert.equal(+new Date(confirmed.data.license.expires_at) - start, 5 * 86_400_000);
    assert.equal((await send(catalogUrl)).data.plans.length, 8);

    const newOrder = await send("/api/admin/orders", { method: "POST", cookie: owner.cookie,
      body: { buyer_rp_nickname: "Клиент регистрации", plan_code: "1_day", promo_code: "WORKSPACEPARTNER" } });
    assert.equal(newOrder.status, 201, JSON.stringify(newOrder.data));
    const newOrderId = newOrder.data.order.id;
    const invitation = await confirm(newOrderId);
    assert.equal(invitation.status, 200);
    assert.equal((await confirm(newOrderId)).status, 409);
    const register = body => send("/api/customer/register", { method: "POST", body });
    const registration = { username: "workspace-new-customer", rpNickname: "Клиент регистрации",
      password, confirmation: password, inviteCode: invitation.data.invite_code };
    assert.equal((await send("/api/customer/register", { method: "POST", body: registration,
      headers: [["Sec-Fetch-Site", "cross-site"]] })).status, 403);
    assert.equal((await register({ ...registration, confirmation: "different" })).status, 400);
    const registered = await send("/api/customer/register", {
      method: "POST", body: registration, headers: [["X-Forwarded-Proto", "https"]]
    });
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    assert.ok(registered.cookie);
    for (const name of ["rpm.sid", "rpm.device"]) {
      const cookie = registered.setCookies.find(value => value.startsWith(name + "="));
      assert.ok(cookie.split("; ").includes("Path=/"), name + " Path");
      assert.ok(!cookie.split("; ").some(value => /^Domain=/i.test(value)), name + " host-only");
      for (const attribute of ["Secure", "HttpOnly", "SameSite=Lax"]) {
        assert.ok(cookie.split("; ").includes(attribute), name + " " + attribute);
      }
    }
    const anotherSession = await send("/api/customer/login", {
      method: "POST", body: { username: registration.username, password: registration.password }
    });
    assert.equal(anotherSession.status, 200);
    assert.notEqual(anotherSession.cookie, registered.cookie);
    const activeDevicesBeforeDuplicateCookie = (await query("SELECT count(*)::int AS count FROM rpm_devices WHERE user_id=(SELECT id FROM rpm_users WHERE username=$1) AND revoked_at IS NULL", [registration.username])).rows[0].count;
    const registeredDeviceToken = registered.cookie.match(/(?:^|; )rpm\.device=([a-f0-9]{64})/)?.[1];
    assert.ok(registeredDeviceToken);
    const duplicateCookieSession = await send("/api/customer/login", {
      method: "POST", body: { username: registration.username, password: registration.password },
      cookie: `rpm.device=${"a".repeat(64)}; ${registered.cookie}`
    });
    assert.equal(duplicateCookieSession.status, 200, JSON.stringify(duplicateCookieSession.data));
    assert.equal((await query("SELECT count(*)::int AS count FROM rpm_devices WHERE user_id=(SELECT id FROM rpm_users WHERE username=$1) AND revoked_at IS NULL", [registration.username])).rows[0].count, activeDevicesBeforeDuplicateCookie);
    assert.equal((await send("/api/customer/me", { cookie: `rpm.device=${"a".repeat(64)}; ${duplicateCookieSession.cookie}` })).status, 200);
    const changed = await send("/api/customer/password", {
      method: "POST", cookie: duplicateCookieSession.cookie, body: {
        current_password: registration.password, new_password: "fixture-only-new-password"
      }
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.equal((await send("/api/customer/me", { cookie: anotherSession.cookie })).status, 401);
    assert.equal((await send("/api/customer/me", { cookie: duplicateCookieSession.cookie })).status, 200);
    assert.equal((await register({ ...registration, username: "workspace-reuse" })).status, 400);
    assert.equal((await query("SELECT count(*)::int AS count FROM rpm_licenses WHERE order_id=$1", [newOrderId])).rows[0].count, 1);
    assert.equal((await query("SELECT count(*)::int AS count FROM rpm_commissions WHERE order_id=$1", [newOrderId])).rows[0].count, 1);

    const expiredOrder = await send("/api/admin/orders", { method: "POST", cookie: owner.cookie,
      body: { buyer_rp_nickname: "Клиент с истёкшим кодом", plan_code: "3_days" } });
    assert.equal(expiredOrder.status, 201);
    const expiredInvite = await confirm(expiredOrder.data.order.id);
    assert.equal(expiredInvite.status, 200);
    await query("UPDATE rpm_invites SET expires_at=now()-INTERVAL '1 minute' WHERE order_id=$1", [expiredOrder.data.order.id]);
    const expiredRegistration = { ...registration, username: "workspace-expired", inviteCode: expiredInvite.data.invite_code };
    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await register(expiredRegistration)).status, 400);
    assert.equal((await query("SELECT count(*)::int AS count FROM rpm_licenses WHERE order_id=$1", [expiredOrder.data.order.id])).rows[0].count, 0);
    const payoutUrl = "/api/owner/partners/" + partner.id + "/pay";
    const pendingCommission = (await query("SELECT SUM(commission_amount)::int AS total FROM rpm_commissions WHERE partner_id=$1 AND status='pending'", [partner.id])).rows[0].total;
    assert.ok(pendingCommission > 0);
    assert.equal((await send(payoutUrl, {method:"POST",cookie:customerAgain.cookie,body:{note:"fixture"}})).status,403);
    const payout = await send(payoutUrl, {method:"POST",cookie:owner.cookie,body:{note:"fixture"}});
    assert.equal(payout.status,200);
    assert.equal(payout.data.amount,pendingCommission);
    assert.equal((await send(payoutUrl, {method:"POST",cookie:owner.cookie,body:{note:"fixture"}})).status,409);
    assert.equal((await query("SELECT COUNT(*)::int AS count FROM rpm_partner_payouts WHERE partner_id=$1", [partner.id])).rows[0].count,1);
  });

  await t.test("ANK is current across search, model modes, Live and training", async () => {
    const q = "АНК, глава VI, статья 2, пункт 2.1";
    const search = await send("/api/laws/search?" + new URLSearchParams({ q }), { cookie });
    assert.match(search.data.exact.matches[0].reference, /2026-11-27/);
    const docs = await send("/api/documents/supervision", { cookie });
    assert.equal(docs.status, 200);
    assert.equal(docs.data.history[0].revision, "2026-10-09");
    const revisions = await send("/api/law-revisions?" + new URLSearchParams({
      before: "supervision-archive-2026-10-09", after: "supervision"
    }), { cookie });
    assert.equal(revisions.status, 200);
    assert.ok(revisions.data.changes.some(change => change.status === "added"));
    const training = await send("/api/training/attempts", { method: "POST", cookie,
      body: { mode: "cards", size: 5, documentIds: ["supervision"] } });
    assert.equal(training.status, 200);
    assert.equal(training.data.questions.length, 5);
    assert.ok(training.data.questions.every(question => question.reference.includes("2026-11-27")));
    await query("DELETE FROM rpm_training_attempts WHERE id=$1", [training.data.id]);
    for (const mode of ["analyze", "police_check", "reference", "questions", "evaluate_answer", "followup"]) {
      const result = await send("/api/attorney-assist", { method: "POST", cookie,
        body: { mode, caseData: { description: q } } });
      assert.equal(result.status, 200, mode);
      assert.match(modelContext, /редакция 2026-11-27/u, mode);
      assert.match(modelContext, /пункт 1.4/u, mode);
      assert.doesNotMatch(modelContext, /редакция 2026-10-09/u, mode);
    }
    for (const detail of ["instant", "brief", "full"]) {
      const result = await send("/api/live/analyze", { method: "POST", cookie,
        body: { mode: "live_quick_analysis", detail, entries: [{ kind: "Факт", text: q }] } });
      assert.equal(result.status, 200, detail);
      const first = JSON.parse(modelContext).sources[0];
      assert.match(first.reference, /2026-11-27/u);
      assert.ok(first.interpretationNotes.length);
      assert.doesNotMatch(modelContext, /2026-10-09/u);
    }
  });
  await t.test("Live Assistant in a mobile viewport with speech stubs and real HTTP", { skip: !process.env.WORKSPACE_TEST_BROWSER }, async () => {
    const { chromium } = await import(new URL("playwright-core/index.mjs", testTools));
    const browser = await chromium.launch({ executablePath: process.env.WORKSPACE_TEST_BROWSER, headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, permissions: ["clipboard-read", "clipboard-write"] });
      await context.addCookies(cookie.split("; ").map(pair => {
        const separator = pair.indexOf("=");
        return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: origin };
      }));
      await context.addInitScript(() => {
        const mode = new URL(location.href).searchParams.get("speech");
        localStorage.setItem("rpm.live.engine", mode === "server" ? "auto" : "browser");
        window.nativeSpeechAvailable = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
        let permission = mode === "blocked" ? "denied" : "prompt";
        navigator.permissions.query = async () => ({ state: permission });
        navigator.mediaDevices.enumerateDevices = async () => [
          { kind: "audioinput", label: "Synthetic test input", deviceId: "synthetic" }
        ];
        navigator.mediaDevices.getUserMedia = async constraints => {
          window.captureRequests = (window.captureRequests || 0) + 1;
          window.testDevice = constraints.audio?.deviceId?.exact;
          if (!constraints.audio) throw new Error("Expected audio capture");
          if (mode === "denied") throw new DOMException("", "NotAllowedError");
          if (mode === "missing") throw new DOMException("", "NotFoundError");
          if (mode === "busy") throw new DOMException("", "NotReadableError");
          permission = "granted";
          const audio = new AudioContext();
          const tone = audio.createOscillator();
          const output = audio.createMediaStreamDestination();
          tone.connect(output);
          tone.start();
          await audio.resume();
          const [track] = output.stream.getAudioTracks();
          const stop = track.stop.bind(track);
          track.stop = () => { stop(); void audio.close(); };
          window.testTrack = track;
          return output.stream;
        };
        window.webkitSpeechRecognition = undefined;
        window.SpeechRecognition = mode ? class {
          start(track) {
            window.recognitionUsesCapture = track === window.testTrack && track?.readyState === "live";
            window.testSpeechLanguage = this.lang;
            this.onstart();
            queueMicrotask(() => {
              if (mode === "network" || mode === "no-speech" || mode === "service-not-allowed") {
                this.onerror({ error: mode });
                this.onend();
              } else this.onresult({ results: [
                Object.assign([{ transcript: "Задержание сотрудником СиПиДи" }], { isFinal: true }),
                Object.assign([{ transcript: "промежуточный фрагмент" }], { isFinal: false })
              ] });
            });
          }
          stop() { this.onend(); }
          abort() { this.onend(); }
        } : undefined;
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(message.text());
      });
      await page.goto(origin + "/index.html");
      console.log("Live browser:", browser.version(), await page.evaluate(() => ({ ua: navigator.userAgent, speech: window.nativeSpeechAvailable })));
      await page.locator("#openSidebar").click();
      await page.locator("#sidebarLive").click();
      assert.equal(await page.locator("#openSidebar").getAttribute("aria-expanded"), "false");
      assert.equal(await page.locator("#sidebarLive svg").count(), 1);
      assert.match(await page.locator("#liveSpeech").textContent(), /недоступна/);
      assert.equal(await page.locator("#liveMic").isDisabled(), true);
      assert.equal(await page.locator("#liveDialog").evaluate(node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await page.locator(".live-grid").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length), 1);
      await page.locator("#liveText").fill("Задержание сотрудником CPD");
      await page.keyboard.press("Control+Enter");
      await page.locator("#liveAnswer dt").first().waitFor();
      assert.equal(await page.locator("#liveMic svg").count(), 1);
      for (const theme of themes) {
        await page.evaluate(async id => (await import("/appearance.js")).applyAppearance({ theme: id }), theme.id);
        assert.equal(await page.locator("#liveAnalyze").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(109, 59, 188)");
        assert.equal(await page.locator("#liveDialog").evaluate(node => node.scrollWidth <= node.clientWidth), true);
        for (const [foreground, background] of [["#liveTitle", ".live-header"], ["#liveAnalyze", "#liveAnalyze"], ["#liveSpeech", ".live-capture"]]) {
          const ratio = await page.evaluate(([foreground, background]) => {
            const luminance = color => {
              const rgb = color.match(/\d+/g).slice(0, 3).map(value => Number(value) / 255);
              const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
              return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
            };
            const ink = luminance(getComputedStyle(document.querySelector(foreground)).color);
            const fill = luminance(background === ".live-capture" ? "rgb(61, 35, 93)"
              : getComputedStyle(document.querySelector(background)).backgroundColor);
            return (Math.max(ink, fill) + .05) / (Math.min(ink, fill) + .05);
          }, [foreground, background]);
          assert.ok(ratio >= 4.5, `${theme.id} ${foreground} contrast ${ratio}`);
        }
      }
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        await page.screenshot({ path: ".workspace-test/live-mobile.png", animations: "disabled" });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: ".workspace-test/live-desktop.png", animations: "disabled" });
        await page.setViewportSize({ width: 375, height: 812 });
      }
      const timing = await page.locator("#liveStatus").textContent();
      console.log("Live mock browser timing:", timing);
      assert.match(timing, /Ответ получен за \d+ мс/);
      await page.locator("#liveCopy").click();
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Назовите основание/);
      await page.locator("#liveSave").click();
      await page.getByText("Ситуация сохранена в истории дел.").waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#liveDialog").evaluate(node => node.open), false);
      assert.equal(await page.locator("#openSidebar").evaluate(node => node === document.activeElement), true);
      for (const [mode, message] of [
        ["denied", /Доступ к микрофону отклонён/], ["blocked", /Микрофон заблокирован/],
        ["missing", /Микрофон не найден/], ["busy", /Микрофон занят/],
        ["network", /Браузерный сервис распознавания не ответил/], ["no-speech", /Речь не обнаружена/],
        ["service-not-allowed", /Сервис распознавания недоступен/]
      ]) {
        await page.goto(origin + "/index.html?speech=" + mode + "#live");
        await page.locator("#liveMic").click();
        await page.getByText(message).waitFor();
        assert.equal(await page.locator("#liveText").isEditable(), true);
        if (mode === "blocked") assert.equal(await page.evaluate(() => window.captureRequests), undefined);
        if (mode === "network") {
          await page.locator("#liveUseServer").click();
          assert.equal(await page.evaluate(() => localStorage.getItem("rpm.live.engine")), "server");
        }
      }
      await page.goto(origin + "/index.html?speech=ok#live");
      await page.locator("#liveDialog[open]").waitFor();
      await page.locator("#liveSettingsOpen").click();
      assert.equal(await page.locator("#liveLanguage").inputValue(), "ru-RU");
      await page.locator("#liveTest").click();
      await page.waitForFunction(() => document.getElementById("liveLevel").value > 0.1);
      await page.locator('#liveDevices option[value="synthetic"]').waitFor({ state: "attached" });
      assert.equal(await page.evaluate(() => window.captureRequests), 1);
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await page.screenshot({ path: ".workspace-test/live-microphone.png" });
      await page.locator("#liveLanguage").selectOption("en-US");
      await page.locator("#liveSettingsClose").click();
      await page.waitForFunction(() => window.testTrack.readyState === "ended");
      await page.locator("#liveMic").click();
      await page.waitForFunction(() => window.testSpeechLanguage);
      assert.equal(await page.evaluate(() => window.testSpeechLanguage), "en-US");
      assert.equal(await page.evaluate(() => window.recognitionUsesCapture), true);
      assert.equal(await page.evaluate(() => window.captureRequests), 2);
      assert.match(await page.locator("#liveText").inputValue(), /СиПиДи/);
      assert.match(await page.locator("#liveText").inputValue(), /промежуточный фрагмент/);
      assert.equal(await page.locator("#liveAnalyze").isDisabled(), true);
      await page.locator("#liveStop").click();
      assert.doesNotMatch(await page.locator("#liveText").inputValue(), /промежуточный фрагмент/);
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await page.locator("#liveText").fill("Задержание сотрудником CPD");
      await page.locator("#liveAdd").click();
      assert.match(await page.locator("#liveHistory").textContent(), /CPD/);
      await page.locator("#liveCompact").check();
      assert.equal(await page.locator("#liveTemplates").isVisible(), false);
      await page.setViewportSize({ width: 1300, height: 850 });
      const handle = page.locator("#liveTitle");
      const before = await handle.boundingBox();
      await handle.press("ArrowLeft");
      assert.ok((await handle.boundingBox()).x < before.x);
      const grip = await handle.boundingBox();
      await page.mouse.move(grip.x + 20, grip.y + 15);
      await page.mouse.down();
      await page.mouse.move(grip.x + 140, grip.y + 45, { steps: 5 });
      await page.mouse.up();
      assert.ok((await handle.boundingBox()).x > grip.x + 80);
      await page.locator("#liveAnalyze").click();
      await page.locator("#liveAnswer dd").first().waitFor();
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await page.screenshot({ path: ".workspace-test/live-compact.png" });
      await page.goto(origin + "/index.html?speech=server#live");
      const requestsBefore = audioCalls;
      await page.locator("#liveSettingsOpen").click();
      await page.locator("#liveTest").click();
      await page.locator('#liveDevices option[value="synthetic"]').waitFor({ state: "attached" });
      await page.locator("#liveDevices").selectOption("synthetic");
      await page.locator("#liveSettingsClose").click();
      await page.locator("#liveMic").click();
      await page.getByText("Идёт запись…").waitFor();
      await page.waitForFunction(() => document.getElementById("liveRecordingTime").textContent === "00:01");
      assert.equal(await page.evaluate(() => window.testDevice), "synthetic");
      await page.locator("#liveDiscard").click();
      await page.waitForFunction(() => window.testTrack.readyState === "ended");
      assert.equal(audioCalls, requestsBefore);
      await page.locator("#liveText").fill("Черновик.");
      await page.locator("#liveMic").click();
      await page.waitForFunction(() => document.getElementById("liveRecordingTime").textContent === "00:01");
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await page.screenshot({ path: ".workspace-test/live-server-recording.png", animations: "disabled" });
      const started = performance.now();
      await page.locator("#liveStop").click();
      await page.getByText("Диктовка готова. Текст можно исправить.").waitFor();
      console.log("Live recording -> transcript (mock provider), ms:", Math.round(performance.now() - started));
      assert.equal(await page.locator("#liveText").inputValue(), "Черновик. " + transcript);
      assert.equal(audioCalls, requestsBefore + 1);
      assert.equal(await page.locator("#liveText").isEditable(), true);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });

  await t.test("mobile viewport, keyboard toggle and safe profile rendering", { skip: !process.env.WORKSPACE_TEST_BROWSER }, async () => {
    const { chromium } = await import(new URL("playwright-core/index.mjs", testTools));
    const browser = await chromium.launch({ executablePath: process.env.WORKSPACE_TEST_BROWSER, headless: true });
    try {
      const buyerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["clipboard-read","clipboard-write"] });
      const buyerCookies = new Map(`${customerDeviceCookie}; ${customerAgain.cookie}`.split("; ").filter(Boolean).map(cookie => {
        const split = cookie.indexOf("=");
        return [cookie.slice(0,split),cookie.slice(split + 1)];
      }));
      await buyerContext.addCookies([...buyerCookies].map(([name,value]) => ({ url: origin,name,value })));
      const buyerPage = await buyerContext.newPage();
      const governmentErrors = [];
      buyerPage.on("pageerror", error => governmentErrors.push(error.message));
      await buyerPage.goto(origin + "/?tab=reference");
      await buyerPage.getByRole("heading", { name: "Справочник адвоката" }).waitFor();
      await buyerPage.locator("#referenceQuestion").fill("Могу ли я как адвокат находиться на парковке ЦПД?");
      await buyerPage.locator("#referenceSubmit").click();
      const firstNorm = buyerPage.locator("#referenceResult .reference-norm").first();
      await firstNorm.getByText(/Глава III.*статья 2/u).waitFor();
      assert.equal(await firstNorm.getByRole("link").getAttribute("href"), "/charters?doc=access_rules");
      const assistantUrl = "**/api/attorney-assist";
      await buyerPage.route(assistantUrl, route => route.fulfill({ status: 503, json: { error: "Gemini недоступен" } }));
      await buyerPage.locator("#referenceMode").selectOption("analysis");
      await buyerPage.locator("#referenceSubmit").click();
      await buyerPage.getByText("Анализ с ИИ недоступен. Ниже приведены результаты поиска по законодательству.").waitFor();
      await firstNorm.getByText(/Адвокаты имеют право находиться/u).waitFor();
      await buyerPage.unroute(assistantUrl);
      await buyerPage.goto(origin + "/app/account.html");
      for (const link of await buyerPage.locator('.account-nav a[href^="#"]').all()) {
        await link.click();
        assert.equal(await buyerPage.locator('.account-nav [aria-current="page"]').count(), 1);
        assert.equal(await buyerPage.locator("main > section:visible:not(#accountHelpOffer)").count(), 1);
      }
      await buyerPage.locator('.account-nav a[href="#overview"]').click();
      await buyerPage.screenshot({path:".workspace-test/v011-account-mobile.png"});
      await buyerPage.setViewportSize({width:1366,height:768});
      await buyerPage.screenshot({path:".workspace-test/v011-account-desktop.png"});
      await buyerPage.setViewportSize({width:390,height:844});
      await buyerPage.getByRole("link", { name: "Адвокатская практика", exact: true }).click();
      await buyerPage.locator("#practiceOverviewMetrics").getByRole("heading", { name: "Доход за период" }).waitFor();
      await buyerPage.locator("#practiceClientsTab").click();
      await buyerPage.locator("#clientList").getByRole("heading", { name: "Архив CRM" }).waitFor();
      assert.equal(await buyerPage.locator("#clientList").getByRole("heading", { name: "Финансовый клиент" }).count(), 0);
      await buyerPage.goto(origin + "/?tab=government");
      await buyerPage.getByRole("heading", { name: "Поиск по материалам Мэрии" }).waitFor();
      await buyerPage.getByLabel("Название, статья или фраза").fill("Устав Мэрии");
      await buyerPage.locator("#governmentContent [role=status]").getByRole("link", { name: "Устав Мэрии", exact: true }).waitFor();
      const governmentNav = buyerPage.locator("#governmentNavigation");
      await governmentNav.getByRole("link",{name:"RP-отыгровки",exact:true}).click();
      const government = buyerPage.locator("#governmentContent");
      const studio = government.locator(".rp-studio").first();
      await studio.getByRole("button",{name:"+ Добавить отыгровку",exact:true}).click();
      await studio.getByLabel("Название",{exact:true}).fill("Проверка личной отыгровки");
      await studio.getByLabel("Мужской",{exact:true}).fill("/mee кладёт бланк на стол");
      await studio.getByLabel("Женский",{exact:true}).fill("/do Бланк лежит на столе.");
      await studio.getByRole("button",{name:"Сохранить отыгровку",exact:true}).click();
      await studio.getByText("Сохранено.",{exact:true}).waitFor();
      await buyerPage.reload();
      await studio.getByText("Проверка личной отыгровки",{exact:true}).click();
      await studio.getByRole("button",{name:"Копировать всю последовательность",exact:true}).click();
      await studio.getByText("Скопировано.",{exact:true}).waitFor();
      assert.equal(await buyerPage.evaluate(() => navigator.clipboard.readText()),"/mee кладёт бланк на стол");
      await studio.getByLabel("Вариант шаблона").selectOption("female");
      assert.equal(await studio.locator(".gov-command-list span").textContent(),"/do Бланк лежит на столе.");
      const roleplayText = government.getByLabel("Редактируемая отыгровка");
      await government.getByLabel("Вариант",{exact:true}).selectOption("male");
      const maleCommands = await roleplayText.inputValue();
      assert.match(maleCommands,/^\/me вынул из ящика/u);
      assert.equal(maleCommands.split("\n").length,3);
      await government.getByLabel("Вариант",{exact:true}).selectOption("female");
      const femaleCommands = await roleplayText.inputValue();
      assert.match(femaleCommands,/^\/me вынула из ящика/u);
      assert.equal(femaleCommands.split("\n").length,3);
      await government.getByRole("button",{name:"Копировать команду 1",exact:true}).click();
      await roleplayText.locator("xpath=ancestor::article[1]").getByText("Скопировано.",{exact:true}).waitFor();
      assert.equal(await buyerPage.evaluate(() => navigator.clipboard.readText()),femaleCommands.split("\n")[0]);
      await government.getByRole("button",{name:"Копировать всю отыгровку"}).click();
      await buyerPage.waitForFunction(expected => navigator.clipboard.readText().then(text => text.replace(/\r\n/g,"\n") === expected),femaleCommands);
      await government.getByRole("button",{name:"Редактировать",exact:true}).click();
      await roleplayText.fill("/me тест редактора");
      await government.getByRole("button",{name:"Восстановить шаблон"}).click();
      assert.equal(await roleplayText.inputValue(),femaleCommands);
      const category = government.getByLabel("Категория",{exact:true});
      const templateGrid = government.locator(".government-grid").first();
      await category.selectOption({label:"Телохранители"});
      assert.equal(await templateGrid.getByRole("button").count(),4);
      for (const [name,expected] of [
        ["Спросить цель визита","/mee продолжает"],["Попросить не нарушать порядок","/mee осмотрел"],
        ["Применить силу","/mee применяет"],["Быстрый захват","/mee берет"]
      ]) {
        await templateGrid.getByRole("button",{name,exact:true}).click();
        await government.getByRole("heading",{name,exact:true}).waitFor();
        await government.getByLabel("Вариант",{exact:true}).selectOption("male");
        assert.ok((await roleplayText.inputValue()).includes(expected),name);
        await government.getByLabel("Вариант",{exact:true}).selectOption("female");
        assert.ok((await roleplayText.inputValue()).includes("/mee "),name);
      }
      await category.selectOption({label:"Секретари"});
      await templateGrid.getByRole("button",{name:"Выдать паспорт",exact:true}).click();
      await government.getByRole("heading",{name:"Выдать паспорт",exact:true}).waitFor();
      assert.match(await roleplayText.inputValue(),/\/n ПРАВИЛА:[\s\S]+\/pass give/u);
      await government.getByRole("button",{name:"В избранное",exact:true}).click();
      await government.getByText("Добавлено в избранное.",{exact:true}).waitFor();
      await category.selectOption("favorites");
      assert.equal(await templateGrid.getByRole("button",{name:"Выдать паспорт",exact:true}).count(),1);
      await category.selectOption("all");
      for (const name of ["Предъявить удостоверение","Выдать паспорт","Изменить паспорт","Повесить билборд","Выдать УДО"]) {
        await templateGrid.getByRole("button",{name,exact:true}).click();
        await government.getByRole("heading",{name,exact:true}).waitFor();
        const selectedVariant = government.getByLabel("Вариант",{exact:true});
        await selectedVariant.selectOption("male");
        const male = await roleplayText.inputValue();
        await selectedVariant.selectOption("female");
        const female = await roleplayText.inputValue();
        assert.ok(male.trim() && female.trim(),name);
        assert.equal(male.split("\n").length,female.split("\n").length,name);
      }
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await buyerPage.screenshot({path:".workspace-test/rp-library-094.png",fullPage:true});
      await category.selectOption({label:"Председатели"});
      assert.equal(await templateGrid.getByRole("button",{name:"Выдать паспорт",exact:true}).count(),1);
      await templateGrid.getByRole("button",{name:"Повесить билборд",exact:true}).click();
      await government.getByRole("heading",{name:"Повесить билборд",exact:true}).waitFor();
      assert.match(await roleplayText.inputValue(),/\/billboard\n\/do/u);
      await category.selectOption({label:"Адвокаты"});
      await templateGrid.getByRole("button",{name:"Выдать УДО",exact:true}).click();
      await government.getByLabel("RP-никнейм",{exact:true}).fill("Fixture_Nick");
      assert.equal(await government.locator("output").textContent(),"/advocate Fixture_Nick");
      await governmentNav.getByRole("link",{name:"Устав Мэрии",exact:true}).click();
      await government.getByLabel("Поиск по Уставу").fill("Приём граждан");
      await government.getByRole("heading",{name:"Статья 16. Приём граждан"}).waitFor();
      assert.equal(await government.locator(".gov-reader details").count(),13);
      assert.equal(await government.locator(".gov-provision h3").count(),30);
      await governmentNav.getByRole("link",{name:"Дресс-код",exact:true}).click();
      await government.getByLabel("Одежда RP-персонажа").fill("Плащ");
      await government.getByLabel("Когда и где").selectOption("work");
      await government.getByRole("button",{name:"Проверить",exact:true}).click();
      await government.getByRole("heading",{name:"Запрещено",exact:true}).waitFor();
      await governmentNav.getByRole("link", { name: "Помощник по УДО" }).click();
      const stars = buyerPage.getByLabel("Количество звёзд");
      for (const [index, price] of ["7 000","14 000","21 000","84 000","105 000"].entries()) {
        await stars.selectOption({ value: String(index) });
        assert.equal(await stars.inputValue(), String(index));
        await buyerPage.locator("#governmentContent .government-stat").filter({ hasText: new RegExp(price.replace(" ", "\\s") + "\\sRP") }).waitFor({ timeout: 5000 });
      }
      const nick = buyerPage.getByLabel("RP-никнейм");
      const check = buyerPage.getByLabel("Чёрный список УДО", { exact: true });
      await nick.fill("Fixture_Nick");
      await check.selectOption("blocked");
      await buyerPage.getByText("Гражданин находится в чёрном списке. Выдавать УДО запрещено.").waitFor();
      assert.ok(await buyerPage.getByRole("button", { name: "Копировать команду", exact: true }).isDisabled());
      await check.selectOption("clear");
      assert.equal(await buyerPage.locator("#governmentContent output").textContent(), "/advocate Fixture_Nick");
      await nick.fill("Another_Nick");
      assert.equal(await check.inputValue(), "unchecked");
      await check.selectOption("clear");
      await buyerPage.locator("#governmentContent").getByRole("button", { name: "Открыть новое дело" }).click();
      const draftCase = buyerPage.locator("#practiceCaseEditor");
      await draftCase.waitFor();
      assert.equal(await draftCase.getByLabel("Название дела").inputValue(),"УДО · Another_Nick");
      await buyerPage.goto(origin + "/?tab=government&section=parole");
      await buyerPage.locator("#governmentContent").getByLabel("Количество звёзд").waitFor();
      await governmentNav.getByRole("link", { name: "Удостоверение", exact: true }).click();
      await buyerPage.getByLabel("Вариант",{exact:true}).selectOption("male");
      assert.match(await buyerPage.getByLabel("Редактируемая отыгровка").inputValue(), /продемонстрировал его/u);
      await buyerPage.getByLabel("RP-имя и фамилия").fill("Fixture Name");
      await buyerPage.getByLabel("Вариант",{exact:true}).selectOption("female");
      assert.match(await buyerPage.getByLabel("Редактируемая отыгровка").inputValue(), /продемонстрировала[\s\S]*Fixture Name/u);
      await governmentNav.getByRole("link", { name: "Заработные платы" }).click();
      await buyerPage.locator("#governmentContent").getByRole("combobox", { name: "Должность", exact: true }).selectOption({ value: "7500" });
      await buyerPage.getByLabel("Надбавка, RP").fill("500");
      assert.match((await buyerPage.locator("#governmentContent output").textContent()).replace(/\s/gu," "), /8 000 RP/u);
      await governmentNav.getByRole("link", { name: "Регистрация семей" }).click();
      assert.equal(await buyerPage.getByRole("link", { name: "Открыть список семей" }).getAttribute("target"), "_blank");
      await governmentNav.getByRole("link", { name: "Аттестации" }).click();
      await buyerPage.getByRole("link", { name: "Пройти официальную аттестацию" }).last().waitFor();
      assert.equal(await buyerPage.getByRole("link", { name: "Пройти официальную аттестацию" }).count(), 3);
      const lawyerAttestation = government.locator(".government-grid > article").filter({
        has:buyerPage.getByRole("heading",{name:"Аттестация адвоката",exact:true})
      });
      assert.equal(await lawyerAttestation.getByRole("link",{name:"Пройти официальную аттестацию"}).getAttribute("target"),"_blank");
      assert.match(await lawyerAttestation.getByRole("link",{name:"Подготовиться к аттестации",exact:true}).getAttribute("href"),/governmentRole=lawyer/u);
      await buyerPage.getByRole("link", { name: "Подготовиться к аттестации", exact: true }).first().click();
      await buyerPage.waitForFunction(() => document.querySelector('#setup [name="governmentRole"]')?.value === "secretary");
      await buyerPage.goto(origin + "/?tab=government&section=attestation");
      await buyerPage.getByRole("link", { name: "Пройти официальную аттестацию" }).first().waitFor();
      assert.ok(await buyerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Government @ 390");
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await buyerPage.screenshot({ path: ".workspace-test/government-attestations.png", fullPage: true });
      await governmentNav.getByRole("link", { name: "Government AI", exact: true }).click();
      await government.getByLabel("Вопрос по государственной службе RPM").fill("Устав Мэрии, глава VI, статья 16");
      await government.getByRole("button",{name:"Спросить Government Assistant"}).click();
      await government.getByRole("link",{name:/Статья 16|статья 16/u}).waitFor();
      await governmentNav.getByRole("link", { name: "AI Lecture Studio" }).click();
      await buyerPage.getByLabel("Название", { exact: true }).fill("Лекция браузерной проверки");
      await buyerPage.getByLabel("Тема", { exact: true }).fill("Государственная служба");
      await government.getByRole("button",{name:"Создать черновик ИИ"}).click();
      await buyerPage.waitForFunction(() => document.querySelector('[aria-label="Текст лекции"]')?.value.includes("Демонстрационная лекция."));
      await buyerPage.getByLabel("Режим подготовки").selectOption("official");
      assert.equal(await buyerPage.getByRole("button", { name: "Создать черновик ИИ" }).isVisible(), false);
      await buyerPage.getByLabel("Правовая ссылка для сверки").fill("Устав Мэрии, глава VI, статья 16");
      await buyerPage.getByRole("button",{name:"Сверить правовую ссылку"}).click();
      await buyerPage.getByText("Норма подтверждена.",{exact:true}).waitFor();
      await buyerPage.getByLabel("Текст лекции").fill("## Введение\nТестовый материал\n## Заключение\nВывод");
      await buyerPage.getByText("Сохранено.", { exact: true }).waitFor();
      await buyerPage.getByRole("button", { name: "Телесуфлёр" }).click();
      const prompter = buyerPage.getByRole("dialog", { name: "Телесуфлёр" });
      await prompter.getByRole("button", { name: "Продолжить" }).click();
      await prompter.getByRole("button", { name: "Пауза" }).waitFor();
      await prompter.getByRole("button", { name: "Закрыть" }).click();
      await prompter.waitFor({ state: "hidden" });
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await buyerPage.screenshot({ path: ".workspace-test/lecture-studio.png", fullPage: true });
      const destinations = await governmentNav.getByRole("link").evaluateAll(anchors => anchors.map(a => a.getAttribute("href")));
      await governmentNav.getByRole("link",{name:"Полезные ссылки",exact:true}).click();
      await government.getByLabel("Поиск по ссылкам").fill("9RKZz6wUUJ");
      await government.getByRole("heading",{name:"Discord государственных фракций SOUTH"}).waitFor();
      await government.getByRole("button",{name:"Копировать ссылку",exact:true}).click();
      await government.getByText("Скопировано.",{exact:true}).waitFor();
      assert.equal(await buyerPage.evaluate(() => navigator.clipboard.readText()),"https://discord.gg/9RKZz6wUUJ");
      await government.getByRole("button",{name:"В избранное",exact:true}).click();
      await government.getByText("Добавлено в избранное.",{exact:true}).waitFor();
      await government.getByLabel("Категория",{exact:true}).selectOption("saved");
      assert.equal(await government.getByRole("link",{name:"Discord государственных фракций SOUTH"}).getAttribute("target"),"_blank");
      for (const [width,height] of [[1920,1080],[1366,768],[768,1024],[390,844]]) {
        await buyerPage.setViewportSize({ width,height });
        for (const href of destinations) {
          await governmentNav.locator(`a[href="${href}"]`).click();
          await government.locator("h2").first().waitFor();
          assert.equal(await governmentNav.locator('[aria-current="page"]').getAttribute("href"),href);
          assert.ok(await buyerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Government ${href} @ ${width}`);
          if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
            const section = new URL(href,origin).searchParams.get("section");
            await buyerPage.screenshot({ path:`.workspace-test/gov-${section}-${width}.png`,fullPage:true,animations:"disabled" });
          }
        }
      }
      assert.deepEqual(governmentErrors,[]);
      await buyerContext.close();
      const ownerContext = await browser.newContext({viewport:{width:1366,height:768}});
      await ownerContext.addCookies(owner.cookie.split("; ").filter(Boolean).map(value => {
        const offset = value.indexOf("=");
        return {url:origin,name:value.slice(0,offset),value:value.slice(offset+1)};
      }));
      const ownerPage = await ownerContext.newPage();
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        await ownerPage.goto(origin + "/owner");
        await ownerPage.getByRole("navigation",{name:"Управление RPM"}).waitFor();
        await ownerPage.screenshot({path:".workspace-test/v011-owner.png"});
        await ownerPage.goto(origin + "/index.html?tab=support");
        await ownerPage.locator("#supportStatusFilter").selectOption("archive");
        await ownerPage.screenshot({path:".workspace-test/v011-archive.png"});
        const accountPage = await ownerContext.newPage();
        await accountPage.goto(origin+"/support/guest");
        await accountPage.getByRole("heading",{name:"Гостевая поддержка"}).waitFor();
        await accountPage.screenshot({path:".workspace-test/v011-guest.png"});
        await accountPage.close();
      }
      assert.equal((await ownerPage.goto(origin + "/owner", {waitUntil:"domcontentloaded"})).status(), 200);
      await ownerPage.getByRole("link", {name:"Настройки ИИ"}).click();
      await ownerPage.getByRole("button", { name: "Проверить подключение" }).waitFor();
      await ownerPage.waitForFunction(() => !document.getElementById("checkGemini").disabled);
      assert.equal(await ownerPage.getByLabel("Основная модель").inputValue(), aiBefore.data.primary);
      await ownerPage.getByRole("button", { name: "Проверить подключение" }).click();
      await ownerPage.getByText("Проверка завершена.").waitFor();
      await ownerPage.goto(origin + "/owner#governmentTrainingResults");
      const ownerResults = ownerPage.locator("#governmentTrainingResults");
      await ownerResults.getByRole("cell",{name:"100/100",exact:true}).waitFor();
      await ownerResults.getByRole("combobox",{name:"Должность"}).selectOption("secretary");
      await ownerResults.getByRole("button",{name:"Найти результаты"}).click();
      await ownerPage.waitForFunction(() => document.getElementById("governmentTrainingCsv").href.includes("role=secretary"));
      const csv = await ownerContext.request.get(await ownerResults.getByRole("link",{name:"Экспорт CSV"}).getAttribute("href").then(path => origin + path));
      assert.match(await csv.text(),/RP-никнейм/u);
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        await ownerResults.screenshot({path:".workspace-test/gov-owner-training-1366.png"});
      }
      await ownerPage.goto(origin + "/owner#workspaceAnnouncements");
      const noticeForm = ownerPage.locator("#richAnnouncementForm");
      await noticeForm.getByLabel("Заголовок").fill("Локальная проверка редактора");
      await ownerPage.locator("#announcement-mode").click();
      await noticeForm.getByRole("textbox",{name:"Markdown"}).fill('**Проверка** <span style="color:#8b5cf6">Фиолетовый</span>');
      await ownerPage.locator("#announcement-mode").click();
      await ownerPage.locator("#announcement-editor strong").waitFor();
      assert.match(await ownerPage.locator("#announcement-editor span").getAttribute("style"), /color:/u);
      await noticeForm.getByRole("button",{name:"Сохранить черновик"}).click();
      await ownerPage.getByText("Черновик сохранён.",{exact:true}).waitFor();
      for (const [width,height] of [[1920,1080],[1366,768],[768,1024],[390,844]]) {
        await ownerPage.setViewportSize({width,height});
        assert.ok(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),"Owner width "+width);
        if (process.env.WORKSPACE_TEST_SCREENSHOTS) await ownerPage.screenshot({path:".workspace-test/owner-notices-"+width+".png"});
      }
      await ownerPage.setViewportSize({width:1366,height:768});
      await ownerPage.goto(origin + "/owner/legislative");
      const normativePanel = ownerPage.locator("#normativeSources");
      await normativePanel.getByLabel("Поиск",{exact:true}).fill("Судебный кодекс");
      await normativePanel.getByRole("heading",{name:/^Судебный кодекс$/iu}).first().waitFor();
      assert.equal(await ownerPage.locator('#mainTabs a[aria-current="page"]').innerText().then(text=>text.trim().endsWith("Нормативная база")),true);
      await normativePanel.getByRole("button",{name:"Добавить документ"}).click();
      await normativePanel.getByRole("dialog").getByLabel("Название",{exact:true}).fill("Тестовый норматив");
      await normativePanel.getByRole("dialog").getByLabel("Категория",{exact:true}).fill("Тестирование");
      await normativePanel.getByRole("dialog").getByLabel("Сервер",{exact:true}).fill("SOUTH");
      await normativePanel.getByRole("dialog").getByLabel("Или вставьте текст").fill("Статья 1. Тестовый норматив.");
      await normativePanel.getByRole("button",{name:"Предпросмотр"}).click();
      await normativePanel.locator("#normative-detail pre").getByText("Статья 1. Тестовый норматив.").waitFor();
      await normativePanel.getByRole("button",{name:"Сохранить на проверку"}).click();
      await normativePanel.getByRole("dialog").waitFor({state:"hidden"});
      await normativePanel.getByLabel("Поиск",{exact:true}).fill("Тестовый норматив");
      await normativePanel.getByRole("heading",{name:"Тестовый норматив"}).waitFor();
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await ownerPage.screenshot({path:".workspace-test/owner-normative.png"});
      await ownerPage.goto(origin + "/index.html");
      const studioEntry = ownerPage.locator('#mainNavigation [data-tab="legislative"]');
      await studioEntry.click();
      const legislativeStudio = ownerPage.locator("#legislative");
      await legislativeStudio.getByRole("button", { name: /^Проверить законопроект/ }).waitFor();
      assert.equal(await studioEntry.getAttribute("aria-current"), "page");
      assert.ok(await ownerPage.locator("#mainNavigation").isVisible());
      await ownerPage.screenshot({path:".workspace-test/studio2-shell-home.png"});
      await legislativeStudio.getByRole("button", { name: /^Проверить законопроект/ }).click();
      await legislativeStudio.locator("#ls-check-file").setInputFiles("legislative-sources/pending/judicial-2026-12-03.txt");
      await ownerPage.waitForFunction(() => document.getElementById("ls-check-text").value.includes("Глава XIV"));
      assert.ok(await legislativeStudio.locator("#ls-workspace").isHidden());
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await ownerPage.screenshot({path:".workspace-test/studio-shell-desktop.png"});
      await ownerPage.setViewportSize({width:390,height:844});
      await ownerPage.reload();
      await legislativeStudio.getByRole("button", { name: /^Проверить законопроект/ }).waitFor();
      assert.ok(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await ownerPage.screenshot({path:".workspace-test/studio-shell-mobile.png"});
      await ownerContext.close();
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, permissions: ["clipboard-read", "clipboard-write"] });
      const page = await context.newPage();
      const errors = [];
      const failedApi = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(message.text());
      });
      page.on("response", response => {
        if (new URL(response.url()).pathname.startsWith("/api/") && response.status() >= 400) failedApi.push(response.url());
      });
      await page.goto(origin);
      await page.locator("#publicPlanCards .subscription-card").last().waitFor();
      assert.equal(await page.locator("#publicPlanCards .subscription-card").count(), 8);
      assert.equal(await page.locator("body").evaluate(node => node.scrollWidth > innerWidth), false);
      await page.getByRole("link", { name: "Открыть помощник", exact: true }).click();
      await page.locator("#publicPlanCards .subscription-card").last().waitFor();
      assert.equal(await page.locator("#publicPlanCards .subscription-card").count(), 8);
      await page.getByLabel("Сравнить тарифы").selectOption("duration_days");
      assert.match(await page.locator("#publicPlanCards .subscription-card").first().textContent(), /1 день/);
      const loginForm = page.locator("#loginForm");
      const loginButton = loginForm.getByRole("button", { name: "Войти" });
      const errorsBeforeInvalidLogin = failedApi.length;
      let respond;
      const waitForAssertion = new Promise(resolve => { respond = resolve; });
      await page.route("**/api/customer/login", async route => {
        const response = await route.fetch();
        await waitForAssertion;
        await route.fulfill({ response });
      }, { times: 1 });
      await loginForm.locator('[name="username"]').fill("fixture-missing-user");
      await loginForm.locator('[name="password"]').fill("fixture-invalid-password");
      await loginButton.click();
      try {
        assert.equal(await loginForm.getAttribute("aria-busy"), "true");
        assert.equal(await loginForm.getByRole("button", { name: "Подождите…" }).isDisabled(), true);
      } finally { respond(); }
      await page.getByRole("alert").filter({ hasText: "Неверное имя пользователя или пароль." }).waitFor();
      assert.equal(await loginButton.isEnabled(), true);
      assert.deepEqual(failedApi.splice(errorsBeforeInvalidLogin).map(url => new URL(url).pathname), ["/api/customer/login"]);
      await page.getByRole("button", { name: "Регистрация", exact: true }).click();
      await page.getByRole("button", { name: "Создать аккаунт" }).waitFor();
      await page.locator("#registerPassword + button").click();
      assert.equal(await page.locator("#registerPassword").getAttribute("type"), "text");
      await page.goto(origin + "/admin-login");
      const input = page.locator('[name="password"]');
      await input.fill(updatedPassword);
      const toggle = page.getByRole("button", { name: "Показать пароль" });
      assert.equal(await toggle.evaluate(node => getComputedStyle(node).backgroundColor),
        await page.locator("body").evaluate(node => {
          const sample = document.createElement("div");
          sample.style.backgroundColor = "var(--panel2)";
          node.append(sample);
          const color = getComputedStyle(sample).backgroundColor;
          sample.remove();
          return color;
        }));
      await toggle.focus();
      await page.keyboard.press("Enter");
      assert.equal(await input.getAttribute("type"), "text");
      assert.equal(await input.inputValue(), updatedPassword);
      await page.keyboard.press("Space");
      assert.equal(await input.getAttribute("type"), "password");
      await page.locator('[name="username"]').fill("workspace-staff");
      await page.getByRole("button", { name: "Войти", exact: true }).click();
      await page.waitForURL(origin + "/?tab=admin");
      await page.getByText("Здравствуйте, <em>Имя</em>").waitFor();
      assert.equal(await page.locator("#greeting em").count(), 0);
      await page.waitForFunction(() => document.body.dataset.theme === "ivory" &&
        getComputedStyle(document.body).backgroundColor === "rgb(248, 241, 228)");
      const themeStyles = () => page.evaluate(() => {
        const body = getComputedStyle(document.body);
        const panel = getComputedStyle(document.querySelector(".panel"));
        return [body.fontFamily, body.backgroundColor, panel.backgroundColor, panel.borderRadius];
      });
      const bell = page.locator("#workspaceNotifications");
      await bell.click();
      await page.getByText("Обновление законодательства — АНК", { exact: true }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Ознакомиться с кодексом" }).getAttribute("href"), "/charters?doc=supervision");
      assert.equal(await page.getByRole("link", { name: "Посмотреть изменения" }).getAttribute("href"), "/charters?view=history&doc=supervision#documentHistory");
      await page.keyboard.press("Escape");
      const cabinetStyles = await themeStyles();
      await page.goto(origin + "/index.html");
      await page.locator(".rpm-metrics .rpm-metric").last().waitFor();
      await page.evaluate(() => window.rpmNavigate("/?tab=laws"));
      const epk = page.locator("#lawsList > details").filter({ hasText: "ЕДИНЫЙ ПРОЦЕССУАЛЬНЫЙ КОДЕКС ШТАТА RPM" });
      await epk.waitFor();
      assert.equal(await page.locator("#lawsList > details").count(), 15);
      assert.equal(await epk.locator(".article").count(), 51);
      assert.match(await page.locator("#lawStats").textContent(), /566/);
      await page.evaluate(() => window.rpmNavigate("/?tab=analysis"));
      await page.locator("#caseDescription").fill("Проверка документов сотрудником CPD");
      await page.locator("#structuredMode").selectOption("evidence");
      await page.locator("#structuredAnalysisButton").click();
      await page.locator("#analysisResult").getByText("Сводка", { exact: true }).waitFor();
      assert.match(await page.locator("#analysisResult").textContent(), /Вымышленная норма · Не найдено/);
      await page.evaluate(() => window.rpmNavigate("/?tab=clients"));
      await page.getByRole("button", { name: "Добавить клиента" }).click();
      await page.locator("#clientEditor [name=rp_name]").fill("Клиент <em>браузерной проверки</em>");
      await page.locator("#clientEditor [name=category]").selectOption("regular");
      await page.locator("#clientEditor [name=first_contact_on]").fill("2026-11-27");
      await page.locator("#clientEditor [name=tags]").fill("консультация, договор");
      await page.getByRole("button", { name: "Сохранить клиента" }).click();
      await page.locator("#clientList").getByRole("heading", { name: "Клиент <em>браузерной проверки</em>" }).waitFor();
      assert.equal(await page.locator("#clientList em").count(), 0);
      await page.locator("#crmClientHistory li").filter({ hasText: "Карточка создана" }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "CRM @ 390");
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        await page.screenshot({ path: ".workspace-test/legal-crm-client-mobile.png", fullPage: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: ".workspace-test/legal-crm-client-desktop.png", fullPage: true });
      }
      await page.locator("#practiceOverviewTab").click();
      await page.locator("#practiceOverviewMetrics").getByRole("heading", { name: "Доход за период" }).waitFor();
      for (const [button, form] of [["Клиент", "clientEditor"], ["Дело", "practiceCaseEditor"], ["Услуга", "practiceServiceEditor"], ["Задача", "practiceTaskEditor"]]) {
        await page.getByRole("group", { name: "Быстрое создание" }).getByRole("button", { name: button, exact: true }).click();
        await page.locator("#" + form).waitFor();
        await page.locator("#practiceOverviewTab").click();
      }
      await page.locator("#practiceCasesTab").click();
      await page.locator("#practiceCaseList").getByRole("heading", { name: caseBody.title }).waitFor();
      const crmCaseCard = page.locator("#practiceCaseList article").filter({ has: page.getByRole("heading", { name: caseBody.title }) });
      await crmCaseCard.getByRole("button", { name: "Открыть карточку" }).click();
      await page.locator("#practiceCaseMaterials").getByText("Результат Live-сессии").waitFor();
      await page.route("**/api/attorney-assist", async route => {
        assert.deepEqual(route.request().postDataJSON().caseData, { description: caseBody.details.description, evidence: "" });
        await route.fulfill({ json: { summary: "Тестовый анализ CRM", establishedFacts: ["Обстоятельства"] } });
      }, { times: 1 });
      await page.locator("#practiceCaseAi input[type=checkbox]").check();
      await page.locator("#practiceCaseAi").getByRole("button", { name: "Запустить анализ" }).click();
      await page.locator("#practiceCaseAi").getByText("Тестовый анализ CRM").waitFor();
      await page.locator("#practiceCloseCase").click();
      await page.locator("#practiceToggleBoard").click();
      const hearingColumn = page.locator("#practiceCaseList section").filter({ has: page.getByRole("heading", { name: "Ожидание заседания", exact: true }) });
      await hearingColumn.getByRole("heading", { name: caseBody.title }).waitFor();
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await page.locator("#practiceCases").screenshot({ path: ".workspace-test/legal-crm-kanban.png" });
      await page.locator("#practiceFinanceTab").click();
      await page.locator("#practiceServiceList").getByRole("heading", { name: "=1+1", exact: true }).waitFor();
      await page.locator("#practiceAnalyticsTab").click();
      await page.locator("#practiceCharts").getByRole("heading", { name: "Доходы по категориям" }).waitFor();
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) await page.locator("#practiceAnalytics").screenshot({ path: ".workspace-test/legal-crm-analytics.png" });
      const crmThemes = await page.evaluate(async () => {
        const { applyAppearance } = await import("/appearance.js");
        const { themes } = await import("/theme-catalog.js");
        const original = document.body.dataset.theme;
        const tested = [];
        for (const { id } of themes) {
          applyAppearance({ theme: id });
          const accent = getComputedStyle(document.querySelector("#practiceAnalyticsTab")).backgroundColor;
          if (accent !== "rgba(0, 0, 0, 0)" && document.documentElement.scrollWidth <= innerWidth) tested.push(id);
        }
        applyAppearance({ theme: original });
        return { tested: tested.length, total: themes.length };
      });
      assert.equal(crmThemes.tested, crmThemes.total);
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        await page.evaluate(async () => (await import("/appearance.js")).applyAppearance({ theme: "quantum-purple" }));
        await page.screenshot({ path: ".workspace-test/legal-crm-quantum-purple.png", fullPage: true });
        await page.evaluate(async () => (await import("/appearance.js")).applyAppearance({ theme: "ivory" }));
      }
      await page.locator("#practiceTasksTab").click();
      await page.locator("#practiceTaskList").getByRole("heading", { name: taskBody.title }).waitFor();
      await page.locator("#practiceDocumentsTab").click();
      await page.locator("#practiceDocumentList").getByRole("heading", { name: docBody.title }).waitFor();
      await page.locator("#practiceDocumentList").getByRole("button", { name: "Открыть документ" }).click();
      assert.equal(await page.locator("#practiceDocumentEditor textarea").inputValue(), docBody.body);
      const printed = await page.evaluate(() => {
        const originalOpen = window.open;
        let result;
        let output;
        window.open = (...args) => {
          output = originalOpen.apply(window, args);
          output.print = () => {
            result = { text: output.document.querySelector("pre").textContent,
              richText: output.document.querySelector("pre b") !== null };
          };
          return output;
        };
        try {
          document.querySelector("#practiceDocumentList button:nth-of-type(2)").click();
          return result;
        } finally {
          window.open = originalOpen;
          output?.close();
        }
      });
      assert.deepEqual(printed, { text: docBody.body, richText: false });
      await page.locator("#practiceStartGuide").click();
      await page.locator("#practiceGuide").getByRole("heading", { name: "Создайте клиента" }).waitFor();
      await page.locator("#practiceGuide").getByRole("button", { name: "Далее" }).click();
      await page.locator("#practiceGuide").getByRole("heading", { name: "Откройте дело" }).waitFor();
      await page.locator("#practiceGuide").getByRole("button", { name: "Закрыть обучение" }).click();
      for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const tab of ["dashboard", "calendar", "favorites"]) {
          await page.evaluate(tab => window.rpmNavigate("/?tab=" + tab), tab);
          const ready = { dashboard: ".rpm-metrics", calendar: ".rpm-calendar-grid", favorites: ".rpm-favorite" };
          await page.locator(ready[tab]).first().waitFor();
          await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, null, { timeout: 5000 });
        }
      }
      await page.locator("#collapseSidebar").click();
      await page.reload();
      await page.waitForFunction(() => document.body.classList.contains("rpm-collapsed"));
      await page.locator("#collapseSidebar").click();
      await page.getByRole("button",{name:"Список",exact:true}).click();
      await page.locator(".rpm-favorites-list").waitFor();
      await page.getByRole("button",{name:"Сетка",exact:true}).click();
      await page.goto(origin + "/?tab=calendar");
      await page.getByRole("button", { name: "Создать событие" }).click();
      await page.getByLabel("Название", { exact: true }).fill("Событие браузерной проверки");
      await page.getByLabel("Категория", { exact: true }).selectOption("consultation");
      await page.getByLabel("Дело", { exact: true }).selectOption(own.data[0].target);
      await page.getByRole("button", { name: "Сохранить", exact: true }).click();
      await page.getByRole("button", { name: "День", exact: true }).click();
      const dayEvents = page.locator("#calendar .panel").filter({ has: page.getByRole("heading", { name: "События дня", exact: true }) });
      await dayEvents.getByRole("button", { name: /Событие браузерной проверки/u }).click();
      await page.waitForFunction(id => document.querySelector('dialog[open] select[aria-label="Дело"]')?.value === id, own.data[0].target);
      page.once("dialog", confirmation => confirmation.accept());
      await page.getByRole("button", { name: "Удалить", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      if (process.env.WORKSPACE_TEST_SCREENSHOTS) {
        for (const [tab, selector] of Object.entries({ dashboard: ".rpm-metrics", calendar: ".rpm-calendar-grid", favorites: ".rpm-favorite" })) {
          await page.goto(origin + "/?tab=" + tab);
          await page.locator(selector).first().waitFor();
          await page.locator("#appLoader").waitFor({ state: "hidden" });
          await page.evaluate(async () => (await import("/appearance.js")).applyAppearance({ theme: "quantum-purple" }));
          await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === "rgb(11, 9, 18)");
          await page.screenshot({ path: `.workspace-test/rpm-${tab}.png`, fullPage: true, animations: "disabled" });
        }
      }
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(origin + "/admin");
      await page.getByRole("heading", { name: "Рабочая панель" }).waitFor();
      await page.evaluate(() => { window.workspaceMarker = "same-document"; });
      await page.getByRole("link", { name: "Рабочие инструменты" }).click();
      assert.deepEqual(await themeStyles(), cabinetStyles);
      assert.equal(await page.evaluate(() => window.workspaceMarker), "same-document");
      await page.goBack();
      await page.getByRole("heading", { name: "Рабочая панель" }).waitFor();
      await page.getByRole("link", { name: "Мой профиль" }).click();
      await page.getByLabel("Отображаемое имя").fill("Профиль из браузера");
      await page.getByRole("button", { name: "Graphite Pro", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      assert.equal(await page.locator("body").getAttribute("data-theme"), "graphite");
      await page.getByLabel("Аватар", { exact: true }).setInputFiles({
        name: "avatar.png", mimeType: "image/png",
        buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/Q0AAAAASUVORK5CYII=", "base64")
      });
      await page.getByRole("img", { name: "Аватар" }).waitFor();
      await page.getByRole("button", { name: "Сохранить профиль" }).click();
      await page.getByText("Профиль сохранён.").waitFor();
      await page.reload();
      await page.getByRole("heading", { name: "Здравствуйте, Профиль из браузера" }).waitFor();
      await page.getByRole("img", { name: "Аватар" }).waitFor();
      assert.match(await page.locator("#avatar").getAttribute("src"), /^data:image\/png;base64,/);
      assert.equal(await page.locator("body").getAttribute("data-theme"), "graphite");
      await page.getByRole("link", { name: "Безопасность" }).click();
      await page.getByText("текущая сессия").waitFor();
      await page.getByRole("link", { name: "Моя активность" }).click();
      await page.locator("#adminHistory").getByText(/Профиль · Сохранён/).first().waitFor();
      await page.getByRole("link", { name: "Кабинет", exact: true }).click();
      await page.getByRole("heading", { name: "Рабочая панель" }).waitFor();
      await page.evaluate(() => { window.workspaceMarker = "same-document"; });
      await page.locator("#openSidebar").click();
      await page.getByRole("link", { name: "Уставы", exact: true }).click();
      await page.waitForURL("**/charters?type=charter");
      assert.equal(await page.locator('#mainNavigation [data-section="charters"]').getAttribute("aria-current"), "page");
      await page.locator("#openSidebar").click();
      await page.getByRole("link", { name: "RPM Training", exact: true }).click();
      await page.waitForURL("**/training");
      assert.equal(await page.evaluate(() => window.workspaceMarker), "same-document");
      assert.equal(await page.locator("body").getAttribute("data-theme"), "graphite");
      await page.goBack();
      await page.waitForURL("**/charters?type=charter");
      await page.getByRole("heading", { name: "Уставы", exact: true }).waitFor();
      await page.locator("#documents").waitFor();
      await page.route("**/api/documents/charter-cpd", route => route.abort(), { times: 1 });
      await page.locator("#libraryOrganization").selectOption({ label: "CPD" });
      await page.locator("#libraryCatalogSearch").fill("Устав");
      await page.locator("#documentCards").locator('a[href="/charters?doc=charter-cpd"]').click();
      await page.getByRole("button", { name: "Повторить загрузку" }).click();
      await page.locator("#reader").waitFor();
      const sourceText = await page.locator("#text").innerText();
      assert.doesNotMatch(sourceText, /\x1b|\\x1b\[|```ansi/iu);
      await page.locator("#contents summary").click();
      await page.locator("#contents a").first().click();
      const anchored = page.locator("#text .norm:target");
      await anchored.locator(".norm-actions summary").click();
      await anchored.getByRole("button", { name: "Копировать ссылку" }).click();
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\/charters\?doc=charter-cpd#line-/);
      await page.getByRole("link", { name: "Изучить этот устав" }).click();
      await page.waitForURL("**/training?doc=charter-cpd");
      await page.locator("#selectedTrainingDocuments").getByText(/Устав ЦПД/).waitFor();
      await page.locator("#setup select[name=mode]").selectOption("quiz");
      await page.getByRole("button", { name: "Начать", exact: true }).click();
      for (let index = 0; index < 5; index++) {
        await page.locator("#choices .option").first().click();
        await page.locator("#feedback a").first().waitFor();
        assert.match(await page.locator("#feedback a").first().getAttribute("href"), /doc=charter-cpd#line-/);
        if (index < 4) await page.getByRole("button", { name: "Дальше" }).click();
      }
      await page.locator("#feedback").getByRole("heading", { name: /Результат:/ }).waitFor();
      await page.locator("#summary").getByText(/Тестов: 2/).waitFor();
      const retryErrors = page.getByRole("button", { name: "Повторить ошибки" });
      if (await retryErrors.count()) {
        await retryErrors.click();
        await page.locator("#position").getByText(/^1 из /).waitFor();
      }
      assert.equal(await page.evaluate(() => window.workspaceMarker), "same-document");
      for (const [width, height] of [[1920, 1080], [1366, 768]]) {
        await page.setViewportSize({ width, height });
        assert.ok(await page.locator("#mainNavigation").evaluate(nav => nav.scrollWidth <= nav.clientWidth));
      }
      await page.setViewportSize({ width: 375, height: 812 });
      for (const route of ["/admin", "/charters?doc=charter-cpd", "/training"]) {
        await page.goto(origin + route);
        const selector = route === "/admin" ? "#loadStatus" : route.startsWith("/charters") ? "#libraryStatus" : "#trainingStatus";
        await page.waitForFunction(selector => !document.querySelector(selector).textContent.includes("Загрузка"), selector);
        const width = await page.evaluate(() => ({
          content: document.documentElement.scrollWidth, viewport: window.innerWidth,
          overflow: [...document.querySelectorAll("body *")].filter(node => node.getBoundingClientRect().right > window.innerWidth + 1)
            .slice(0, 5).map(node => node.tagName + "#" + node.id)
        }));
        assert.ok(width.content <= width.viewport, `${route}: ${JSON.stringify(width)}`);
        if (route.startsWith("/charters")) {
          await page.getByRole("searchbox", { name: "Поиск по документу" }).fill("гражданами");
          await page.locator("#matches").getByRole("link").first().click();
          assert.match(new URL(page.url()).hash, /^#line-/);
        }
      }
      await page.getByRole("button", { name: "Начать" }).click();
      await page.getByRole("button", { name: "Показать содержание" }).click();
      await page.getByRole("button", { name: "Знаю" }).click();
      await page.getByRole("button", { name: "Дальше" }).waitFor();
      await page.goto(origin + "/admin#security");
      await page.getByRole("button", { name: "Выйти", exact: true }).click();
      await page.waitForURL("**/admin-login");
      await page.locator('[name="username"]').fill("workspace-staff");
      await page.locator('[name="password"]').fill(updatedPassword);
      await page.getByRole("button", { name: "Войти", exact: true }).click();
      await page.waitForURL(origin + "/?tab=admin");
      await page.getByRole("link", { name: "Моя активность" }).click();
      await page.locator("#adminHistory").getByText(/Выход · Выполнен/).waitFor();
      await page.getByRole("link", { name: "Мой профиль" }).click();
      const body = page.locator("body");
      const paletteColor = hex => "rgb(" + hex.match(/[0-9a-f]{2}/gi).map(n => parseInt(n, 16)).join(", ") + ")";
      for (const { id, name, colors, light } of themes) {
        const card = page.getByRole("button", { name, exact: true });
        let immediate;
        await page.route("**/api/admin/self/profile", async route => {
          immediate = await body.getAttribute("data-theme");
          await route.continue();
        }, { times: 1 });
        await card.click();
        await page.getByText("Оформление сохранено.").waitFor();
        assert.equal(immediate, id);
        assert.equal(await body.getAttribute("data-theme"), id);
        await page.waitForFunction(color => getComputedStyle(document.body).backgroundColor === color, paletteColor(colors[0]));
        assert.equal(await body.evaluate(node => getComputedStyle(node).backgroundColor), paletteColor(colors[0]));
        assert.equal(await page.locator("#profile input[name=display_name]").evaluate(node => getComputedStyle(node).color), paletteColor(colors[3]));
        assert.equal(await page.locator("#profile button.primary").evaluate(node => getComputedStyle(node).color), paletteColor(colors[9]));
        assert.equal(await page.locator("html").getAttribute("data-scheme"), light ? "light" : "dark");
        await page.getByRole("link", { name: "Безопасность" }).click();
        assert.equal(await body.getAttribute("data-theme"), id);
        await page.getByRole("link", { name: "Мой профиль" }).click();
        await page.reload();
        await page.locator(`[data-theme-id="${id}"][aria-pressed="true"]`).waitFor();
        assert.equal((await db.query("SELECT theme FROM rpm_users WHERE username='workspace-staff'")).rows[0].theme, id);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.getByRole("link", { name: "Безопасность" }).click();
        await page.getByRole("button", { name: "Выйти", exact: true }).click();
        await page.waitForURL("**/admin-login");
        await page.waitForFunction(id => document.body.dataset.theme === id, id);
        await page.locator('[name="username"]').fill("workspace-staff");
        await page.locator('[name="password"]').fill(updatedPassword);
        await page.getByRole("button", { name: "Войти", exact: true }).click();
        await page.waitForURL(origin + "/?tab=admin");
        await page.getByRole("link", { name: "Мой профиль" }).click();
        await page.locator(`[data-theme-id="${id}"][aria-pressed="true"]`).waitFor();
      }
      await page.getByRole("button", { name: "Светлые", exact: true }).click();
      assert.equal(await page.locator(".appearance-card:visible").count(), themes.filter(theme => theme.light).length);
      await page.getByRole("button", { name: "Все", exact: true }).click();
      await page.getByRole("button", { name: "Автоматически", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByLabel("Палитра в автоматическом режиме").selectOption("light");
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByLabel("Плотность интерфейса").selectOption("compact");
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByLabel("Анимации").selectOption("reduce");
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByLabel("Размер текста").selectOption("large");
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByLabel("Декоративные эффекты").selectOption("off");
      await page.getByText("Оформление сохранено.").waitFor();
      await page.reload();
      await page.locator('[data-theme-id="auto"][aria-pressed="true"]').waitFor();
      assert.equal(await page.locator("html").getAttribute("data-scheme"), "light");
      assert.equal(await page.locator("html").getAttribute("data-density"), "compact");
      assert.equal(await page.locator("html").getAttribute("data-motion"), "reduce");
      assert.equal(await page.locator("html").getAttribute("data-text-size"), "large");
      assert.equal(await page.locator("html").getAttribute("data-effects"), "off");
      await page.route("**/api/admin/self/profile", route => route.abort(), { times: 1 });
      await page.getByRole("button", { name: "Ivory", exact: true }).click();
      await page.getByText(/Восстановлены прежние настройки/).waitFor();
      assert.equal(await body.getAttribute("data-theme"), "auto");
      await page.keyboard.press("Control+k");
      const globalSearch = page.getByRole("searchbox", { name: "Глобальный поиск" });
      await globalSearch.fill("Private case for global search");
      await page.getByRole("link", { name: "Private case for global search" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Уведомления", exact: true }).click();
      await page.getByText("Fixture court meeting", { exact: false }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Создать свою тему" }).click();
      await page.getByLabel("Название", { exact: true }).fill("Моя тестовая тема");
      await page.getByRole("button", { name: "Сохранить тему", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      const custom = page.getByRole("button", { name: "Моя тестовая тема", exact: true });
      await custom.waitFor();
      assert.equal(await custom.getAttribute("aria-pressed"), "true");
      await page.reload();
      await custom.waitFor();
      assert.equal(await custom.getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: "Избранное — Моя тестовая тема" }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByRole("button", { name: "Избранные", exact: true }).click();
      assert.equal(await page.locator(".appearance-card:visible").count(), 1);
      await page.getByRole("button", { name: "Мои", exact: true }).click();
      await page.getByRole("button", { name: "Изменить", exact: true }).click();
      await page.getByLabel("Название", { exact: true }).fill("Тестовая тема редактора");
      await page.getByLabel("Скругление кнопок").fill("23");
      await page.getByRole("button", { name: "Сохранить тему", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      await page.getByRole("button", { name: "Мои", exact: true }).click();
      const secondTab = await context.newPage();
      await secondTab.goto(page.url());
      await secondTab.getByRole("button", { name: "Тестовая тема редактора", exact: true }).waitFor();
      await page.locator('.appearance-toolbar input[type="file"]').setInputFiles({
        name: "invalid.json", mimeType: "application/json", buffer: Buffer.from('{"html":"<script>"}')
      });
      await page.getByText("Файл не содержит допустимую тему RPM.").waitFor();
      const downloadEvent = page.waitForEvent("download");
      await page.getByRole("button", { name: "Экспорт JSON", exact: true }).click();
      const exported = await downloadEvent;
      const chunks = [];
      for await (const chunk of await exported.createReadStream()) chunks.push(chunk);
      const json = Buffer.concat(chunks);
      assert.equal(JSON.parse(json).theme.buttonRadius, 23);
      await page.locator('.appearance-toolbar input[type="file"]').setInputFiles({
        name: "theme.json", mimeType: "application/json", buffer: json
      });
      await page.getByRole("heading", { name: "Предпросмотр импорта" }).waitFor();
      assert.equal(await page.getByLabel("Название", { exact: true }).inputValue(), "Тестовая тема редактора (2)");
      await page.getByRole("button", { name: "Импортировать тему", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      await secondTab.getByRole("button", { name: "Тестовая тема редактора (2)", exact: true }).waitFor();
      await secondTab.close();
      await page.getByRole("button", { name: "Мои", exact: true }).click();
      assert.equal(await page.locator(".appearance-card:visible").count(), 2);
      const importedCard = page.locator(".appearance-tile").filter({ has: page.getByRole("button", {
        name: "Тестовая тема редактора (2)", exact: true
      }) });
      await importedCard.getByRole("button", { name: "Изменить", exact: true }).click();
      page.once("dialog", dialog => dialog.accept());
      await page.getByRole("button", { name: "Удалить тему", exact: true }).click();
      await page.getByText("Оформление сохранено.").waitFor();
      assert.equal(await importedCard.count(), 0);
      assert.deepEqual(errors, []);
      assert.deepEqual(failedApi, []);
      await context.clearCookies();
      await page.locator("#workspaceNotifications").click();
      await page.waitForURL(url => url.pathname === "/admin-login" && url.searchParams.has("returnTo"));
    } finally { await browser.close(); }
  });

  await t.test("persistent limits share one quota between separate instances", async () => {
    const { requestLimit } = await import("../request-limits.js");
    const makeLimiter = () => requestLimit({ query }, "integration:shared-window", 3, 60_000);
    const first = makeLimiter();
    const second = makeLimiter();
    const attempt = async (middleware, ip = "192.0.2.210") => {
      let status = 200, retryAfter;
      const res = {
        set(name, value) { assert.equal(name, "Retry-After"); retryAfter = Number(value); return this; },
        status(code) { status = code; return this; },
        json() {}
      };
      await middleware({ ip }, res, () => {});
      return { status, retryAfter };
    };
    const outcomes = await Promise.all([first, second, first, second, first, second].map(limiter => attempt(limiter)));
    assert.equal(outcomes.filter(result => result.status === 200).length, 3);
    assert.equal(outcomes.filter(result => result.status === 429 && result.retryAfter > 0).length, 3);
    assert.equal((await attempt(makeLimiter())).status, 429);
    assert.equal((await attempt(second, "192.0.2.211")).status, 200);
    const bucket = "integration:shared-window";
    const records = await query("SELECT principal FROM rpm_request_limits WHERE bucket=$1", [bucket]);
    assert.equal(records.rows.length, 2);
    assert.ok(records.rows.every(row => /^[a-f0-9]{64}$/.test(row.principal)));
    await query("UPDATE rpm_request_limits SET expires_at = now() - interval '1 second' WHERE bucket=$1", [bucket]);
    assert.equal((await attempt(makeLimiter())).status, 200);
  });

  await t.test("sign-in limits by IP and normalized username", async () => {
    const url = "/api/customer/login";
    const attempt = (username, ip) => send(url, {
      method: "POST", body: { username, password: "fixture-only" },
      headers: [["X-Forwarded-For", ip]]
    });
    for (let n = 1; n <= 15; n++) {
      assert.equal((await attempt("fixture-rate-limit", "192.0.2." + n)).status, 401);
    }
    assert.equal((await attempt(" FIXTURE-RATE-LIMIT ", "192.0.2.16")).status, 429);
    for (let n = 1; n <= 20; n++) {
      assert.equal((await attempt("fixture-ip-" + n, "192.0.2.90")).status, 401);
    }
    assert.equal((await attempt("fixture-ip-last", "192.0.2.90")).status, 429);
  });
  await t.test("public news, private drafts, owner role and explicit buyer delivery",async () => {
    const path = "/api/owner/community-news";
    const id = randomUUID();
    const headers = [["Origin",origin]];
    const ownerOptions = { cookie:owner.cookie,headers };
    const news = { title:"Community News Fixture",body:"**public text** <img onerror=alert(1)>",
      version:"0.13.0",category:"community",images:["https://example.test/public.png"],
      site:true,discord:false,notice:false,versionAt:null,state:"draft" };
    const put = (body,options = ownerOptions) => send(path + "/items/" + id,{ ...options,method:"PUT",body });
    const readNews = async () => (await send(path,ownerOptions)).data.rows.find(row => row.id === id);
    assert.equal((await send(path)).status,401);
    assert.equal((await send(path,{ cookie:customerAgain.cookie })).status,403);
    assert.equal((await put(news,{ cookie:owner.cookie })).status,403);
    assert.equal((await put(news)).status,200);
    assert.doesNotMatch((await send("/updates")).data,/Community News Fixture/u);
    assert.equal((await put({ ...news,state:"published",versionAt:String((await readNews()).revision) })).status,200);
    const response = await fetch(origin + "/updates");
    const html = await response.text();
    assert.match(html,/<strong>public text<\/strong>/u);
    assert.doesNotMatch(html,/<img onerror/u);
    assert.match(response.headers.get("content-security-policy"),/img-src[^;]*https:/u);
    const notice = async () => (await query("SELECT count(*)::int AS total FROM rpm_workspace_announcement_recipients WHERE announcement_id=$1",[id])).rows[0].total;
    assert.equal(await notice(),0);
    const publishWithNotice = async () => put({ ...news,state:"published",notice:true,versionAt:String((await readNews()).revision) });
    assert.equal((await publishWithNotice()).status,200);
    const delivered = await notice();
    assert.ok(delivered > 0);
    assert.equal((await publishWithNotice()).status,200);
    assert.equal(await notice(),delivered);
    assert.equal((await put({ ...news,state:"archived",versionAt:String((await readNews()).revision) })).status,200);
    assert.doesNotMatch((await send("/updates")).data,/Community News Fixture/u);
    assert.equal((await send(path + "/discord/history",{ ...ownerOptions,method:"POST",body:{} })).status,409);
    await query(`INSERT INTO rpm_news(id,title,body,category,version,origin,origin_key,state,on_discord,published_at)
      VALUES($1,'Discord-only fixture','Fixture','release','0.9.0','history','history:0.9.0','published',true,'2026-11-28')`,
    [randomUUID()]);
    const historyHtml = (await send("/updates")).data;
    assert.match(historyHtml,/<h2>RPM Legal CRM 2\.0<\/h2>/u);
    assert.doesNotMatch(historyHtml,/Discord-only fixture/u);

    const newsBrowser = process.env.RPM_NEWS_TEST_BROWSER || process.env.WORKSPACE_TEST_BROWSER;
    if (newsBrowser) {
      const { chromium } = await import(new URL("playwright-core/index.mjs",testTools));
      const browser = await chromium.launch({ executablePath:newsBrowser,headless:true });
      try {
        const context = await browser.newContext({ viewport:{ width:390,height:844 } });
        const cookies = owner.cookie.split("; ").map(pair => {
          const index = pair.indexOf("=");
          return { name:pair.slice(0,index),value:pair.slice(index + 1),url:origin };
        });
        await context.addCookies(cookies);
        const page = await context.newPage();
        await page.goto(origin + "/updates");
        const history = page.locator(".release-history");
        const dates = await history.locator("time").evaluateAll(nodes => nodes.map(node => node.dateTime));
        assert.ok(dates.length > 1);
        assert.deepEqual(dates,[...dates].sort());
        assert.ok(dates.every(date => /^\d{4}-\d{2}-\d{2}$/u.test(date)));
        assert.equal(await history.locator("article ul").count(),dates.length);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goto(origin + "/owner#communityNews");
        const editor = page.locator("#communityNews");
        await editor.locator('select[name="category"] option[value="community"]').waitFor({ state:"attached" });
        await editor.locator('input[name="title"]').fill("Browser fixture");
        await editor.locator('textarea[name="body"]').fill("**preview**");
        await editor.getByRole("button",{ name:"Предпросмотр",exact:true }).click();
        await editor.locator('[data-news="preview"] strong').filter({hasText:"preview"}).waitFor();
        await page.locator('a[data-section="discordIntegration"]').click();
        await page.locator("#discordIntegration [data-news=status]").filter({hasText:/Синхронизация отключена/u}).waitFor();
        await page.locator('a[data-section="releaseEvent"]').click();
        await page.locator("#releaseEventStats").filter({hasText:/Наград выдано — \d+ · Поздравление открыли — \d+/u}).waitFor();
        for (const width of [390, 1366]) {
          await page.setViewportSize({ width, height:844 });
          const layouts = await page.evaluate(async () => {
            const { applyAppearance } = await import("/appearance.js");
            const { themes } = await import("/theme-catalog.js");
            const nav = document.querySelector("#mainTabs");
            const content = document.querySelector("#owner-content");
            const profiles = [...themes.map(({ id }) => ({ theme:id })),
              ...["light","dark"].map(automatic => ({ theme:"auto",preferences:{ automatic } }))];
            return profiles.map(profile => {
              applyAppearance(profile);
              const menu = nav.getBoundingClientRect();
              const panel = content.getBoundingClientRect();
              return {
                id:profile.theme,
                sideBySide:menu.right < panel.left && menu.top === panel.top,
                stacked:menu.bottom <= panel.top,
                fits:document.documentElement.scrollWidth <= innerWidth
              };
            });
          });
          for (const layout of layouts) {
            assert.ok(layout.fits && (width > 850 ? layout.sideBySide : layout.stacked), layout.id + " at " + width);
          }
        }
      } finally { await browser.close(); }
    }
  });
  await t.test("official release awards, account isolation and a single broadcast", async () => {
    const ownerPath = "/api/owner/release-event";
    const buyerPath = "/api/customer/release-event/";
    const ownerPage = await send("/owner", {cookie:owner.cookie});
    assert.equal(ownerPage.status, 200);
    for (const id of ["releaseEventPreview","releaseEventActivate","releaseEventDisable","releaseEventPublish"]) {
      assert.match(ownerPage.data, new RegExp(`<button[^>]+id="${id}"`));
    }
    assert.match(ownerPage.data, /owner-release-event\.js\?rev=local/);
    const ownerScript = await fetch(origin + "/owner-release-event.js?rev=local");
    assert.equal(ownerScript.headers.get("cache-control"), "no-store");
    const label = "0.12.0";
    const date = new Date(Date.now() - 86400000).toISOString();
    const settings = {version: label, release_at: date, greeting: "С началом нового этапа!", animation_seconds: 5, enabled: true};
    assert.equal((await send(ownerPath, {cookie: customerAgain.cookie, method: "PUT", body: settings})).status, 403);
    assert.equal((await send(buyerPath + "claim", {method:"POST"})).status, 401);
    assert.equal((await send(buyerPath + "claim", {cookie: owner.cookie, method:"POST"})).status, 403);

    const hash = await bcrypt.hash(password, 4);
    await query(`INSERT INTO rpm_users(username,password_hash,rp_nickname)
      VALUES('release-tester',$1,'Алекс Морган'),('release-new',$1,'Сэм Тейлор')`, [hash]);
    await query(`INSERT INTO rpm_orders(user_id,buyer_rp_nickname,plan_code,duration_days,amount,currency,status,confirmed_at)
      SELECT id,rp_nickname,'7_days',7,300000,'RP','confirmed',
        CASE WHEN username='release-tester' THEN now()-interval '10 days' ELSE now() END
      FROM rpm_users WHERE username IN ('release-tester','release-new')`);
    await query(`INSERT INTO rpm_licenses(user_id,order_id,plan_code,status,starts_at,expires_at)
      SELECT o.user_id,o.id,o.plan_code,
        CASE WHEN u.username='release-tester' THEN 'expired' ELSE 'active' END,
        o.confirmed_at,o.confirmed_at+interval '7 days'
      FROM rpm_orders o JOIN rpm_users u ON u.id=o.user_id WHERE u.username IN ('release-tester','release-new')`);

    const tester = await login("release-tester", password, "customer");
    const newcomer = await login("release-new", password, "customer");
    assert.equal(tester.status, 200);
    assert.equal(newcomer.status, 200);
    assert.equal((await send(buyerPath + "claim", {cookie: tester.cookie, method:"POST"})).status, 204);
    assert.equal((await send("/api/customer/me", {cookie: tester.cookie})).data.user.has_license, false);
    assert.equal((await send("/api/customer/cases", {cookie: tester.cookie})).status, 403);
    assert.equal((await send("/api/panel/permissions", {cookie: tester.cookie})).status, 401);
    assert.equal((await send(ownerPath + "/send", {cookie: owner.cookie, method:"POST", body:{revision:"a".repeat(40)}})).status, 409);
    await query("INSERT INTO rpm_workspace_announcements(id,title,body,rich_html,published_at) VALUES($1,'RPM v0.12.0','Fixture','<strong>Fixture</strong>',$2)", [deliveredAnnouncement,date]);
    await query("INSERT INTO rpm_workspace_announcement_recipients(announcement_id,user_id) SELECT $1,id FROM rpm_users WHERE username IN ('release-tester','release-new')", [deliveredAnnouncement]);
    assert.equal((await send(ownerPath, {cookie:owner.cookie})).data.event,null);
    const prepare = await readFile(new URL("../migrations/029_prepare_official_release_event.sql", import.meta.url), "utf8");
    await db.exec(prepare);
    const prepared = (await send(ownerPath, {cookie:owner.cookie})).data;
    assert.equal(prepared.event.enabled,false);
    assert.equal(prepared.event.animation_seconds,5);
    assert.equal(prepared.event.release_at,date);
    assert.equal(prepared.notice.recipients,2);
    if (process.env.RPM_RELEASE_BROWSER_MATRIX) {
      const {chromium} = await import(new URL("playwright-core/index.mjs", testTools));
      const browser = await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"});
      try {
        const context = await browser.newContext();
        await context.addCookies(owner.cookie.split("; ").map(part => {
          const index = part.indexOf("=");
          return {name:part.slice(0,index),value:part.slice(index+1),url:origin};
        }));
        const page = await context.newPage();
        await page.goto(origin+"/owner#releaseEvent");
        await page.getByText(/Уведомление отправлено · получателей 2/u).waitFor();
        assert.equal(await page.getByRole("button",{name:"Активировать событие"}).isEnabled(),true);
        assert.equal(await page.getByRole("button",{name:"Отправить уведомление"}).isDisabled(),true);
        assert.equal(await page.locator('#releaseEventForm select[name="animation"]').inputValue(),"5");
        await page.getByRole("button",{name:"Предварительный просмотр"}).click();
        await page.getByRole("heading",{name:"Поздравляем, Алекс Морган!"}).waitFor();
      } finally { await browser.close(); }
    }
    assert.equal(await sendOfficialAnnouncement({query}),null);
    const activate = () => send(ownerPath + "/activate", {cookie:owner.cookie,method:"POST"});
    assert.equal((await send(ownerPath + "/activate", {cookie:newcomer.cookie,method:"POST"})).status,403);
    const activations = await Promise.all([activate(),activate()]);
    assert.deepEqual(activations.map(result=>result.status),[200,200]);
    assert.deepEqual(activations[0].data,activations[1].data);
    assert.equal(activations[0].data.announcement_id,deliveredAnnouncement);
    assert.equal(await sendOfficialAnnouncement({query}),null);
    assert.equal((await send(buyerPath + "notice", {cookie:tester.cookie})).status,200);
    assert.match((await send(buyerPath + "notice", {cookie:newcomer.cookie})).data.rich_html, /<strong>/);
    assert.equal((await query("SELECT count(*)::int AS n FROM rpm_workspace_announcement_recipients WHERE announcement_id=$1", [deliveredAnnouncement])).rows[0].n,2);
    assert.equal((await query("SELECT count(*)::int AS n FROM rpm_workspace_announcements WHERE id=$1", [officialEvent])).rows[0].n,0);

    const claim = cookie => send(buyerPath + "claim", {method:"POST",cookie});
    const results = await Promise.all([claim(tester.cookie),claim(tester.cookie),claim(tester.cookie)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200,204,204]);
    const shown = results.find(r => r.status === 200).data;
    assert.equal(shown.rpName,"Алекс Морган");
    assert.equal(shown.reward.status,"verified");
    const testerAgain = await login("release-tester", password, "customer");
    assert.equal((await claim(testerAgain.cookie)).status,204);
    assert.equal((await claim(newcomer.cookie)).data.reward,null);
    assert.equal((await send(buyerPath + "reward", {cookie:newcomer.cookie})).status,204);
    assert.equal((await send(buyerPath + "reward", {cookie:testerAgain.cookie})).data.reward.reward_id,shown.reward.reward_id);
    assert.equal((await send(ownerPath + "/reward/" + shown.reward.reward_id, {cookie:newcomer.cookie})).status,403);
    assert.equal((await send(ownerPath + "/reward/" + shown.reward.reward_id, {cookie:owner.cookie})).data.status,"verified");
    assert.equal((await send("/api/owner/public-release", {cookie:customerAgain.cookie})).status,403);
    assert.equal((await send("/api/owner/public-release", {cookie:owner.cookie,method:"PUT",body:{
      discordUrl:"https://discord.com/invite/GHCx6uRtM",maintenanceService:"gemini",
      maintenanceUntil:new Date(Date.now()+60000).toISOString()
    }})).status,200);
    assert.equal((await send("/api/public/community")).data.discordUrl,"https://discord.gg/GHCx6uRtM");
    const publicStatus = await send("/api/public/status");
    assert.equal(publicStatus.status,200);
    assert.deepEqual(publicStatus.data.services.map(s => s.id),["web","database","gemini","laws","auth","support"]);
    assert.equal(publicStatus.data.services.find(s => s.id === "gemini").state,"maintenance");

    if (process.env.RPM_RELEASE_BROWSER_MATRIX) {
      const { chromium, firefox } = await import(new URL("playwright-core/index.mjs", testTools));
      const { mkdir } = await import("node:fs/promises");
      const artifacts = process.env.RPM_RELEASE_BROWSER_MATRIX;
      await mkdir(artifacts, {recursive:true});
      const engines = [
        ["chrome",chromium,"C:/Program Files/Google/Chrome/Application/chrome.exe"],
        ["edge",chromium,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"],
        ["firefox",firefox,firefox.executablePath()]
      ];
      for (const [name,engine,exe] of engines) {
        if (!await access(exe).then(() => true, () => false)) { t.diagnostic(name + " inaccessible"); continue; }
        const browser = await engine.launch({executablePath:exe,headless:true});
        try {
          const context = await browser.newContext({acceptDownloads:true});
          const page = await context.newPage();
          for (const [width,height] of [[1920,1080],[1366,768],[1280,720],[768,1024],[390,844]]) {
            await page.setViewportSize({width,height});
            for (const route of ["/","/help","/status","/support","/contacts","/updates","/developer","/privacy","/terms","/agreement","/subscription","/app/"]) {
                assert.ok([200,304].includes((await page.goto(origin+route)).status()),name+route);
              assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1),name+route+" "+width);
              if (route === "/") {
                assert.equal(await page.locator(".hero-shot img").evaluate(img => img.complete && img.naturalWidth > 0),true);
                if (name === "edge" && [1920,390].includes(width)) {
                  await page.evaluate(async () => {
                    const images = [...document.images];
                    images.forEach(img => { img.loading = "eager"; });
                    await Promise.all(images.map(img => img.decode().catch(() => {})));
                  });
                  await page.screenshot({path:artifacts+"/home-"+width+".png",fullPage:true});
                }
              }
            }
          }
          await context.addCookies(testerAgain.cookie.split("; ").map(part => {
            const i = part.indexOf("=");
            return {name:part.slice(0,i),value:part.slice(i+1),url:origin};
          }));
          const accountPage = await context.newPage();
          accountPage.on("response", res => {
            if (res.status() >= 400 && res.request().resourceType() === "document") t.diagnostic(name + " " + res.status() + " " + new URL(res.url()).pathname);
          });
          const accountResponse = await accountPage.goto(origin+"/app/account.html#releaseRewards", {waitUntil:"commit"});
          assert.equal(accountResponse.status(), 200, name + " account");
          await page.close();
          await accountPage.getByText("Beta Tester — Founding Member",{exact:true}).waitFor();
          assert.equal(await accountPage.locator("dialog[open]").count(),0);
          await accountPage.getByRole("button",{name:"Посмотреть поздравление"}).click();
          await accountPage.getByRole("heading",{name:"Поздравляем, Алекс Морган!"}).waitFor();
          assert.equal(await accountPage.locator(".release-confetti").count(),0);
          const downloading = accountPage.waitForEvent("download");
          await accountPage.getByRole("button",{name:"Сохранить поздравление"}).click();
          const saved = await downloading;
          assert.equal(saved.suggestedFilename(),"rpm-release-0.12.0.png");
          if (name === "edge") {
            await saved.saveAs(artifacts+"/beta-tester-demo.png");
            await accountPage.screenshot({path:artifacts+"/celebration-mobile.png"});
          }
          await accountPage.keyboard.press("Escape");
          await query("DELETE FROM rpm_release_views WHERE event_id=$1 AND user_id=(SELECT id FROM rpm_users WHERE username='release-tester')", [officialEvent]);
          await accountPage.setViewportSize({width:1366,height:768});
          await accountPage.emulateMedia({reducedMotion:name === "firefox" ? "reduce" : "no-preference"});
          await accountPage.reload({waitUntil:"domcontentloaded"});
          await accountPage.getByRole("heading",{name:"Поздравляем, Алекс Морган!"}).waitFor();
          assert.equal(await accountPage.locator(".release-confetti").count(),name === "firefox" ? 0 : 1);
          if (name === "edge") {
            await accountPage.waitForTimeout(500);
            await accountPage.screenshot({path:artifacts+"/celebration-desktop.png"});
          }
          if (name === "chrome") await accountPage.locator(".release-confetti").waitFor({state:"detached",timeout:6500});
          await accountPage.reload({waitUntil:"domcontentloaded"});
          await accountPage.getByText("Beta Tester — Founding Member",{exact:true}).waitFor();
          assert.equal(await accountPage.locator("dialog[open]").count(),0);
        } finally { await browser.close(); }
      }
    }
    const saved = await send(ownerPath, {cookie:owner.cookie});
    assert.ok(saved.data.event.eligible >= 1);
    assert.ok(saved.data.event.shown >= 2);
    assert.equal((await send(ownerPath + "/disable", {cookie:owner.cookie,method:"POST"})).status,204);
    assert.equal((await activate()).status,200);
    await db.exec(prepare);
    assert.equal((await send(ownerPath, {cookie:owner.cookie})).data.event.enabled,true);
    assert.equal((await send(buyerPath + "reward", {cookie:testerAgain.cookie})).data.reward.reward_id,shown.reward.reward_id);
    assert.equal((await claim(testerAgain.cookie)).status,204);
  });

});
