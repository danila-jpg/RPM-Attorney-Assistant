import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import pg from "pg";
import { validateMigrationEndpoints } from "./crm-migration-config.mjs";

const sourceConfig = new URL("../../.env", import.meta.url);
const migration = new URL("../migrations/012_legal_crm.sql", import.meta.url);
const target = process.env.RPM_CRM_TEST_DATABASE_URL;
const production = process.env.RPM_CRM_PRODUCTION_DATABASE_URL ||
  parse(await readFile(sourceConfig).catch(error => {
    if (error.code === "ENOENT") return "";
    throw error;
  })).DATABASE_URL;
let stage = "configuration";
let migrationBody = "";
let migrationStartLine = 1;

function assertCheck(actual, description, expected) {
  try {
    assert.equal(actual, expected, description);
  } catch (error) {
    error.message = `${description}\n  expected: ${JSON.stringify(expected)} (type ${typeof expected})\n  actual:   ${JSON.stringify(actual)} (type ${typeof actual})`;
    const caller = new Error().stack?.split("\n").slice(2).join("\n");
    if (caller) error.stack = `${error.name}: ${error.message}\n${caller}`;
    throw error;
  }
}

function lineOf(error) {
  if (error.position && migrationBody && stage.includes("migration application")) {
    const offset = Math.max(0, Number(error.position) - 1);
    return `012_legal_crm.sql:${migrationStartLine + migrationBody.slice(0, offset).split("\n").length - 1}`;
  }
  const match = error.stack?.match(/(check-crm-migration|crm-migration-config)\.mjs:(\d+):(\d+)/);
  return match ? `${match[1]}.mjs:${match[2]}:${match[3]}` : "line unavailable";
}

