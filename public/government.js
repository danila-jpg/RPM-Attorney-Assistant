import { byId, element, request, sourceLink } from "./workspace-common.js";

const navigation = byId("governmentNavigation");
const content = byId("governmentContent");
const documents = {
  charter: "charter-municipality", dress: "municipality-dress", identity: "municipality-id",
  roleplay: "municipality-parole-rp", parole: "municipality-parole", attestation: "municipality-attestation",
  lecture: "municipality-lecture"
};
const sections = [
  ["home", "Главная", "⌂", "Поиск по материалам Мэрии и быстрый доступ к инструментам."],
  ["charter", "Устав Мэрии", "▤", "13 глав и 30 статей. Редакция от 09.11.2026."],
  ["dress", "Дресс-код", "◇", "Правила одежды, аксессуаров и исключения."],
  ["identity", "Удостоверение", "▣", "Составьте RP-отыгровку предъявления удостоверения."],
  ["roleplay", "RP-отыгровки", "≡", "Команды оформления документов для УДО."],
  ["parole", "Помощник по УДО", "✓", "Тарифы, комиссия, ограничения и чек-лист оформления."],
  ["attestation", "Аттестации", "☷", "Официальные формы секретаря и председателя."],
  ["salary", "Заработные платы", "↗", "Таблица выплат и калькулятор игровых надбавок."],
  ["lecture", "Конструктор лекций", "▤", "Учебные черновики, самостоятельная подготовка и телесуфлёр."],
  ["families", "Регистрация семей", "◇", "Официальный список семей в Discord."],
  ["links", "Полезные ссылки", "↗", "Каналы Discord и формы официальных аттестаций."],
  ["materials", "Внутренние материалы", "□", "Все семь источников, включая регламент лекций."]
];
const loaded = new Map();
let activeVersion = 0;
let activeSection;

const node = element;
const link = (label, href, attrs = {}) => node("a", label, { href, ...attrs });
const externalLink = (label, href) => link(label, href, { target: "_blank", rel: "noopener noreferrer" });
const getLinks = () => request("/api/workspace/government/links");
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
  if (!loaded.has(id)) loaded.set(id, request("/api/documents/" + id).catch(error => {
    loaded.delete(id);
    throw error;
  }));
  return loaded.get(id);
}
function sources(docs) {
  const list = node("ul");
  for (const doc of docs) {
    const item = node("li");
    item.append(link(doc.name, sourceLink(doc.id)), document.createTextNode(" · " + doc.revision));
    list.append(item);
  }
  return list;
}
async function home() {
  const wrapper = node("div", null, { class: "government-tools" });
  const search = panel("Поиск по материалам Мэрии");
  const term = field(search, "Название, статья или фраза", node("input", null, { type: "search", maxlength: "120" }));
  const results = node("div", null, { role: "status" });
  search.append(results);
  const grid = node("div", null, { class: "government-grid" });
  grid.append(...sections.slice(1).map(([id,title,icon,description]) => {
    const card = panel(icon + " " + title);
    card.append(node("p", description), link("Открыть: " + title, sectionUrl(id)));
    return card;
  }));
  const docs = await Promise.all(Object.values(documents).map(documentById));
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
  updates.append(sources([...docs].sort((a,b) => b.revision.localeCompare(a.revision)).slice(0, 3)));
  wrapper.append(search, grid, updates);
  return wrapper;
}
async function sourcePanel(id) {
  const doc = await documentById(id);
  const card = panel(doc.name);
  card.append(node("p", doc.revision + " · " + doc.source),
    link("Открыть в библиотеке и найти положение", sourceLink(id)));
  return card;
}
function variantCommands(text, feminine) {
  const marker = feminine ? "Женский вариант" : "Мужской вариант";
  const block = text.split(marker)[1]?.split(/Женский вариант|‼️/u)[0] || "";
  return block.split(/\r?\n/).map(line => line.trim()).filter(line => /^\/(me|do)\s/u.test(line));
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
  return card;
}
async function roleplay(identity) {
  const doc = await documentById(identity ? documents.identity : documents.roleplay);
  const card = panel(identity ? "Конструктор удостоверения" : "Оформление документов для УДО");
  card.append(node("p", "Используйте игровые данные. Команды копируются для ручного ввода."));
  const variant = field(card, "Вариант", select([["male","Мужской"],["female","Женский"]]));
  const inputs = [];
  if (identity) {
    const grid = node("div", null, { class: "government-grid" });
    for (const caption of ["RP-имя и фамилия","Организация","Должность","Дата выдачи","Отдел","Должность в отделе","Ветвь (если применимо)"]) {
      inputs.push(field(grid, caption, node("input", null, { type: "text", maxlength: "80" })));
    }
    inputs[1].value = "Правительство";
    card.append(grid);
  }
  const preview = field(card, "Редактируемая отыгровка", node("textarea", null, { maxlength: "5000" }));
  const commands = node("div", null, { class: "practice-actions" });
  const status = node("p", null, { role: "status" });
  function renderControls() {
    commands.replaceChildren(...preview.value.split(/\r?\n/).filter(line => line.trim()).map((command, index) =>
      action("Копировать команду " + (index + 1), () => copy(command, status))));
  }
  function generate() {
    const commands = variantCommands(doc.fullText, variant.value === "female");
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
    renderControls();
  }
  preview.addEventListener("input", renderControls);
  variant.addEventListener("change", generate);
  inputs.forEach(input => input.addEventListener("input", generate));
  card.append(commands, action("Копировать всю отыгровку", () => copy(preview.value, status)),
    status, link("Исходный шаблон", sourceLink(doc.id)));
  generate();
  return card;
}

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
  const command = node("output");
  const status = node("p", null, { role: "status" });
  const button = action("Копировать команду", () => copy(command.textContent, status));
  function updateCommand() {
    const value = nick.value.trim();
    const valid = check.value === "clear" && /^[\p{L}\p{N}_ .-]+$/u.test(value);
    command.textContent = valid ? "/advocate " + value : "";
    button.disabled = !valid;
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
  return card;
}
async function attestations() {
  const grid = node("div", null, { class: "government-grid" });
  const links = await getLinks();
  const forms = [
    ["secretary","Секретарь","Вводная аттестация для секретарей."],
    ["chair","Председатель","Вводная аттестация для председателей."]
  ];
  for (const [key, role, description] of forms) {
    const card = panel(role);
    const official = links.find(item => item.key === key);
    card.append(node("p", description));
    if (official) card.append(externalLink("Пройти официальную аттестацию", official.url));
    card.append(link("Подготовиться: изучить Устав Мэрии", sourceLink(documents.charter)));
    grid.append(card);
  }
  return grid;
}
export const salaries = [["Водитель",500],["Телохранитель",2000],["Секретарь",2800],["Председатель",4600],
  ["Адвокат",5200],["Судья",6300],["Вице-губернатор",6800],["Губернатор",7500]];
