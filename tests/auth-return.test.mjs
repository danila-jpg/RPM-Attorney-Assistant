import assert from "node:assert/strict";
import test from "node:test";
import { normalizeAuthReturnPath } from "../public/auth-return.js";

test("owner return paths retain app query parameters and fragments", () => {
  assert.equal(normalizeAuthReturnPath("/?tab=dashboard", true), "/?tab=dashboard");
  assert.equal(normalizeAuthReturnPath("/?tab=admin#profile", true), "/?tab=admin#profile");
  assert.equal(normalizeAuthReturnPath("/owner#overview", true), "/owner#overview");
});

test("return paths reject external and unauthorized destinations", () => {
  for (const value of ["https://example.test/", "//example.test/", "\\\\example.test", "/api/panel/profile", "/admin-login"]) {
    assert.equal(normalizeAuthReturnPath(value, true), null, value);
  }
  assert.equal(normalizeAuthReturnPath("/owner#overview", false), null);
  assert.equal(normalizeAuthReturnPath("/not-a-page", true), null);
});
