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

test("expanded role library preserves supplied commands and both variants", () => {
  const expected = {
    "present-identity":"/do Удостоверение находится в раскрытом виде.",
    "visit-purpose":"/mee продолжает взглядом осматривать человека перед собой",
    "keep-order":"/mee осмотрел человека напротив и приготовился к худшему исходу",
    "apply-force":"/mee применяет предусмотренное правилами сервера игровое действие",
    "quick-grab":"/mee берет человека в захват",
    "passport-issue":"/pass give",
    "passport-change":"/pass changepass",
    "billboard":"/billboard",
    "parole-issue":"/do Документ протянут человеку в КПЗ, на нём лежит чёрная гелевая ручка"
  };
  for (const [id,line] of Object.entries(expected)) {
    const doc = documents.find(item => item.id === "municipality-rp-" + id);
    const text = parseGovernmentCommands(documentDisplayText(doc),{allLines:true});
    assert.ok(text.male.includes(line),id);
    assert.ok(text.female.every(line => line.trim()),id);
    assert.equal(text.female.length,text.male.length,id);
  }
  const passport = documents.find(item => item.id === "municipality-rp-passport-issue");
  assert.match(passport.fullText,/^Роли: Секретари, Председатели, Адвокаты/mu);
  assert.ok(parseGovernmentCommands(passport.fullText,{allLines:true}).female.some(line => line.startsWith("/n ПРАВИЛА:")));
});
