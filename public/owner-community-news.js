const section = document.querySelector("#communityNews");
const integration = document.querySelector("#discordIntegration");
const endpoint = "/api/owner/community-news";
const find = (root,name) => root.querySelector('[data-news="' + name + '"]');
const form = section.querySelector("form");
const fields = form.elements;
const preview = find(section,"preview");
const feedback = find(section,"feedback");
const status = find(integration,"status");
const editors = find(integration,"editors");
const buttons = [...section.querySelectorAll("button"),...integration.querySelectorAll("button")];
let rows = [];
let current;
let id = crypto.randomUUID();
let paused = false;

async function request(path = "",method = "GET",body) {
  const options = { method };
  if (method !== "GET") {
    options.headers = { "Content-Type":"application/json" };
    options.body = JSON.stringify(body || {});
  }
  const response = await fetch(endpoint + path,options);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || (response.status === 409
      ? "Конфликт или действие недоступно. Проверьте текущее состояние."
      : "Запрос не выполнен (" + response.status + ")."));
  }
  return response.status === 204 ? undefined : response.json();
}

function select(row) {
  current = row;
  id = row?.id || crypto.randomUUID();
  fields.title.value = row?.title || "";
  fields.body.value = row?.body || "";
  fields.category.value = row?.category || "update";
  fields.version.value = row?.version || "";
  fields.images.value = (row?.images || []).join("\n");
  fields.site.checked = row?.on_site ?? true;
  fields.discord.checked = row?.on_discord ?? false;
  fields.notice.checked = false;
  const readOnly = row?.origin === "discord";
  const historyMatch = row?.origin === "history" && Boolean(row.source_message_id);
  for (const name of ["title","body","category","version","images","site","discord"]) fields[name].disabled = readOnly;
  fields.notice.disabled = Boolean(row && (row.notice_sent_at || row.origin !== "site"));
  find(section,"draft").disabled = readOnly || (row && row.state !== "draft");
  find(section,"publish").disabled = readOnly || historyMatch;
  find(section,"archive").disabled = !row || row.state === "archived";
  find(section,"history").disabled = !row;
  find(section,"items").value = row?.id || "";
  preview.replaceChildren();
}

function payload() {
  return {
    title:fields.title.value,body:fields.body.value,category:fields.category.value,version:fields.version.value.trim(),
    images:fields.images.value.split("\n").map(line => line.trim()).filter(Boolean),
    site:fields.site.checked,discord:fields.discord.checked,notice:fields.notice.checked,
    versionAt:current ? String(current.revision) : null
  };
}

async function loadNews(selectedId = current?.id) {
  const data = await request();
  rows = data.rows;
  const list = find(section,"items");
  const states = { draft:"Черновик",published:"Опубликовано",archived:"Архив" };
  const origins = { site:"Сайт",discord:"Discord",command:"Discord /news",history:"История релизов" };
  const sync = { pending:"В очереди",synced:"Синхронизировано",failed:"Ошибка" };
  list.replaceChildren(new Option("Новая новость",""),...rows.map(row => new Option([
    row.title,states[row.state],origins[row.origin],sync[row.sync_status],row.error_code
  ].filter(Boolean).join(" · "),row.id)));
  fields.category.replaceChildren(...Object.entries(data.categories).map(([key,[label]]) => new Option(label,key)));
  select(rows.find(row => row.id === selectedId));
  updateDiscordLink();
}

function updateDiscordLink() {
  const link = find(section,"message");
  link.hidden = !current?.message_id;
  if (current?.message_id) link.href = "https://discord.com/channels/" +
    [current.message_guild,current.message_channel,current.message_id].map(encodeURIComponent).join("/");
  else link.removeAttribute("href");
}