function salary() {
  const card = panel("Заработные платы");
  card.append(node("p", "Сведения на 19.07.2026. Более новая редакция не подтверждена."));
  const container = node("div", null, { class: "government-table" });
  const table = node("table");
  const head = table.createTHead().insertRow();
  for (const title of ["Должность","Зарплата"]) head.append(node("th", title, { scope: "col" }));
  const body = table.createTBody();
  for (const [role, amount] of salaries) {
    const row = body.insertRow();
    row.append(node("th", role, { scope: "row" }), node("td", formatRP(amount)));
  }
  container.append(table);
  card.append(container, node("h3", "Калькулятор надбавок"));
  const role = field(card, "Должность", select(salaries.map(([name, amount]) => [amount, name])));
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
  card.append(sources(await Promise.all(Object.values(documents).map(documentById))));
  return card;
}
async function usefulLinks() {
  const card = panel("Полезные ссылки");
  const list = node("ul");
  for (const item of await getLinks()) {
    const row = node("li");
    row.append(externalLink(item.label, item.url));
    list.append(row);
  }
  card.append(list);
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
  home, charter: () => sourcePanel(documents.charter), dress: dressCode,
  identity: () => roleplay(true), roleplay: () => roleplay(false), parole, attestation: attestations, salary, materials,
  links: usefulLinks, families, lecture: async () => (await import("./lecture-studio.js")).lectureStudio()
};
export async function openView(url) {
  const version = ++activeVersion;
  const name = url.searchParams.get("section");
  const section = Object.hasOwn(render, name) ? name : "home";
  if (section === activeSection) return;
  activeSection = section;
  navigation.replaceChildren(...sections.map(([id, title]) => link(title, sectionUrl(id),
    id === section ? { "aria-current": "page" } : {})));
  content.replaceChildren(node("p", "Загрузка раздела…", { role: "status" }));
  try {
    const view = await render[section]();
    if (version === activeVersion) content.replaceChildren(view);
  } catch (error) {
    if (version === activeVersion) {
      activeSection = undefined;
      content.replaceChildren(node("p", error.message, { role: "status" }));
    }
  }
}