async function runCheck() {
  assertCheck(Boolean(target), "RPM_CRM_TEST_DATABASE_URL must be set", true);
  assertCheck(Boolean(production), "Production endpoint is needed for the safety comparison", true);
  const { test: testEndpoint } = validateMigrationEndpoints(target, production);
  stage = "migration file and transaction boundary";
  const sql = await readFile(migration, "utf8");
  const body = sql.trim().match(/^BEGIN;\s*([\s\S]+)\s*COMMIT;$/)?.[1];
  assertCheck(Boolean(body), "Migration must contain exactly one outer BEGIN/COMMIT transaction", true);
  migrationBody = body;
  migrationStartLine = sql.slice(0, sql.indexOf(body)).split("\n").length;

  // Parse URL sslmode only to reject insecure modes, then configure TLS explicitly.
  // This avoids pg-connection-string's legacy-mode warning while retaining certificate
  // and hostname verification. Channel binding is explicitly required by node-postgres.
  const connectionUrl = new URL(testEndpoint.url);
  connectionUrl.searchParams.delete("sslmode");
  connectionUrl.searchParams.delete("channel_binding");
  const db = new pg.Client({
    connectionString: connectionUrl.href,
    ssl: { rejectUnauthorized: true },
    channel_binding: "require",
    connectionTimeoutMillis: 10000
  });
  const query = async (statement, ...parameters) => {
    try { return await db.query(statement, ...parameters); }
    catch (error) {
      const caller = new Error().stack?.split("\n").slice(2).join("\n");
      if (caller) error.stack = `${error.name}: ${error.message}\n${caller}`;
      throw error;
    }
  };
  try {
    stage = "connect to isolated test endpoint";
    await db.connect();
    await query("BEGIN");
    await query("SET LOCAL lock_timeout = '5s'");
    await query("SET LOCAL statement_timeout = '30s'");
    stage = "fresh schema-only branch precondition";
    const { rows: [database] } = await query(`SELECT
      EXISTS (SELECT 1 FROM rpm_users) AS has_users,
      EXISTS (SELECT 1 FROM rpm_crm_clients) AS has_clients,
      EXISTS (SELECT 1 FROM rpm_cases) AS has_cases,
      EXISTS (SELECT 1 FROM rpm_workspace_events) AS has_events,
      to_regclass('rpm_crm_payments') IS NOT NULL AS migrated`);
    for (const [name, value] of Object.entries(database)) {
      assertCheck(value, `Fresh schema-only precondition: ${name} must be false`, false);
    }

    stage = "first PostgreSQL migration application";
    await query(body);
    stage = "second PostgreSQL migration application (idempotency)";
    await query(body);

    stage = "PostgreSQL schema: expected tables and column types";
    const { rows: columns } = await query(`SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns WHERE table_schema = current_schema()
        AND (table_name LIKE 'rpm_crm_%' OR table_name IN ('rpm_cases','rpm_workspace_events'))
      ORDER BY table_name, ordinal_position`);
    const columnTypes = new Map(columns.map(row => [`${row.table_name}.${row.column_name}`, row.data_type]));
    const expectedTypes = {
      "rpm_crm_clients.id": "uuid", "rpm_crm_clients.user_id": "bigint",
      "rpm_cases.id": "text", "rpm_cases.user_id": "bigint", "rpm_cases.crm_client_id": "uuid",
      "rpm_workspace_events.id": "uuid", "rpm_workspace_events.user_id": "bigint",
      "rpm_workspace_events.starts_at": "timestamp with time zone",
      "rpm_workspace_events.crm_client_id": "uuid",
      "rpm_crm_activity.id": "bigint", "rpm_crm_activity.user_id": "bigint",
      "rpm_crm_documents.id": "uuid", "rpm_crm_documents.user_id": "bigint",
      "rpm_crm_services.id": "uuid", "rpm_crm_services.user_id": "bigint",
      "rpm_crm_services.amount": "bigint", "rpm_crm_payments.user_id": "bigint",
      "rpm_crm_payments.service_id": "uuid", "rpm_crm_payments.id": "uuid",
      "rpm_crm_payments.amount": "bigint"
    };
    for (const [column, expected] of Object.entries(expectedTypes)) {
      assertCheck(columnTypes.get(column) ?? "<missing>", `Column ${column} must exist with type ${expected}`, expected);
    }
    for (const table of ["rpm_crm_activity", "rpm_crm_documents", "rpm_crm_services", "rpm_crm_payments"]) {
      assertCheck(columnTypes.has(`${table}.id`) || table === "rpm_crm_payments", `Table ${table} must exist`, true);
    }

    stage = "PostgreSQL schema: foreign keys, unique constraints and checks";
    const { rows: constraints } = await query(`SELECT conrelid::regclass::text AS table_name, conname, contype,
      pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace = current_schema()::regnamespace`);
    const constraintSet = new Set(constraints.map(row => `${row.table_name}.${row.conname}`));
    for (const name of ["rpm_cases.rpm_cases_crm_client_fk", "rpm_workspace_events.rpm_workspace_events_crm_client_fk"]) {
      const matching = constraintSet.has(name);
      assertCheck(matching, `Required ownership/relationship constraint ${name} must exist`, true);
    }
    for (const [label, fragment] of [["services to same-owner clients", "foreign key (user_id, client_id)"],
      ["payments to same-owner services", "foreign key (user_id, service_id)"]]) {
      const matching = constraints.some(row => row.contype === "f" && row.definition.toLowerCase().includes(fragment));
      assertCheck(matching, `Required foreign key ${label} must exist`, true);
    }
    const definitions = constraints.map(row => row.definition.toLowerCase());
    for (const fragment of ["amount > 0", "due_on >= provided_on", "crm_priority", "crm_status"]) {
      assertCheck(definitions.some(definition => definition.includes(fragment)), `Required validation constraint containing '${fragment}' must exist`, true);
    }

    stage = "PostgreSQL schema: indexes";
    const { rows: indexRows } = await query(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()`);
    const indexes = new Set(indexRows.map(row => row.indexname));
    for (const name of ["rpm_crm_clients_owner_id_idx", "rpm_cases_crm_client_idx", "rpm_crm_activity_client_idx",
      "rpm_crm_services_client_idx", "rpm_crm_payments_service_idx", "rpm_crm_tasks_idx", "rpm_crm_documents_owner_idx"]) {
      assertCheck(indexes.has(name), `Required index ${name} must exist`, true);
    }
    const clientOwnerIndex = indexRows.find(row => row.indexname === "rpm_crm_clients_owner_id_idx");
    assertCheck(Boolean(clientOwnerIndex?.indexdef.match(/^CREATE UNIQUE INDEX\b/i)),
      "Client ownership index must be unique for the composite foreign keys", true);
    for (const name of ["rpm_crm_clients_user_id_fkey", "rpm_crm_activity_user_id_fkey", "rpm_crm_documents_user_id_fkey",
      "rpm_crm_services_user_id_fkey"]) {
      const found = constraints.some(row => row.conname === name && row.contype === "f");
      assertCheck(found, `Owner foreign key ${name} must exist`, true);
    }

    stage = "repeat application integrity";
    const { rows: [counts] } = await query(`SELECT
      (SELECT count(*)::int FROM pg_constraint WHERE connamespace=current_schema()::regnamespace AND conname LIKE '%crm%') AS constraints,
      (SELECT count(*)::int FROM pg_indexes WHERE schemaname=current_schema() AND indexname LIKE 'rpm_crm_%') AS indexes`);
    assertCheck(counts.constraints >= 8, "Repeated migration must retain required constraints without dropping them", true);
    assertCheck(counts.indexes >= 6, "Repeated migration must retain required CRM indexes without dropping them", true);
    await query("ROLLBACK");
    console.log("Migration 012 passed twice on the isolated PostgreSQL endpoint; all changes rolled back.");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.end().catch(() => {});
  }
}

try {
  await runCheck();
} catch (error) {
  console.error(`Migration check failed at stage: ${stage} (${error.code || error.name || "Error"}).`);
  console.error(`${lineOf(error)}: ${error.message}`);
  if (error.position) console.error(`PostgreSQL statement position: ${error.position}`);
  process.exitCode = 1;
}
