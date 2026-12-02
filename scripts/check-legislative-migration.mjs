import assert from "node:assert/strict";
import pg from "pg";
import { validateMigrationEndpoints } from "./crm-migration-config.mjs";
import { migrateWorkspace } from "../workspace-migrations.js";
import { indexSource } from "../legislative-catalog.js";

const { test } = validateMigrationEndpoints(process.env.RPM_LEGISLATIVE_BRANCH_URL, process.env.RPM_PRODUCTION_REFERENCE_URL);
const pool = new pg.Pool({ connectionString: test.url.toString(), connectionTimeoutMillis: 15000 });
try {
  await migrateWorkspace(pool);
  await migrateWorkspace(pool);
  const { rows } = await pool.query("SELECT * FROM rpm_legislative_sources ORDER BY kind,source_id");
  assert.equal(rows.filter(row => row.kind === "OOC").length, 5);
  assert.equal(indexSource(rows.find(row => row.source_id === "state-organizations")).length, 50);
  const { rows: [tables] } = await pool.query(`SELECT count(*)::int AS count FROM information_schema.tables
    WHERE table_name IN ('rpm_legislative_access','rpm_legislative_drafts','rpm_legislative_draft_history','rpm_legislative_comments','rpm_legislative_saved_initiatives')`);
  assert.equal(tables.count, 5);
  const { rows: [judicial] } = await pool.query("SELECT status,metadata FROM rpm_legislative_sources WHERE sha256=$1",
    ["740b862a936626920f99e9dc118c9b20db4ce5c2b75d3d9323ec2e32475c7dad"]);
  assert.equal(judicial.status, "pending");
  assert.equal(judicial.metadata.effective, null);
  console.log("Neon: migration idempotent on an isolated direct endpoint; all sources and workspace tables verified.");
} finally {
  await pool.end();
}
