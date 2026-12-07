import {test} from "node:test";
import assert from "node:assert/strict";
import {APIConnectionTimeoutError, APIError} from "openai";
import {completeGemini, configureGemini, geminiFailure} from "../gemini-completion.js";
test("Gemini retries transient provider failures twice and preserves the payload", async () => {
  const request = {model:"fixture",messages:[]};
  let calls = 0;
  const client = {chat:{completions:{create: async (payload, options) => {
    assert.equal(payload,request);
    assert.equal(options.maxRetries,0);
    calls++;
    throw Object.assign(new Error("provider unavailable"),{status:503});
  }}}};
  await assert.rejects(completeGemini(client,request),{message:"provider unavailable"});
  assert.equal(calls,3);
  client.chat.completions.create = async () => { calls++; throw Object.assign(new Error("quota"),{status:429}); };
  await assert.rejects(completeGemini(client,request),{message:"quota"});
  assert.equal(calls,4);
});

test("503 uses the reserve within the same deadline and the next request starts on primary", async () => {
  const attempts = [];
  const metrics = [];
  const signal = AbortSignal.timeout(5_000);
  const client = {chat:{completions:{create: async (payload, options) => {
    attempts.push(payload.model);
    assert.equal(options.signal, signal);
    if (attempts.length === 1) throw Object.assign(new Error("unavailable"), { status: 503 });
    return { choices: [{ message: { content: "ok" } }] };
  }}}};
  configureGemini(client, {
    read: async () => ({ primary: "primary", fallback: "reserve" }),
    record: metric => metrics.push(metric)
  });
  await completeGemini(client, { model: "original" }, { signal });
  await completeGemini(client, { model: "original" }, { signal });
  assert.deepEqual(attempts, ["primary", "reserve", "primary"]);
  assert.deepEqual(metrics.map(({ success, switched }) => [success, switched]), [[true, true], [true, false]]);
  for (const status of [400, 401, 403]) {
    client.chat.completions.create = async payload => {
      assert.equal(payload.model, "primary");
      throw Object.assign(new Error("rejected"), { status });
    };
    await assert.rejects(completeGemini(client, { model: "original" }, { signal }), { status });
    assert.equal(metrics.at(-1).switched, false);
  }
});

test("a missing reserve preserves the primary error and is skipped during cooldown", async () => {
  const calls = [];
  let primaryStatus = 503;
  const client = {chat:{completions:{create: async ({model}) => {
    calls.push(model);
    throw new APIError(model === "primary" ? primaryStatus : 404, undefined, "fixture", new Headers());
  }}}};
  configureGemini(client, {
    read: async () => ({primary:"primary",fallback:"reserve"}),
    record() {}
  });
  await assert.rejects(completeGemini(client, {model:"primary"}), {status:503});
  primaryStatus = 429;
  await assert.rejects(completeGemini(client, {model:"primary"}), {status:429});
  assert.deepEqual(calls, ["primary","reserve","primary"]);
});

test("Gemini status distinguishes provider failures, deadline and internal errors", () => {
  for (const [providerStatus, responseStatus] of [[429, 429], [503, 503], [504, 504], [401, 502]]) {
    const failure = geminiFailure(new APIError(providerStatus, undefined, "private details", new Headers()));
    assert.equal(failure.status, responseStatus);
    assert.equal(failure.diagnostic.providerStatus, providerStatus);
    assert.doesNotMatch(JSON.stringify(failure), /private details/);
  }
  assert.equal(geminiFailure(new APIConnectionTimeoutError()).status, 504);
  assert.equal(geminiFailure(new DOMException("Deadline", "TimeoutError")).status, 504);
  assert.equal(geminiFailure(new Error("Database failure")).status, 500);
});
