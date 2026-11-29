import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { documentDisplayText } from "../documents.js";
import { parseGovernmentCommands } from "../public/government-templates.js";

const { documents } = JSON.parse(readFileSync(new URL("../laws.json", import.meta.url)));

test("bundled parole and identity templates keep three original commands in each variant", () => {
  for (const [id, male, female] of [
    ["municipality-parole-rp", "вынул из ящика", "вынула из ящика"],
    ["municipality-id", "продемонстрировал его", "продемонстрировала его"]
  ]) {
    const text = documentDisplayText(documents.find(doc => doc.id === id));
    const original = text.split(/\r\n|\n|\r/u).filter(line => /^\/(me|do)\s/u.test(line));
    const parsed = parseGovernmentCommands(text);
    assert.deepEqual(parsed.male, original.slice(0,3));
    assert.deepEqual(parsed.female, original.slice(3,6));
    assert.ok(parsed.male[0].includes(male));
    assert.ok(parsed.female[0].includes(female));
    for (const newline of ["\n","\r"]) assert.deepEqual(parseGovernmentCommands(text.replace(/\r\n/gu,newline)),parsed);
  }
  assert.deepEqual(parseGovernmentCommands(""),{ male:[], female:[] });
});
