import { test } from "node:test";
import assert from "node:assert/strict";
import { createGeminiAvailability } from "../gemini-availability.js";

test("Gemini status requires a real success and shares concurrent probes", async () => {
  const statuses = { primary: 200, reserve: 200 };
  const calls = [];
  const client = { chat: { completions: { create: async ({ model }) => {
    calls.push(model);
    if (statuses[model] !== 200) throw Object.assign(new Error(), { status: statuses[model] });
    return { choices: [{ message: { content: '{"ok":true}' } }] };
  } } } };
  const read = async () => ({ primary: "primary", fallback: "reserve" });
  const availability = createGeminiAvailability(client, read);
  const [ready, shared] = await Promise.all([availability.check(), availability.check()]);
  assert.equal(ready.state, "ready");
  assert.equal(ready, shared);
  assert.ok(Date.parse(ready.lastSuccessAt));
  assert.deepEqual(calls, ["primary", "reserve"]);
  assert.equal(await availability.check(), ready);

  statuses.primary = 503;
  availability.reset();
  const fallback = await availability.check();
  assert.equal(fallback.state, "fallback");
  assert.ok(Date.parse(fallback.lastSuccessAt));

  statuses.reserve = 429;
  availability.reset();
  assert.deepEqual(await availability.check(), { state: "unstable", lastSuccessAt: fallback.lastSuccessAt });
  statuses.reserve = 503;
  availability.reset();
  assert.deepEqual(await availability.check(), { state: "offline", lastSuccessAt: fallback.lastSuccessAt });
  assert.deepEqual(await createGeminiAvailability(null, read).check(), { state: "offline", lastSuccessAt: null });
});
