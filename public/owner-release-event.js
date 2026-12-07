import { showCelebration } from "/release-celebration.js";

const endpoint = "/api/owner/release-event";
const form = document.getElementById("releaseEventForm");
const status = document.getElementById("releaseEventStatus");
const stats = document.getElementById("releaseEventStats");
const publish = document.getElementById("releaseEventPublish");
const query = document.getElementById("releaseRewardLookup");

async function api(path = "", method = "GET", data) {
  const res = await fetch(endpoint + path, {
    method,
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {})
  });
  if (res.status === 204) return null;
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.error || (res.status === 404 ? "Награда не найдена." : "Не удалось выполнить запрос."));
  return result;
}

function read() {
  const fields = form.elements;
  return {
    version: fields.version.value,
    release_at: new Date(fields.releaseAt.value).toISOString(),
    greeting: fields.greeting.value,
    animation_seconds: Number(fields.animation.value),
    enabled: fields.enabled.checked
  };
}

async function load() {
  const { event, version } = await api();
  const fields = form.elements;
  fields.version.value = event?.version || version;
  const date = new Date(event?.release_at || Date.now());
  fields.releaseAt.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  fields.greeting.value = event?.greeting || "Сегодня начинается новая глава истории нашего проекта.";
  fields.animation.value = event?.animation_seconds ?? 5;
  fields.enabled.checked = event?.enabled ?? false;
  fields.enabled.disabled = !event?.published_at;
  fields.version.readOnly = fields.releaseAt.readOnly = Boolean(event?.published_at);
  publish.disabled = !event || Boolean(event.published_at);
  stats.textContent = event ? [
    "Право на Beta Tester: " + event.eligible, "Наград выдано: " + event.issued,
    "Поздравление открыли: " + event.shown, event.published_at ? "Получателей уведомления: " + event.recipient_count : "Черновик"
  ].join(" · ") : "Сохраните настройки, чтобы создать событие.";
}

async function run(action) {
  try { await action(); } catch (error) { status.textContent = error.message; }
}

form.addEventListener("submit", e => {
  e.preventDefault();
  run(async () => {
    await api("", "PUT", read());
    await load();
    status.textContent = "Настройки сохранены.";
  });
});
document.getElementById("releaseEventPreview").addEventListener("click", () => {
  if (!form.reportValidity()) return;
  showCelebration({
    event: read(), rpName: "Алекс Морган",
    reward: { reward_id: "00000000-0000-0000-0000-000000000000" }
  }, true);
});
publish.addEventListener("click", () => run(async () => {
  const revision = document.getElementById("releaseVerifiedRevision").value.trim();
  if (!/^[a-f\d]{40}$/u.test(revision)) throw new Error("Введите X-RPM-Revision из проверенного развёртывания.");
  publish.disabled = true;
  try {
    const result = await api("/publish", "POST", { revision });
    status.textContent = "Событие опубликовано. Получателей: " + result.recipient_count;
    await load();
  } catch (error) { publish.disabled = false; throw error; }
}));
query.addEventListener("submit", e => {
  e.preventDefault();
  run(async () => {
    const reward = await api("/reward/" + encodeURIComponent(query.elements.rewardId.value.trim()));
    status.textContent = "Награда подтверждена · v" + reward.version + " · " +
      new Date(reward.eligible_since).toLocaleDateString("ru-RU") +
      (reward.rpName ? " · " + reward.rpName : "");
  });
});
run(load);
