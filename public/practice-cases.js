import { byId, element, request } from "./workspace-common.js";
import { caseCategories, caseStages, caseTextFields, priorities } from "./practice-options.js";
import { renderPracticeAi } from "./practice-ai.js";

const endpoint = "/api/workspace/practice/cases";
const list = byId("practiceCaseList");
const editor = byId("practiceCaseEditor");
const status = byId("practiceCaseStatus");
const saveStatus = byId("practiceCaseSaveStatus");
const boardButton = byId("practiceToggleBoard");
const search = byId("practiceCaseSearch");
let cases = [];
let clients = [];
let editingId;
let editingClient;
let board = false;
let openVersion = 0;
let loadVersion = 0;
let visible = false;

function options(labels, selected) {
  const select = element("select");
  select.append(...Object.entries(labels).map(([key, label]) => element("option", label, { value: key })));
  select.value = selected;
  return select;
}

function addField(container, name, label, input, value) {
  input.name = name;
  input.value = value ?? "";
  const wrapper = element("label", label);
  wrapper.append(input);
  container.append(wrapper);
}

function edit(item = {}) {
  editingId = item.id;
  editingClient = item.client_id;
  const details = item.details || {};
  const fields = byId("practiceCaseFields");
  fields.replaceChildren();
  addField(fields, "title", "Название дела", element("input", null, { required: "", maxlength: 200 }), item.title);
  const clientOptions = { "": "Без клиента" };
  for (const client of clients) clientOptions[client.id] = client.rp_name + (client.archived_at ? " (архив)" : "");
  addField(fields, "clientId", "Клиент", options(clientOptions), item.client_id);
  addField(fields, "stage", "Статус", options(caseStages), details.stage || "new");
  addField(fields, "category", "Категория дела", options(caseCategories), details.category || "other");
  addField(fields, "priority", "Приоритет", options(priorities), details.priority || "normal");
  addField(fields, "hearing", "Дата заседания", element("input", null, { type: "date" }), details.hearing);
  for (const [key, label] of Object.entries(caseTextFields)) {
    addField(fields, key, label, element("textarea", null, { maxlength: 8000 }), details[key]);
  }
  byId("practiceCaseNumber").textContent = item.id
    ? `№ ${item.id}${item.opened_at ? " · " + new Date(item.opened_at).toLocaleDateString("ru-RU") : ""} · Ответственный: ваш аккаунт` : "";
  saveStatus.textContent = "";
  editor.hidden = false;
  byId("practiceCaseDocuments").hidden = !editingId;
  renderPracticeAi(byId("practiceCaseAi"), item.id ? [item] : []);
  const materials = byId("practiceCaseMaterials");
  const saved = Object.values(details.liveMaterials || {});
  materials.hidden = !saved.length;
  materials.replaceChildren(element("h2", "Материалы Live Assistant"), ...saved.map(item => {
    const entry = element("details");
    entry.append(element("summary", "Результат Live-сессии"));
    if (item.analysis) entry.append(element("h3", "Анализ"), element("pre", item.analysis));
    if (item.transcript) entry.append(element("h3", "Распознанный текст"), element("pre", item.transcript));
    return entry;
  }));
  editor.elements.title.focus();
}

function card(item) {
  const stage = item.details.stage || "new";
  const node = element("article", null, { class: "panel practice-case" });
  const open = element("button", "Открыть карточку", { type: "button", class: "secondary" });
  open.addEventListener("click", () => edit(item));
  node.append(element("h3", item.title || "Без названия"), element("p", caseStages[stage]), open);
  if (board) {
    const label = element("label", "Переместить на этап");
    const select = options(caseStages, stage);
    select.addEventListener("change", async () => {
      select.disabled = true;
      try {
        const changed = await request(`${endpoint}/${encodeURIComponent(item.id)}/stage`, "PATCH", { stage: select.value });
        if (editingId === changed.id && !editor.hidden) editor.elements.stage.value = changed.details.stage;
        await load();
      } catch (error) {
        status.textContent = error.message;
        select.value = stage;
        select.disabled = false;
      }
    });
    label.append(select);
    node.append(label);
  }
  return node;
}

