import { element, request } from "./workspace-common.js";

const endpoint = "/api/owner/ai-settings";
const form = document.getElementById("geminiSettingsForm");
const { primary, fallback } = form.elements;
const save = form.querySelector('button[type="submit"]');
const check = document.getElementById("checkGemini");
const feedback = document.getElementById("geminiSettingsFeedback");
const lastCheck = document.getElementById("geminiLastCheck");
const metrics = document.getElementById("geminiMetrics");
let busy = false;
let configured = false;
let loaded = false;

async function load() {
  const data = await request(endpoint);
  configured = data.configured;
  primary.replaceChildren(...data.allowed.map(model => new Option(model, model)));
  fallback.replaceChildren(new Option("Отключена", ""), ...data.allowed.map(model => new Option(model, model)));
  primary.value = data.primary;
  fallback.value = data.fallback;
  lastCheck.textContent = data.lastCheck
    ? new Date(data.lastCheck.at).toLocaleString("ru-RU") + " · " + data.lastCheck.models
      .map(item => `${item.model} — ${item.status === 200 ? "доступна" : "ошибка " + item.status}, ${item.elapsedMs} мс`).join(" · ")
    : "Проверка подключения ещё не проводилась.";
  metrics.replaceChildren(...[
    ["Успешные запросы", data.successes], ["Ошибки", data.failures],
    ["Среднее время ответа", data.averageMs === null ? "—" : data.averageMs + " мс"],
    ["Переключения на резерв", data.switches]
  ].map(([label, value]) => {
    const item = element("div");
    item.append(element("dt", label), element("dd", String(value)));
    return item;
  }));
  loaded = true;
}

async function run(action, message = "") {
  if (busy) return;
  busy = true;
  save.disabled = check.disabled = primary.disabled = fallback.disabled = true;
  feedback.textContent = "Загрузка…";
  try {
    await action();
    await load();
    feedback.textContent = message || (configured ? "" : "Gemini не настроен на сервере.");
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    busy = false;
    primary.disabled = fallback.disabled = save.disabled = !loaded;
    check.disabled = !loaded || !configured;
  }
}

document.addEventListener("owner-section", event => {
  if (event.detail === "aiSettings") void run(async () => {});
});
form.addEventListener("submit", event => {
  event.preventDefault();
  void run(() => request(endpoint, "PUT", { primary: primary.value, fallback: fallback.value }), "Настройки сохранены.");
});
check.addEventListener("click", () => {
  void run(() => request(endpoint + "/check", "POST", {}, 18_000), "Проверка завершена.");
});
