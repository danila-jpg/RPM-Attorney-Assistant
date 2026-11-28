import assert from "node:assert/strict";

export function parsePostgresEndpoint(value, label) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error(`${label}: expected a valid PostgreSQL URL; actual value is invalid (credentials hidden).`); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname ||
      [...url.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key))) {
    throw new Error(`${label}: expected PostgreSQL URL with only sslmode/channel_binding options; actual URL has unsupported format/options (credentials hidden).`);
  }
  const sslmode = url.searchParams.get("sslmode")?.toLowerCase();
  if (sslmode && !["require", "verify-ca", "verify-full"].includes(sslmode)) {
    throw new Error(`${label}: expected TLS-only sslmode (require, verify-ca, verify-full); actual sslmode=${sslmode}.`);
  }
  const isPooled = /-pooler\./i.test(url.hostname);
  return { url, isPooled, host: url.hostname.replace(/-pooler(?=\.)/i, "") };
}

function assertConfig(actual, expected, description) {
  try { assert.equal(actual, expected, description); }
  catch (error) {
    error.message = `${description}\n  expected: ${JSON.stringify(expected)} (type ${typeof expected})\n  actual:   ${JSON.stringify(actual)} (type ${typeof actual})`;
    throw error;
  }
}

export function validateMigrationEndpoints(testValue, productionValue) {
  const test = parsePostgresEndpoint(testValue, "Test URL");
  const production = parsePostgresEndpoint(productionValue, "Production URL");
  assertConfig(test.host === production.host, false, "Test and production must use different branch endpoints");
  assertConfig(test.isPooled, false, "Use the direct (non-pooled) test endpoint");
  return { test, production };
}
