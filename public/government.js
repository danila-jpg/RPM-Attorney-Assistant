import { byId, element, request, sourceLink } from "./workspace-common.js";
import { openCrmDraft } from "./government-crm.js";
import { favoriteControl } from "./workspace-personal.js";
import { addIcon } from "./rpm-shell.js";
import { parseGovernmentCommands } from "./government-templates.js";
import { roleplayStudio,preferredRoleplayVariant,rememberRoleplayVariant } from "./roleplay-studio.js";
import { getGovernmentLinks, governmentExternalLink } from "./government-links.js";

const navigation = byId("governmentNavigation");
const content = byId("governmentContent");
const documents = {
  charter: "charter-municipality", dress: "municipality-dress", identity: "municipality-id",
  roleplay: "municipality-parole-rp", parole: "municipality-parole", attestation: "municipality-attestation",
  lecture: "municipality-lecture"
};
const sections = [
  ["home", "Обзор", "⌂", "Поиск по материалам Мэрии и быстрый доступ к инструментам."],
  ["charter", "Устав Мэрии", "▤", "Оглавление, поиск по статьям и история редакций."],
  ["dress", "Дресс-код", "◇", "Правила одежды, аксессуаров и исключения."],
  ["identity", "Удостоверение", "▣", "Составьте RP-отыгровку предъявления удостоверения."],
  ["roleplay", "RP-отыгровки", "≡", "Команды оформления документов для УДО."],
  ["parole", "Помощник по УДО", "✓", "Тарифы, комиссия, ограничения и чек-лист оформления."],
  ["attestation", "Аттестации", "☷", "Официальные формы секретаря и председателя."],
  ["assistant", "Government AI", "⚖", "Вопросы о госслужбе с проверяемыми ссылками."],
  ["salary", "Заработные платы", "↗", "Таблица выплат и калькулятор игровых надбавок."],
  ["lecture", "AI Lecture Studio", "▤", "Учебные черновики, самостоятельная подготовка и телесуфлёр."],
  ["families", "Регистрация семей", "◇", "Официальный список семей в Discord."],
  ["links", "Полезные ссылки", "↗", "Каналы Discord и формы официальных аттестаций."],
  ["materials", "Внутренние материалы", "□", "Источники Мэрии, включая регламент лекций."]
];
const groups = [
  ["Государственная служба", ["home","charter","dress","identity"]],
  ["Рабочие инструменты", ["roleplay","parole","families","salary"]],
  ["Обучение", ["attestation","lecture"]],
  ["Справочные материалы", ["links","materials","assistant"]]
];
const icons = {home:"layout-dashboard",charter:"book",dress:"shield",identity:"user",roleplay:"message",parole:"scale",
  families:"users",salary:"briefcase",attestation:"graduation",lecture:"microphone",links:"bookmark",materials:"files",assistant:"message"};
const loaded = new Map();
const recent = new Map();
let activeVersion = 0;
let activeSection;

