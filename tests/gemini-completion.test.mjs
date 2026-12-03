import {test} from "node:test";
import assert from "node:assert/strict";
import {APIConnectionTimeoutError, APIError} from "openai";
import {completeGemini, geminiFailure} from "../gemini-completion.js";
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
