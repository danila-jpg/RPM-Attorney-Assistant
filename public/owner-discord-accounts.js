import { element } from "./workspace-common.js";

const panel = document.getElementById("discordIntegration");
const tabs = [...panel.querySelectorAll("[data-discord-tab]")];
const panes = [...panel.querySelectorAll("[data-discord-pane]")];
const output = key => panel.querySelector('[data-discord-value="' + key + '"]');
const form = key => panel.querySelector('[data-discord-form="' + key + '"]');
const url = "/api/owner/discord-account";
const statusNames = { pending:"В очереди",sending:"Отправляются",sent:"Отправлено",failed:"Ошибки доставки",cancelled:"Отменено" };
let data;
let loading = false;

async function request(path = "",body) {
  const response = await fetch(url + path,body ? {
    method:"PUT",headers:{ "Content-Type":"application/json" },body:JSON.stringify(body)
  } : { cache:"no-store" });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "Запрос не выполнен (" + response.status + ").");
  }
  if (response.status === 200) return response.json();
}

function list(key,items) {
  output(key).replaceChildren(...(items.length ? items : ["Данных пока нет."]).map(item => element("li",item)));
}
function facts(key,items) {
  output(key).replaceChildren(...items.map(([label,value]) => {
    const pair = element("div");
    pair.append(element("dt",label),element("dd",String(value)));
    return pair;
  }));
}
const datetime = value => value ? new Date(value).toLocaleString("ru-RU") : "—";
const onOff = value => value ? "Включено" : "Выключено";
const notifications = form("notifications");
const changeTemplate = () => {
  notifications.elements.template.value = data.config.templates[notifications.elements.kind.value] || "";
};
async function load() {
  if (loading) return;
  loading = true;
  try {
    data = await request();
    const counts = Object.fromEntries(data.queue.map(row => [row.status,row.count]));
    facts("overview",[["Подключено покупателей",data.stats.linked],["Активных подписок",data.stats.active],
      ["Уведомлений отправлено",counts.sent || 0],["Ошибок доставки",counts.failed || 0],
      ["В очереди",(counts.pending || 0) + (counts.sending || 0)],["Последняя синхронизация ролей",datetime(data.stats.last_sync)]]);
    facts("oauth",[["Вход и привязка",onOff(data.oauth.enabled)],["Личные уведомления",onOff(data.oauth.dm)],
      ["Роли",onOff(data.oauth.roles)],["Redirect URI",data.oauth.redirect]]);
    list("accounts",data.accounts.map(row => [row.username,row.display_name,datetime(row.linked_at),
      row.partner_id && "Партнёр " + row.partner_id].filter(Boolean).join(" · ")));
    list("roles",data.grants.map(row => row.label + " · " + row.count));
    list("queue",Object.entries(statusNames).map(([key,label]) => label + " · " + (counts[key] || 0)));
    list("commands",Object.entries(data.commands).map(([key,label]) => "/" + key + " · " + label));
    list("log",data.logs.map(row => [datetime(row.happened_at),row.action,row.result].join(" · ")));
    for (const input of form("roles").querySelectorAll("input")) {
      input.value = data.config.roles[input.name] || "";
      input.placeholder = data.roleConfig[input.name] || "";
    }
    const kind = notifications.elements.kind.value;
    notifications.elements.reminders.value = data.config.reminders.map(seconds => seconds / 60).join(", ");
    notifications.elements.kind.replaceChildren(...Object.entries(data.templates).map(([key,label]) => new Option(label,key)));
    if (kind) notifications.elements.kind.value = kind;
    changeTemplate();
  } catch (error) { output("feedback").textContent = error.message; }
  finally { loading = false; }
}
notifications.elements.kind.addEventListener("change",changeTemplate);
for (const tab of tabs) tab.addEventListener("click",() => {
  for (const button of tabs) button.setAttribute("aria-pressed",String(button === tab));
  for (const pane of panes) pane.hidden = pane.dataset.discordPane !== tab.dataset.discordTab;
});
for (const key of ["roles","notifications","partner"]) form(key).addEventListener("submit",async event => {
  event.preventDefault();
  if (!data || loading) return;
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (key === "partner") await request("/partner",{ username:fields.username,partnerId:fields.partnerId.trim() || null });
    else {
      const { reminders,roles,templates } = data.config;
      const settings = { reminders,roles,templates:{ ...templates } };
      if (key === "roles") settings.roles = Object.fromEntries(Object.entries(fields).filter(([,value]) => value));
      else {
        settings.reminders = fields.reminders.trim() ? fields.reminders.split(",").map(value => Number(value.trim()) * 60) : [];
        if (fields.template.trim()) settings.templates[fields.kind] = fields.template.trim();
        else delete settings.templates[fields.kind];
      }
      await request("/settings",settings);
    }
    await load();
    output("feedback").textContent = "Настройки сохранены.";
  } catch (error) { output("feedback").textContent = error.message; }
  finally { button.disabled = false; }
});
document.addEventListener("owner-section",event => { if (event.detail === "discordIntegration") void load(); });
if (location.hash === "#discordIntegration") void load();
