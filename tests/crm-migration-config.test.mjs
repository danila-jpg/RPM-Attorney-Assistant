import assert from "node:assert/strict";
import test from "node:test";
import { parsePostgresEndpoint, validateMigrationEndpoints } from "../scripts/crm-migration-config.mjs";

const testDirect = "postgresql://test_role:fake_test_password@ep-crm-test-123456.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
const productionDirect = "postgresql://prod_role:fake_prod_password@ep-crm-prod-654321.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

test("isolated direct Neon endpoint passes migration configuration", () => {
  const result = validateMigrationEndpoints(testDirect, productionDirect);
  assert.equal(typeof result.test.isPooled, "boolean");
  assert.equal(result.test.isPooled, false);
  assert.equal(result.test.host, "ep-crm-test-123456.us-east-1.aws.neon.tech");
});

test("pooled Neon test endpoint is rejected with accurate expected/actual values", () => {
  const pooled = testDirect.replace("ep-crm-test-123456.", "ep-crm-test-123456-pooler.");
  assert.throws(() => validateMigrationEndpoints(pooled, productionDirect), error => {
    assert.equal(error.code, "ERR_ASSERTION");
    assert.match(error.message, /direct \(non-pooled\)/);
    assert.match(error.message, /expected: false \(type boolean\)/);
    assert.match(error.message, /actual:\s+true \(type boolean\)/);
    return true;
  });
});

test("pooled production and direct test URLs for the same Neon branch still count as the same endpoint", () => {
  const pooledProduction = productionDirect.replace("ep-crm-prod-654321.", "ep-crm-test-123456-pooler.");
  assert.throws(() => validateMigrationEndpoints(testDirect, pooledProduction), /different branch endpoints/);
});

test("insecure TLS modes remain rejected", () => {
  const insecure = testDirect.replace("sslmode=require", "sslmode=disable");
  assert.throws(() => parsePostgresEndpoint(insecure, "Test URL"), /TLS-only sslmode/);
});
