import {test} from "node:test";
import assert from "node:assert/strict";
import {completeGemini} from "../gemini-completion.js";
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