async function loadDiscord() {
  const result = await request("/discord");
  paused = result.paused;
  status.textContent = [
    result.enabled ? (result.ready ? "Бот подключён" : "Бот недоступен") : "Синхронизация отключена",
    result.guild && "Сервер " + result.guild, result.channel && "Канал #" + result.channel,
    result.content ? "Доступен импорт сообщений" : "Публикация из Discord через /news при подключённом боте",
    result.last_sync && "Последняя синхронизация " + new Date(result.last_sync).toLocaleString("ru"),
    "Синхронизировано " + result.synced,"Ошибок " + result.errors,"В очереди " + result.pending,
    result.error
  ].filter(Boolean).join(" · ");
  editors.value = result.editors.join("\n");
  find(integration,"toggle").textContent = paused ? "Включить интеграцию" : "Отключить интеграцию";
  find(integration,"test").disabled = !result.enabled || !result.testConfigured || !result.ready;
  find(integration,"import").disabled = !result.enabled || !result.content;
  find(integration,"import").textContent = "Импортировать историю (" + result.historyCount + ")";
}

let busy = false;
function action(button, handler, output = feedback) {
  button.addEventListener("click",async () => {
    if (busy) return;
    busy = true;
    const available = buttons.filter(value => !value.disabled);
    for (const value of available) value.setAttribute("aria-busy","true");
    output.textContent = "";
    try {
      await handler();
      output.textContent ||= "Готово.";
    } catch (error) {
      output.textContent = error.message;
    } finally {
      busy = false;
      for (const value of available) value.removeAttribute("aria-busy");
    }
  });
}
form.addEventListener("submit",event => event.preventDefault());
find(section,"items").addEventListener("change",event => {
  select(rows.find(row => row.id === event.target.value));
  updateDiscordLink();
});
action(find(section,"open-preview"),async () => {
  preview.innerHTML = (await request("/preview","POST",payload())).html;
});
for (const [button,state] of Object.entries({ draft:"draft",publish:"published",archive:"archived" })) {
  action(find(section,button),async () => {
    const data = payload();
    if (state === "published" && data.notice && !confirm("Отправить личное уведомление всем покупателям?")) return;
    await request("/items/" + id,"PUT",{ ...data,state });
    await loadNews(id);
    await loadDiscord();
  });
}
action(find(section,"history"),async () => {
  const history = await request("/" + id + "/revisions");
  const list = document.createElement("ul");
  for (const entry of history) {
    const item = document.createElement("li");
    item.textContent = new Date(entry.created_at).toLocaleString("ru") + " · " + entry.action + " · " + entry.snapshot.title;
    list.append(item);
  }
  preview.replaceChildren(list);
});
const integrationFeedback = find(integration,"feedback");
for (const [button,path] of Object.entries({ check:"check",test:"test",retry:"retry",import:"history" })) {
  action(find(integration,button),async () => {
    if (button === "import" && !confirm("Поставить подтверждённые релизы в очередь сверки и публикации в канале новостей?")) return;
    const result = await request("/discord/" + path,"POST");
    await loadDiscord();
    if (typeof result?.queued === "number") integrationFeedback.textContent = "В очереди новых задач " + result.queued;
    if (button === "check") integrationFeedback.textContent = result.ready ? "Сервер и канал доступны." : "Бот сейчас не подключён.";
    if (button === "test") integrationFeedback.textContent = "Сообщение отправлено в тестовый канал.";
  },integrationFeedback);
}
for (const button of ["editors-save","toggle"]) {
  action(find(integration,button),async () => {
    await request("/discord/settings","PUT",{
      enabled:button === "toggle" ? paused : !paused,
      editors:editors.value.split(/\s+/u).filter(Boolean)
    });
    await loadDiscord();
  },integrationFeedback);
}
action(find(section,"refresh"),async () => {
  await loadNews();
  await loadDiscord();
});
const openedSections = new Set();
function loadSection(name) {
  if (openedSections.has(name)) return;
  const loader = name === "communityNews" ? loadNews : name === "discordIntegration" ? loadDiscord : null;
  if (!loader) return;
  openedSections.add(name);
  loader().catch(error => {
    openedSections.delete(name);
    (name === "communityNews" ? feedback : integrationFeedback).textContent = error.message;
  });
}
document.addEventListener("owner-section",event => loadSection(event.detail));
loadSection(location.hash.slice(1));
