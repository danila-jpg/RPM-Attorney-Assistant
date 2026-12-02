import assert from "node:assert/strict";
import "dotenv/config";
import OpenAI from "openai";
import { legislativeModelAction } from "../legislative-assistant.js";

const apiKey = process.env.GEMINI_API_KEY;
assert.ok(apiKey, "Gemini credential is unavailable");
const provider = new OpenAI({ apiKey, baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", timeout: 35000, maxRetries: 0 });
const client = { chat: { completions: { async create(...args) {
  try {
    if (process.env.RPM_LEGISLATIVE_NATIVE_TEST === "1") {
      const { model, messages, max_tokens } = args[0];
      const request = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: messages[0].content }] },
          contents: [{ role: "user", parts: [{ text: messages[1].content }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: max_tokens, temperature: 0.1 } }),
        signal: AbortSignal.timeout(35000)
      });
      if (!request.ok) throw Object.assign(new Error("Native Gemini HTTP error"), { status: request.status });
      const native = await request.json();
      console.log("Gemini native response", native.modelVersion, native.candidates?.[0]?.finishReason);
      return { choices: [{ message: { content: native.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text).join("") } }] };
    }
    const result = await provider.chat.completions.create(...args);
    console.log("Gemini response", result.model, result.choices?.[0]?.finish_reason, typeof result.choices?.[0]?.message?.content);
    return result;
  } catch (error) {
    console.log("Gemini error", error.name, error.status, error.code);
    throw error;
  }
} } } };
const getSources = async () => [
  { kind: "IC", applicable: true, reference: "Демонстрационная конституция RPM SOUTH, глава I, статья 4",
    text: "Губернатор вправе устанавливать порядок передачи письменных обращений в пределах компетенции правительства." },
  { kind: "IC", applicable: true, reference: "Демонстрационный кодекс процедур, глава II, статья 1",
    text: "Орган регистрирует каждое письменное обращение. Срок ответа — 24 часа." },
  { kind: "OOC", applicable: true, reference: "Демонстрационные правила проекта, пункт 3.4",
    text: "Игровое событие для проверки обращений длится не более 60 минут." }
];
const run = (mode, text, before = "") => legislativeModelAction({
  client, model: process.env.RPM_LEGISLATIVE_TEST_MODEL || process.env.OPENAI_MODEL || "gemini-3.1-flash-lite", mode, text, before,
  request: "Демонстрационные материалы. Дословно указывай точные ссылки и фрагменты.", ids: [], getSources
});
const first = "Глава I. Обращения\nСтатья 1. Орган не регистрирует письменные обращения. Срок ответа — 72 часа.";
const second = "Глава I. Событие\nСтатья 1. Игровое событие для проверки обращений длится 120 минут.";
const cases = [
  ["IC contradiction", "legislative_analysis", first, "", response =>
    response.findings.some(item => item.citations.some(source => source.kind === "IC"))],
  ["OOC conflict", "legislative_analysis", second, "", response =>
    response.findings.some(item => item.citations.some(source => source.kind === "OOC"))],
  ["revision explanation", "legislative_compare", second, second.replace("120", "60"), response =>
    response.changes.some(change => change.status === "changed") && response.findings.length > 0],
  ["draft and repeated check", "legislative_draft",
    "Установить простой порядок передачи уже зарегистрированных письменных обращений между подразделениями правительства с журналом передачи.", "",
    response => Boolean(response.draft?.verification) && !response.draft.verification.limits.some(item => item.includes("Сервис ИИ не вернул"))],
  ["grounded initiative", "legislative_initiatives",
    "В демонстрационном кодексе определена регистрация обращений, но отсутствует процедура передачи между подразделениями.", "",
    response => response.initiatives.length > 0]
];
const selected = process.argv[2] ? cases.filter(([label]) => label === process.argv[2]) : cases;
assert.ok(selected.length, "Unknown Gemini scenario");
let passed = 0;
for (const [label, mode, text, before, verify] of selected) {
  const response = await run(mode, text, before);
  const success = verify(response);
  console.log((success ? "PASS" : "FAIL") + " " + label);
  if (success) passed++;
}
assert.equal(passed, selected.length, "Gemini demonstration acceptance");