const node = element;
const link = (label, href, attrs = {}) => node("a", label, { href, ...attrs });
const externalLink = governmentExternalLink;
const getLinks = getGovernmentLinks;
const sectionUrl = section => "/?tab=government&section=" + section;
const panel = title => {
  const card = node("article", null, { class: "panel government-tools" });
  card.append(node("h2", title));
  return card;
};
function field(parent, caption, control) {
  const label = node("label", caption);
  control.setAttribute("aria-label", caption);
  label.append(control);
  parent.append(label);
  return control;
}
function select(items) {
  const input = node("select");
  input.append(...items.map(([value, title]) => node("option", title, { value })));
  return input;
}
function action(label, callback) {
  const button = node("button", label, { type: "button", class: "secondary" });
  button.addEventListener("click", callback);
  return button;
}
async function copy(text, status) {
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Скопировано.";
  } catch {
    status.textContent = "Буфер обмена недоступен. Выделите текст и скопируйте вручную.";
  }
}
async function documentById(id) {
  if (!loaded.has(id)) loaded.set(id, request("/api/documents/" + id).finally(() => loaded.delete(id)));
  return loaded.get(id);
}
async function materialCatalog() {
  const catalog = await request("/api/documents");
  return catalog.filter(doc => doc.organization === "Мэрия");
}
function sources(docs) {
  const list = node("ul");
  for (const doc of docs) {
    const item = node("li");
    const reference = link(doc.name, doc.id === documents.charter ? sectionUrl("charter") : sourceLink(doc.id));
    reference.addEventListener("click", () => {
      recent.delete(doc.id);
      recent.set(doc.id, doc);
    });
    item.append(reference, node("small", doc.revision || ""));
    list.append(item);
  }
  return list;
}
async function home() {
  const wrapper = node("div", null, { class: "government-tools" });
  const hero = node("section", null, { class: "gov-hero" });
  hero.append(node("h2","Рабочее пространство Мэрии"),
    node("p","Откройте нужное положение, подготовьте документы или продолжите обучение."));
  const quick = node("div",null,{class:"gov-toolbar"});
  for (const [id,label] of [["identity","Собрать удостоверение"],["parole","Рассчитать УДО"],["attestation","Аттестации"]]) {
    const item = link(label,sectionUrl(id),{class:"gov-button"});
    addIcon(item,icons[id]);
    quick.append(item);
  }
  hero.append(quick);
  const search = panel("Поиск по материалам Мэрии");
  const term = field(search, "Название, статья или фраза", node("input", null, { type: "search", maxlength: "120" }));
  const results = node("div", null, { role: "status" });
  search.append(results);
  const grid = node("div", null, { class: "government-grid" });
  grid.append(...sections.slice(1).map(([id,title,,description]) => {
    const card = link(null,sectionUrl(id),{class:"gov-tool-card"});
    const icon = node("span",null,{class:"gov-icon"});
    addIcon(icon,icons[id]);
    card.append(icon,node("h3",title),node("p",description));
    return card;
  }));
  const [docs, favorites, officialLinks] = await Promise.all([
    materialCatalog().then(catalog => Promise.all(catalog.map(doc => documentById(doc.id)))),
    request("/api/workspace/favorites").catch(() => null), getLinks().catch(() => null)
  ]);
  term.addEventListener("input", () => {
    const query = term.value.trim().toLocaleLowerCase("ru");
    results.replaceChildren();
    if (!query) return;
    const matches = docs.flatMap(doc => {
      if (doc.name.toLocaleLowerCase("ru").includes(query)) return [{ doc, title: doc.name }];
      const entries = doc.structure.filter(entry => entry.text.toLocaleLowerCase("ru").includes(query));
      if (entries.length) return entries.map(entry => ({ doc, title: doc.name + " · " + entry.title, anchor: entry.id }));
      return doc.fullText.toLocaleLowerCase("ru").includes(query) ? [{ doc, title: doc.name }] : [];
    }).slice(0, 20);
    if (!matches.length) results.textContent = "Совпадений нет.";
    else for (const { doc, title, anchor } of matches) {
      const row = node("p");
      row.append(link(title, sourceLink(doc.id, anchor)));
      results.append(row);
    }
  });
  const updates = panel("Последние материалы");
  updates.append(sources([...docs].sort((a,b) => (b.revision || "").localeCompare(a.revision || "")).slice(0, 3)));
  const activity = node("div",null,{class:"government-grid"});
  const opened = panel("Недавно открытые");
  opened.append(recent.size ? sources([...recent.values()].reverse().slice(0,4)) :
    node("p","Здесь появятся открытые в этом сеансе материалы.",{class:"gov-empty"}));
  const saved = panel("Избранные материалы");
  const items = favorites?.filter(item => docs.some(doc => item.target?.split(":")[0] === doc.id)) || [];
  for (const item of items.slice(0,5)) saved.append(link(item.title,item.href));
  if (!items.length) saved.append(node("p",favorites ? "Добавьте Устав или его положения в избранное." :
    "Не удалось загрузить избранное.",{class:"gov-empty"}));
  const official = panel("Официальные ссылки");
  for (const item of officialLinks?.filter(item => ["secretary","chair","lawyer","parole-blacklist","families"].includes(item.key)) || []) {
    official.append(externalLink(item.label,item.url));
  }
  if (!officialLinks?.length) official.append(node("p","Официальные ссылки пока недоступны.",{class:"gov-empty"}));
  activity.append(opened,saved,updates,official);
  wrapper.append(hero,search,grid,activity);
  return wrapper;
}
async function charterView() {
  const id = documents.charter;
  const [doc, favorites] = await Promise.all([documentById(id), request("/api/workspace/favorites").catch(() => [])]);
  recent.delete(id);
  recent.set(id, doc);
  const saved = new Set(favorites.map(item => item.target));
  const card = panel(doc.name);
  const status = node("p",null,{role:"status"});
  const chapters = [];
  for (const entry of doc.structure) {
    if (entry.kind === "chapter") chapters.push({ heading:entry, entries:[] });
    else chapters.at(-1)?.entries.push(entry);
  }
  const toc = node("div",null,{class:"gov-toc","aria-label":"Оглавление"});
  const reader = node("div",null,{class:"gov-reader"});
  const search = field(card,"Поиск по Уставу",node("input",null,{type:"search",maxlength:120}));
  const jump = field(card,"Перейти к статье",select([["","Выберите статью"], ...doc.structure
    .filter(e => e.kind === "article").map(e => [e.id,e.title])]));
  const entries = new Map();
  for (const { heading, entries: provisions } of chapters) {
    const chapter = node("details",null,{class:"gov-chapter"});
    chapter.append(node("summary",heading.title));
    const control = action("Глава " + heading.number,() => { chapter.open = true; chapter.scrollIntoView({block:"nearest"}); });
    toc.append(control);
    for (const entry of provisions) {
      const article = node("article",null,{class:"gov-provision",id:"gov-" + entry.id});
      const headingTag = entry.kind === "article" ? "h3" : "h4";
      const text = entry.text.startsWith(entry.title) ? entry.text.slice(entry.title.length).trimStart() : entry.text;
      article.append(node(headingTag,entry.title),node("div",text,{class:"government-source"}));
      const tools = node("div",null,{class:"gov-toolbar"});
      tools.append(action("Копировать положение",() => copy(entry.text,status)),
        favoriteControl("charter",id+":"+entry.id,status,saved.has(id+":"+entry.id)), link("Ссылка в библиотеке",sourceLink(id,entry.id)));
      article.append(tools);
      entries.set(entry.id,{article,chapter,text:entry.text});
      chapter.append(article);
    }
    reader.append(chapter);
  }
  reader.firstElementChild?.setAttribute("open","");
  jump.addEventListener("change",() => {
    const target = entries.get(jump.value);
    if (!target) return;
    if (search.value) { search.value = ""; search.dispatchEvent(new Event("input")); }
    target.chapter.open = true;
    target.article.scrollIntoView({block:"start"});
  });
  const filterStatus = node("p",null,{class:"gov-empty",role:"status"});
  filterStatus.hidden = true;
  search.addEventListener("input",() => {
    const query = search.value.trim().toLocaleLowerCase("ru");
    let matches = 0;
    for (const { article,text } of entries.values()) {
      article.hidden = !text.toLocaleLowerCase("ru").includes(query);
      if (!article.hidden) matches++;
    }
    for (const chapter of reader.children) {
      chapter.hidden = Boolean(query) && !Array.from(chapter.querySelectorAll(".gov-provision")).some(article => !article.hidden);
      if (query && !chapter.hidden) chapter.open = true;
    }
    filterStatus.hidden = matches > 0;
    filterStatus.textContent = "По этому запросу положений не найдено.";
  });
  const history = node("details",null,{class:"gov-chapter"});
  history.append(node("summary","История редакций"), doc.history.length ? sources(doc.history) :
    node("p","В библиотеке доступна одна редакция.",{class:"gov-empty"}));
  const tools = node("div",null,{class:"gov-toolbar"});
  tools.append(favoriteControl("document",id,status,saved.has(id)),link("Открыть в библиотеке",sourceLink(id)));
  card.append(node("p","Редакция · " + doc.revision),tools,status,toc,filterStatus,reader,history);
  return card;
}
async function dressCode() {
  const doc = await documentById(documents.dress);
  const card = panel(doc.name);
  const lines = doc.fullText.split(/\r?\n/);
  const categories = [
    ["Разрешённая одежда", /^(Строгие|Головных|Стандартные|Блокноты|Ношение свитеров|Кроссовок|Аксессуары)/u],
    ["Запрещённая одежда", /^(Любых питомцев|Катаны|Не строгие|Яркие рюкзаки|Разноцветные|Маски|Любой декор|Любые аксессуары|ЗАПРЕЩЕНЫ)/u],
    ["Головные уборы", /^(Головных|Стандартные|Любой декор|Маски)/u],
    ["Обувь", /^(Кроссовок|Не строгие)/u],
    ["Аксессуары", /^(Аксессуары|Любые аксессуары|Яркие рюкзаки|Разноцветные)/u],
    ["Исключения", /^Статья [23]\./u],
    ["Медицинские предметы", /^Статья 4\./u],
    ["Рабочее и нерабочее время", /^(Статья 1\.|Примечание 1\.)/u]
  ];
  const grid = node("div", null, { class: "government-grid" });
  for (const [title, pattern] of categories) {
    const group = node("details", null, { class: "panel" });
    const list = node("ul");
    list.append(...lines.filter(line => pattern.test(line)).map(line => node("li", line)));
    group.append(node("summary", title), list);
    grid.append(group);
  }
  card.append(grid, link("Оригинал дресс-кода", sourceLink(doc.id)));
  const ai = panel("Проверить одежду через ИИ");
  const outfit = field(ai,"Одежда RP-персонажа",node("textarea",null,{maxlength:1200}));
  const situation = field(ai,"Когда и где",select([["unknown","Не уточнено"],["work","Рабочее время"],["onsite","Нерабочее время в Мэрии"],["offsite","Нерабочее время вне Мэрии"]]));
  const result = node("div",null,{role:"status"});
  const check = action("Проверить",async () => {
    check.disabled = true;
    try {
      const verdict = await aiRequest("/api/workspace/government/dress-check",{outfit:outfit.value,situation:situation.value});
      result.replaceChildren(node("h3",verdict.verdict));
      if (verdict.quote) result.append(node("blockquote",verdict.quote));
      result.append(link("Источник",verdict.href));
    } catch (error) { result.textContent = error.message; }
    finally { check.disabled = false; }
  });
  ai.append(check,result);
  card.append(ai);
  return card;
}
async function aiRequest(path, body) {
  const response = await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
    signal:AbortSignal.timeout(45_000)});
  window.rpmRedirectExpiredSession?.(response);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Не удалось получить ответ.");
  return data;
}
function assistant() {
  const card = panel("RPM Government Assistant");
  const question = field(card,"Вопрос по государственной службе RPM",node("textarea",null,{maxlength:1600}));
  const result = node("div",null,{role:"status"});
  const submit = action("Спросить Government Assistant",async () => {
    if (!question.value.trim()) { result.textContent = "Введите вопрос."; return; }
    submit.disabled = true;
    result.textContent = "Поиск оснований…";
    try {
      const reply = await aiRequest("/api/attorney-assist",{ mode:"government",format:"structured",caseData:{description:question.value} });
      const verified = (reply.citations || []).filter(item => item.status === "Подтверждено" && item.source?.documentId);
      const project = (reply.citations || []).filter(item => item.source?.sourceKind === "OOC" && item.source?.href &&
        item.status !== "Противоречит источнику");
      result.replaceChildren(node("p",verified.length ? reply.summary : "Подтверждённых оснований недостаточно. Уточните вопрос или откройте материалы Мэрии."));
      if (verified.length) {
        const list = node("ul");
        for (const item of verified) {
          const row = node("li");
          row.append(link(item.reference,sourceLink(item.source.documentId,item.source.anchor)));
          list.append(row);
        }
        result.append(list);
      }
      if (project.length) {
        const list = node("ul");
        for (const item of project) {
          const row = node("li");
          row.append(link(item.reference, item.source.href));
          list.append(row);
        }
        result.append(node("h4", "Правила проекта (OOC)"), list);
      }
    } catch (error) { result.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  card.append(submit,result);
  return card;
}
async function roleplay(identity, selected, saved = false, onFavorite = () => {}) {
  const doc = selected || await documentById(identity ? documents.identity : documents.roleplay);
  const originals = parseGovernmentCommands(doc.fullText,{allLines:/^Роли:/mu.test(doc.fullText)});
  const card = panel(identity ? "Конструктор удостоверения" : doc.name);
  card.append(node("p", "Используйте игровые данные. Команды копируются для ручного ввода."));
  const variant = field(card, "Вариант", select([["male","Мужской"],["female","Женский"]]));
  variant.value = await preferredRoleplayVariant();
  const inputs = [];
  if (identity) {
    const grid = node("div", null, { class: "government-grid" });
    for (const caption of ["RP-имя и фамилия","Организация","Должность","Дата выдачи","Отдел","Должность в отделе","Ветвь (если применимо)"]) {
      inputs.push(field(grid, caption, node("input", null, { type: "text", maxlength: "80" })));
    }
    inputs[1].value = "Правительство";
    card.append(grid);
  }
  const preview = field(card, "Редактируемая отыгровка", node("textarea", null, { maxlength: "5000", readonly: "" }));
  if (!identity) preview.parentElement.classList.add("rp-source-editor");
  const commands = node("ol", null, { class: "gov-command-list", "aria-label": "Предпросмотр команд" });
  const status = node("p", null, { role: "status" });
  const edit = action("Редактировать", () => {
    preview.readOnly = !preview.readOnly;
    if (!identity) preview.parentElement.classList.toggle("rp-source-editor",preview.readOnly);
    edit.textContent = preview.readOnly ? "Редактировать" : "Завершить редактирование";
    if (!preview.readOnly) preview.focus();
  });
  function renderControls() {
    const lines = preview.value.split(/\r?\n/u).filter(line => line.trim());
    commands.replaceChildren(...lines.map((command, index) => {
      const type = command.match(/^\/(me|mee|do|todo|try|shout|n)(?:\s|$)/u)?.[1] || (command.startsWith("/") ? "command" : "speech");
      const item = node("li",null,{"data-rp-type":type});
      const kind = type === "command" ? "Игровая команда" : type === "speech" ? "Реплика" : "/"+type;
      item.append(node("span", (index + 1) + " · " + kind, { class: "gov-command-label" }),
        node("p", command), action("Копировать команду " + (index + 1), () => copy(command, status)));
      return item;
    }));
    copyAll.disabled = save.disabled = !lines.length;
  }
  function generate() {
    const commands = [...(originals[variant.value] || [])];
    if (identity && commands.length === 3) {
      const [name, organization, position, date, department, departmentRole, branch] = inputs.map(input => input.value.trim());
      commands[1] = commands[1].replace(/ИФ: -+/u, () => "ИФ: " + (name || "-----"))
        .replace("Организация: Правительство", () => "Организация: " + (organization || "-----"))
        .replace(/Должность: -+/u, () => "Должность: " + (position || "-----"))
        .replace(/Дата Выдачи: -+/u, () => "Дата Выдачи: " + (date || "-----"));
      commands[2] = commands[2].replace("Отдел: |", () => "Отдел: " + (department || "-----") + " |")
        .replace(/Должность: -+/u, () => "Должность: " + (departmentRole || "-----"));
      if (branch) commands[2] += " | Ветвь: " + branch;
    }
    preview.value = commands.join("\n");
    status.textContent = commands.length ? "" : "Для этого варианта команды не найдены. Сверьте загруженный исходный шаблон.";
    renderControls();
  }
  preview.addEventListener("input", renderControls);
  variant.addEventListener("change", () => {
    generate();
    void rememberRoleplayVariant(variant.value).catch(error => { status.textContent = error.message; });
  });
  inputs.forEach(input => input.addEventListener("input", generate));
  const save = action("Сохранить вариант в документах CRM",async () => {
    if (!preview.value.trim()) return;
    save.disabled = true;
    try {
      await request("/api/workspace/practice/documents","POST",{
        kind:"other",title:doc.name + " · RP-шаблон",body:preview.value
      });
      status.textContent = "Вариант сохранён в редакторе документов CRM.";
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  });
  const copyAll = action("Копировать всю отыгровку", () => copy(preview.value, status));
  const toolbar = node("div", null, { class: "gov-toolbar" });
  toolbar.append(edit, action("Восстановить шаблон", generate), copyAll, save);
  card.append(toolbar, commands,
    link("Мои сохранённые документы", "/?tab=clients&practice=documents"),
    favoriteControl("document",doc.id,status,saved,onFavorite),status, link("Исходный шаблон", sourceLink(doc.id)));
  if (doc.id === "municipality-rp-parole-issue") {
    const nick = field(card,"RP-никнейм",node("input",null,{maxlength:64}));
    const command = node("output");
    const copyCommand = action("Копировать /advocate",() => copy(command.textContent,status));
    copyCommand.disabled = true;
    nick.addEventListener("input",() => {
      const value = nick.value.trim();
      const valid = /^[\p{L}\p{N}_ .-]+$/u.test(value);
      command.textContent = valid ? "/advocate " + value : "";
      copyCommand.disabled = !valid;
    });
    card.append(nick.parentElement,command,copyCommand,link("Тарифы и ручная проверка чёрного списка",sectionUrl("parole")));
  }
  if (doc.id === "municipality-rp-passport-issue") {
    card.append(node("p","Строка /n содержит правила игрового сервера для RP-персонажа."));
  }
  generate();
  return card;
}

async function roleplayLibrary() {
  const view = node("div",null,{class:"gov-library-layout"});
  const browser = panel("Библиотека RP-отыгровок");
  const filter = field(browser,"Категория",select([]));
  const search = field(browser,"Поиск отыгровок",node("input",null,{type:"search",maxlength:120}));
  const recentList = node("div",null,{class:"gov-toolbar","aria-label":"Недавно использованные отыгровки"});
  const results = node("div",null,{class:"government-grid"});
  const editor = node("div");
  const [catalog,favorites] = await Promise.all([materialCatalog(),request("/api/workspace/favorites")]);
  const available = await Promise.all(catalog.filter(doc => doc.type === "template").map(doc => documentById(doc.id)));
  const records = available.map(doc => ({
    doc, roles: doc.fullText.match(/^Роли:\s*([^\r\n]+)/mu)?.[1].split(",").map(role => role.trim()).filter(Boolean) ||
      [doc.id === documents.roleplay ? "Адвокаты" : "Общие отыгровки"]
  }));
  const categories = [...new Set(["Телохранители","Секретари","Председатели","Адвокаты","Общие отыгровки",...records.flatMap(item => item.roles)])];
  filter.append(node("option","Все отыгровки",{value:"all"}),...categories.map(role => node("option",role,{value:role})),
    node("option","Избранное",{value:"favorites"}));
  const saved = new Set(favorites.filter(item => item.category === "document").map(item => item.target));
  let choiceVersion = 0;
  async function open(doc, scroll = false) {
    const version = ++choiceVersion;
    const form = await roleplay(false,doc,saved.has(doc.id),checked => {
      if (checked) saved.add(doc.id); else saved.delete(doc.id);
      filterResults();
    });
    if (version !== choiceVersion) return;
    editor.replaceChildren(form);
    if (scroll && matchMedia("(max-width: 40rem)").matches) editor.scrollIntoView({block:"start"});
    recentRoleplay.delete(doc.id);
    recentRoleplay.set(doc.id,doc);
    recentList.replaceChildren(...[...recentRoleplay.values()].reverse().slice(0,4).map(item => action(item.name,() => open(item,true))));
  }
  function filterResults() {
    const query = search.value.trim().toLocaleLowerCase("ru");
    const matches = records.filter(({doc,roles}) => (filter.value === "all" ||
      (filter.value === "favorites" ? saved.has(doc.id) : roles.includes(filter.value))) &&
      (doc.name + "\n" + doc.fullText).toLocaleLowerCase("ru").includes(query));
    results.replaceChildren(...matches.map(({doc,roles}) => {
      const button = action(doc.name,() => open(doc,true));
      const card = node("article",null,{class:"gov-tool-card"});
      const icon = node("span",null,{class:"gov-icon"});
      addIcon(icon,roles.length > 1 ? "users" : "message");
      card.append(icon,button,node("p",roles.join(" · ")));
      return card;
    }));
    if (!matches.length) results.append(node("p","По этим условиям отыгровок нет.",{class:"gov-empty"}));
  }
  search.addEventListener("input",filterResults);
  filter.addEventListener("change",filterResults);
  browser.append(node("h3","Недавно использованные"),recentList,results);
  const outer = node("div",null,{class:"government-tools"});
  outer.append(roleplayStudio(),view,roleplayStudio(true,true));
  view.append(browser,editor);
  filterResults();
  const initial = available.find(doc => doc.id === documents.roleplay) || available[0];
  if (initial) await open(initial);
  else editor.append(node("p","В библиотеке пока нет исходных шаблонов.",{class:"gov-empty"}));
  return outer;
}
const recentRoleplay = new Map();

export const paroleRates = [[20,7000,1000],[40,14000,2000],[120,21000,3000],[240,84000,12000],[300,105000,15000]];
const formatRP = value => new Intl.NumberFormat("ru-RU").format(value) + " RP";
async function parole() {
  const [doc, links] = await Promise.all([documentById(documents.parole), getLinks()]);
  const card = panel("Помощник по УДО");
  const stars = field(card, "Количество звёзд", select(paroleRates.map((_, index) => [index, String(index + 1)])));
  const summary = node("p", null, { class: "government-stat", role: "status" });
  function calculate() {
    const [minutes, price, commission] = paroleRates[Number(stars.value)];
    summary.textContent = `Срок: ${minutes} мин · Стоимость: ${formatRP(price)} · Комиссия: ${formatRP(commission)}`;
  }
  stars.addEventListener("change", calculate);
  calculate();
  const blacklist = links.find(item => item.key === "parole-blacklist");
  card.append(summary, node("p", "Проверьте чёрный список вручную и отметьте результат. Адвокатам запрещено давать задержанному деньги для УДО."));
  if (blacklist) card.append(externalLink("Проверить чёрный список УДО", blacklist.url));
  const check = field(card, "Чёрный список УДО", select([["unchecked","Не проверено"],["clear","Гражданин отсутствует в ЧС"],["blocked","Гражданин находится в ЧС"]]));
  const warning = node("p", null, { role: "status" });
  card.append(warning);
  for (const step of ["Уточнить число звёзд","Уточнить статью",
    "Подготовить документы","Выполнить RP-отыгровки","Выдать УДО в игре"]) {
    const label = node("label");
    label.append(node("input", null, { type: "checkbox" }), document.createTextNode(step));
    card.append(label);
  }
  const nick = field(card, "RP-никнейм", node("input", null, { type: "text", maxlength: "64" }));
  const article = field(card,"Статья (необязательно)",node("input",null,{maxlength:120}));
  const notes = field(card,"Заметки для CRM",node("textarea",null,{maxlength:1500}));
  const command = node("output");
  const status = node("p", null, { role: "status" });
  const button = action("Копировать команду", () => copy(command.textContent, status));
  const crm = [
    ["client","Открыть карточку клиента"],["case","Открыть новое дело"],["service","Открыть новую услугу"]
  ].map(([kind,title]) => action(title, () => {
    const [minutes,price,commission] = paroleRates[Number(stars.value)];
    const description = [
      `УДО · ${nick.value.trim()} · звёзд: ${Number(stars.value)+1} · срок: ${minutes} мин`,
      `Стоимость УДО: ${formatRP(price)}. Предполагаемая комиссия: ${formatRP(commission)}.`,
      article.value.trim() && "Указанная статья: " + article.value.trim(), notes.value.trim()
    ].filter(Boolean).join("\n");
    openCrmDraft({ kind, name:nick.value.trim(), title:"УДО · " + nick.value.trim(), description });
  }));
  function updateCommand() {
    const value = nick.value.trim();
    const valid = check.value === "clear" && /^[\p{L}\p{N}_ .-]+$/u.test(value);
    command.textContent = valid ? "/advocate " + value : "";
    button.disabled = !valid;
    crm.forEach(item => { item.disabled = !valid; });
    warning.textContent = check.value === "blocked" ? "Гражданин находится в чёрном списке. Выдавать УДО запрещено." : "";
  }
  check.addEventListener("change", updateCommand);
  nick.addEventListener("input", () => {
    check.value = "unchecked";
    updateCommand();
  });
  updateCommand();
  card.append(command, button, status, link("Отыгровка оформления документов", sectionUrl("roleplay")),
    link("Правила выдачи УДО", sourceLink(doc.id)));
  const actions = node("div",null,{class:"practice-actions"});
  actions.append(...crm);
  card.append(node("h3","Legal CRM"),node("p","Откройте форму и проверьте данные перед сохранением. Фактически полученную комиссию добавьте вручную в платежах по услуге."),actions);
  return card;
}
async function attestations() {
  const wrapper = node("div",null,{class:"government-tools"});
  const official = panel("Официальные аттестации");
  official.append(node("p","Google Forms открывается в новой вкладке. Результаты официальных аттестаций недоступны помощнику."));
  const grid = node("div", null, { class: "government-grid" });
  const links = await getLinks();
  const forms = [
    ["secretary","Секретарь","Вводная аттестация для секретарей."],
    ["chair","Председатель","Вводная аттестация для председателей."],
    ["lawyer","Аттестация адвоката","Официальная форма и отдельная тренировочная подготовка по источникам RPM."]
  ];
  const trainingRoles = [
    ["secretary","Секретарь","Приём граждан и выдача документов.",documents.charter],
    ["chair","Председатель","Руководящие полномочия, подчинение и дисциплина.",documents.charter],
    ["lawyer","Адвокат","Порядок УДО и нормы адвокатской деятельности.",documents.parole],
    ["employee","Сотрудник Мэрии","Общие обязанности и служебный распорядок.",documents.charter],
    ["manager","Руководитель отдела","Обязанности руководства и дисциплинарные меры.",documents.charter]
  ];
  const trainingUrl = role => "/training?doc=" + documents.charter + "&governmentRole=" + role;
  for (const [key, role, description] of forms) {
    const card = panel(role);
    if (key === "lawyer") addIcon(card.querySelector("h2"),"scale");
    const official = links.find(item => item.key === key);
    card.append(node("p", description));
    if (official) card.append(externalLink("Пройти официальную аттестацию", official.url));
    card.append(link("Подготовиться: изучить Устав Мэрии", sourceLink(documents.charter)),
      link("Подготовиться к аттестации", trainingUrl(key)));
    if (key === "lawyer") card.append(
      link("Тренировки, история и разбор ошибок",trainingUrl(key) + "#progress"),
      link("Подготовка с помощью ИИ",sectionUrl("assistant")),
      node("p","RPM Training проверяет тренировочные ответы и даёт ссылки на источники. Официальная форма открывается отдельно."));
    grid.append(card);
  }
  for (const item of links.filter(item => !["secretary","chair","lawyer"].includes(item.key) && new URL(item.url).hostname === "docs.google.com" &&
      /\/forms\/.*\/viewform$/u.test(new URL(item.url).pathname))) {
    const card = panel(item.label);
    card.append(externalLink("Пройти официальную аттестацию",item.url));
    grid.append(card);
  }
  official.append(grid);
  const internal = panel("Внутренние тренировочные аттестации RPM Training");
  internal.append(node("p","Внутренние попытки оцениваются по шкале до 100 баллов. Результаты доступны владельцу приложения."));
  const internalGrid = node("div",null,{class:"government-grid"});
  for (const [key,role,description,id] of trainingRoles) {
    const card = panel(role + " · Тренировка");
    card.append(node("p",description),node("p","Тренировочные результаты сохраняются в RPM Training."),
      link("Тренироваться и открыть историю", trainingUrl(key)),
      link("Изучить источник",sourceLink(id)),link("Спросить ИИ перед тренировкой",sectionUrl("assistant")));
    internalGrid.append(card);
  }
  internal.append(internalGrid);
  wrapper.append(official,internal);
  return wrapper;
}
const salaryRoles = ["Водитель","Телохранитель","Секретарь","Председатель","Адвокат","Судья","Вице-губернатор","Губернатор"];
const sourceSalaryRoles = ["водителя","телохранителя","секретаря","председателя","адвоката","судьи","вице-губернатора","губернатора"];
async function salary() {
  const doc = await documentById(documents.lecture);
  const values = new Map([...doc.fullText.matchAll(/^Зарплата\s+([\p{L}-]+)\s*[-–—]\s*(\d+(?:[ \u00a0]\d{3})*)/gimu)]
    .map(([, role, amount]) => [role.toLowerCase(), Number(amount.replace(/\s/gu,""))]));
  const salaries = salaryRoles.map((role,index) => [role,values.get(sourceSalaryRoles[index])]);
  const card = panel("Заработные платы");
  const date = doc.revision?.split("-").reverse().join(".") || "не указана";
  card.append(node("p", "Дата редакции источника · " + date + ". Суммы приведены по этой редакции."));
  const container = node("div", null, { class: "government-table" });
  const table = node("table");
  const head = table.createTHead().insertRow();
  for (const title of ["Должность","Зарплата"]) head.append(node("th", title, { scope: "col" }));
  const body = table.createTBody();
  for (const [role, amount] of salaries) {
    const row = body.insertRow();
    row.append(node("th", role, { scope: "row" }), node("td", amount === undefined ? "Нет данных" : formatRP(amount)));
  }
  container.append(table);
  card.append(container, node("h3", "Калькулятор надбавок"));
  const known = salaries.filter(([,amount]) => Number.isSafeInteger(amount) && amount >= 0);
  if (!known.length) {
    card.append(node("p","В этой редакции нет подтверждённых сумм для расчёта."),link("Источник",sourceLink(doc.id)));
    return card;
  }
  const role = field(card, "Должность", select(known.map(([name, amount]) => [amount, name])));
  const bonus = field(card, "Надбавка, RP", node("input", null, { type: "number", min: "0", max: "1000000000", step: "1" }));
  const result = node("output", null, { role: "status", class: "government-stat" });
  function calculate() {
    result.textContent = bonus.validity.valid ? "Итого: " + formatRP(Number(role.value) + Number(bonus.value)) : "Введите целую неотрицательную сумму.";
  }
  role.addEventListener("change", calculate);
  bonus.addEventListener("input", calculate);
  calculate();
  card.append(result, link("Источник таблицы", sourceLink(documents.lecture)));
  return card;
}
async function materials() {
  const card = panel("Материалы Мэрии");
  card.append(sources(await materialCatalog()));
  return card;
}
async function usefulLinks() {
  const card = panel("Полезные ссылки");
  const [links,favorites] = await Promise.all([getLinks(),request("/api/workspace/favorites")]);
  const saved = new Set(favorites.filter(item => item.category === "government-link").map(item => item.target));
  const groups = [
    ["legal","Юридические материалы","scale"],["documents","Работа с документами","files"],
    ["discord","Официальные Discord-серверы","users"],["general","Официальные каналы и аттестации","bookmark"]
  ];
  const query = field(card,"Поиск по ссылкам",node("input",null,{type:"search",maxlength:120}));
  const filter = field(card,"Категория",select([["all","Все ресурсы"],...groups.map(([key,title]) => [key,title]),["saved","Избранное"]]));
  const results = node("div",null,{class:"government-tools"});
  const status = node("p",null,{role:"status"});
  function show() {
    const term = query.value.trim().toLocaleLowerCase("ru");
    const visible = links.filter(item => (filter.value === "all" || item.category === filter.value ||
        (filter.value === "saved" && saved.has(item.key))) &&
      [item.label,item.description,item.url].join(" ").toLocaleLowerCase("ru").includes(term));
    results.replaceChildren();
    for (const [key,title,iconName] of groups) {
      const entries = visible.filter(item => item.category === key);
      if (!entries.length) continue;
      const grid = node("div",null,{class:"government-grid"});
      for (const item of entries) {
        const resource = node("article",null,{class:"gov-tool-card"});
        const icon = node("span",null,{class:"gov-icon"});
        addIcon(icon,iconName);
        const tools = node("div",null,{class:"gov-toolbar"});
        const open = externalLink("Открыть ресурс",item.url);
        open.setAttribute("aria-label",item.label);
        tools.append(open,action("Копировать ссылку",() => copy(item.url,status)),
          favoriteControl("government-link",item.key,status,saved.has(item.key),isSaved => {
            if (isSaved) saved.add(item.key); else saved.delete(item.key);
            if (filter.value === "saved") show();
          }));
        resource.append(icon,node("h3",item.label));
        if (item.description) resource.append(node("p",item.description));
        resource.append(tools);
        grid.append(resource);
      }
      results.append(node("h3",title),grid);
    }
    if (!visible.length) results.append(node("p","Подходящих ресурсов нет.",{class:"gov-empty"}));
  }
  query.addEventListener("input",show);
  filter.addEventListener("change",show);
  card.append(status,results);
  show();
  return card;
}
async function families() {
  const card = panel("Регистрация семей");
  const entry = (await getLinks()).find(item => item.key === "families");
  card.append(node("p", "Сведения о зарегистрированных семьях доступны в официальном канале Discord."));
  if (entry) card.append(externalLink("Открыть список семей", entry.url));
  return card;
}
const render = {
  home, charter: charterView, dress: dressCode,
  identity: () => roleplay(true), roleplay: roleplayLibrary, parole, attestation: attestations, salary, materials,
  links: usefulLinks, families, assistant, lecture: async () => (await import("./lecture-studio.js")).lectureStudio()
};
export async function openView(url) {
  const name = url.searchParams.get("section");
  const section = Object.hasOwn(render, name) ? name : "home";
  if (section === activeSection) return;
  const version = ++activeVersion;
  activeSection = section;
  if (!navigation.childElementCount) navigation.replaceChildren(...groups.map(([title,ids]) => {
    const group = node("section",null,{class:"gov-nav-group"});
    group.append(node("h2",title));
    for (const id of ids) {
      const item = link(sections.find(entry => entry[0] === id)[1],sectionUrl(id));
      addIcon(item,icons[id]);
      group.append(item);
    }
    return group;
  }));
  for (const item of navigation.querySelectorAll("a")) {
    if (item.getAttribute("href") === sectionUrl(section)) item.setAttribute("aria-current","page");
    else item.removeAttribute("aria-current");
  }
  const skeleton = node("div",null,{class:"gov-skeleton",role:"status","aria-label":"Загрузка раздела"});
  skeleton.append(node("span"),node("span"),node("span"));
  content.setAttribute("aria-busy","true");
  content.replaceChildren(skeleton);
  try {
    const view = await render[section]();
    if (version === activeVersion) content.replaceChildren(view);
  } catch (error) {
    if (version === activeVersion) {
      activeSection = undefined;
      content.replaceChildren(node("p", error.message, { role: "status", class:"gov-empty" }),
        action("Повторить загрузку", () => openView(url)));
    }
  } finally { if (version === activeVersion) content.removeAttribute("aria-busy"); }
}