function render() {
  const query = search.value.trim().toLocaleLowerCase("ru");
  const matches = cases.filter(item => [item.title, item.id, item.details.description].some(value =>
    String(value || "").toLocaleLowerCase("ru").includes(query)));
  status.textContent = matches.length ? `Дел: ${matches.length}` : "Дела не найдены.";
  list.classList.toggle("practice-board", board);
  if (!board) {
    list.replaceChildren(...matches.map(card));
    return;
  }
  list.replaceChildren(...Object.entries(caseStages).map(([stage, label]) => {
    const column = element("section", null, { class: "panel", "aria-label": label });
    column.append(element("h3", label), ...matches.filter(item => (item.details.stage || "new") === stage).map(card));
    return column;
  }));
}

async function load() {
  const version = ++loadVersion;
  status.textContent = "Загрузка дел…";
  try {
    const [loadedCases, loadedClients] = await Promise.all([request(endpoint), request("/api/workspace/practice/client-options")]);
    if (version !== loadVersion) return false;
    cases = loadedCases;
    clients = loadedClients;
    render();
    return true;
  } catch (error) {
    if (version === loadVersion) status.textContent = error.message;
    return false;
  }
}

export async function showCasesView(prefillClient, caseId, create = false, prefill) {
  const version = ++openVersion;
  visible = true;
  showPracticePanel("Cases");
  if (!(await load()) || version !== openVersion || !visible) return;
  if (caseId) {
    const selected = cases.find(item => item.id === caseId);
    if (selected) edit(selected);
  } else if (prefillClient || create) {
    const matching = prefill ? clients.filter(item => !item.archived_at && item.rp_name === prefill.name) : [];
    edit({ client_id: prefillClient || (matching.length === 1 ? matching[0].id : undefined),
      title:prefill?.title, details:prefill ? { description:prefill.description } : undefined });
  }
}

export function showPracticePanel(panel) {
  visible = panel === "Cases";
  for (const name of ["Overview", "Clients", "Cases", "Finance", "Tasks", "Documents", "Analytics"]) {
    byId("practice" + name).hidden = name !== panel;
    byId("practice" + name + "Tab").setAttribute("aria-pressed", String(name === panel));
  }
}

byId("practiceCasesTab").addEventListener("click", () => showCasesView());
byId("practiceClientsTab").addEventListener("click", () => showPracticePanel("Clients"));
byId("practiceNewCase").addEventListener("click", () => edit());
byId("practiceCloseCase").addEventListener("click", () => {
  editor.hidden = byId("practiceCaseAi").hidden = byId("practiceCaseMaterials").hidden = true;
  editingId = undefined;
});
byId("practiceCaseDocuments").addEventListener("click", async () => {
  const id = editingId;
  const client = editingClient;
  const { showDocuments } = await import("./practice-documents.js");
  if (id && id === editingId) showDocuments(client || "", id);
});
boardButton.addEventListener("click", () => {
  board = !board;
  boardButton.setAttribute("aria-pressed", String(board));
  render();
});
search.addEventListener("input", render);

editor.addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  const currentFields = editor.elements.title;
  const { title, clientId, ...details } = Object.fromEntries(new FormData(editor));
  const id = editingId;
  button.disabled = true;
  saveStatus.textContent = "Сохранение…";
  try {
    const saved = await request(id ? endpoint + "/" + encodeURIComponent(id) : endpoint, id ? "PUT" : "POST", { title, clientId, details });
    if (currentFields === editor.elements.title && !editor.hidden) {
      edit(saved);
      saveStatus.textContent = "Дело сохранено.";
    }
    await load();
  } catch (error) {
    if (currentFields === editor.elements.title) saveStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
