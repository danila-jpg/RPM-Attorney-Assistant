import { byId, element, request } from "./workspace-common.js";
import { showCasesView } from "./practice-cases.js";
import { openGovernmentService, showOverview } from "./practice-finance.js";
import { takeCrmDraft } from "./government-crm.js";
import { showTasks } from "./practice-tasks.js";
import { renderPracticeAi } from "./practice-ai.js";
import { showDocuments } from "./practice-documents.js";

const endpoint = "/api/workspace/clients";
const filters = byId("clientFilters");
const editor = byId("clientEditor");
const status = byId("clientStatus");
const saveStatus = byId("clientSaveStatus");
const caseForm = byId("crmClientCases");
const caseStatus = byId("crmCaseStatus");
const interactionForm = byId("practiceClientInteraction");
const interactionStatus = byId("practiceInteractionStatus");
const clientStatuses = { new: "Новый", active: "Активный", waiting: "Ожидает ответа", completed: "Обслуживание завершено" };
let page = 1;
let requestId = 0;
let editedId;
let wasArchived = false;
let editorVersion = 0;
let clientHistory = [];

async function clientSummary() {
  const target = byId("practiceClientSummary");
  const id = editedId;
  const version = editorVersion;
  target.hidden = !id;
  target.replaceChildren();
  if (!id) return;
  target.append(element("p", "Загрузка финансов и задач…"));
  const query = new URLSearchParams({ clientId: id });
  try {
    const [services, tasks] = await Promise.all([
      request("/api/workspace/practice/finance?" + query),
      request("/api/workspace/practice/tasks?" + query)
    ]);
    if (version !== editorVersion) return;
    const total = key => services.filter(item => item.status !== "cancelled")
      .reduce((sum, item) => sum + BigInt(item[key]), 0n).toLocaleString("ru-RU") + " RP";
    target.replaceChildren(element("h2", "Финансы клиента"), element("p",
      `Стоимость ${total("amount")} · Оплачено ${total("paid")} · Остаток ${total("balance")}`),
    element("h2", "Задачи клиента"));
    const list = element("ul");
    list.append(...(tasks.length ? tasks.map(task => element("li",
      `${task.title} · ${new Date(task.starts_at).toLocaleString("ru-RU")}`)) : [element("li", "Задач пока нет.")]));
    target.append(list);
  } catch (error) {
    if (version === editorVersion) target.replaceChildren(element("p", error.message));
  }
}

function renderHistory(history = []) {
  clientHistory = history;
  const labels = { created: "Карточка создана", updated: "Карточка обновлена", archived: "Карточка помещена в архив",
    case_linked: "Дело привязано к клиенту", service_created: "Услуга зарегистрирована", payment_received: "Оплата получена",
    service_cancelled: "Услуга отменена", interaction: "Взаимодействие" };
  byId("crmClientHistory").replaceChildren(...history.map(record =>
    element("li", `${new Date(record.created_at).toLocaleString("ru-RU")} · ${labels[record.action] || record.action}${record.detail ? " · " + record.detail : ""}`)));
}

async function showCases(cases = []) {
  const version = editorVersion;
  renderPracticeAi(byId("practiceClientAi"), cases);
  caseForm.hidden = !editedId;
  if (!editedId) return;
  byId("crmLinkedCases").replaceChildren(...(cases.length
    ? cases.map(item => {
      const row = element("li");
      const open = element("button", item.title || "Без названия", { type: "button", class: "secondary" });
      open.addEventListener("click", () => showCasesView(undefined, item.id));
      row.append(open);
      return row;
    })
    : [element("li", "Связанных дел пока нет.")]));
  const select = caseForm.elements.caseId;
  const submit = caseForm.querySelector("button");
  select.replaceChildren(element("option", "Выберите дело", { value: "" }));
  select.disabled = submit.disabled = true;
  caseStatus.textContent = wasArchived ? "Карточка в архиве." : "Загрузка дел…";
  if (wasArchived) return;
  try {
    const choices = await request("/api/workspace/event-cases?unlinked=true");
    if (version !== editorVersion || wasArchived) return;
    select.append(...choices.map(item => element("option", item.title || "Без названия", { value: item.id })));
    select.disabled = submit.disabled = choices.length === 0;
    caseStatus.textContent = choices.length ? "" : "В истории нет дел без привязки.";
  } catch (error) {
    if (version === editorVersion) caseStatus.textContent = error.message;
  }
}

function edit(client = {}, history, cases) {
  editorVersion++;
  editedId = client.id;
  wasArchived = Boolean(client.archived_at);
  editor.reset();
  for (const name of ["rp_name", "contact", "organization", "notes", "position", "rp_passport", "first_contact_on"]) {
    editor.elements[name].value = client[name] || "";
  }
  editor.elements.category.value = client.category || "individual";
  editor.elements.status.value = client.status || "new";
  editor.elements.tags.value = (client.tags || []).join(", ");
  renderHistory(history);
  interactionForm.reset();
  interactionStatus.textContent = "";
  interactionForm.hidden = !editedId;
  showCases(cases);
  clientSummary();
  editor.elements.archived.value = String(wasArchived);
  byId("clientEditorHeading").textContent = client.id ? "Карточка клиента" : "Новый клиент";
  saveStatus.textContent = "";
  editor.hidden = false;
  editor.elements.rp_name.focus();
}

async function load(requestedPage = 1) {
  const id = ++requestId;
  const params = new URLSearchParams(new FormData(filters));
  params.set("page", requestedPage);
  status.textContent = "Загрузка клиентов…";
  byId("clientPagination").hidden = true;
  byId("clientList").replaceChildren();
  try {
    const data = await request(`${endpoint}?${params}`);
    if (id !== requestId) return;
    page = requestedPage;
    status.textContent = data.clients.length ? `Страница ${page}` : "Клиенты не найдены.";
    const list = byId("clientList");
    const tableMode = byId("practiceClientView").value === "table";
    list.classList.toggle("practice-client-grid", !tableMode);
    const table = element("table", null, { class: "practice-client-table" });
    const tableBody = element("tbody");
    if (tableMode && data.clients.length) {
      const head = element("thead");
      const row = element("tr");
      row.append(...["RP-имя", "Организация", "Статус", "Карточка"].map(title => element("th", title, { scope: "col" })));
      head.append(row);
      table.append(head, tableBody);
      list.append(table);
    }
    for (const client of data.clients) {
      const card = element("article", null, { class: "panel" });
      card.append(element("h3", client.rp_name));
      card.append(element("p", client.archived_at ? "В архиве" : clientStatuses[client.status]));
      if (client.organization) card.append(element("p", client.organization));
      if (client.contact) card.append(element("p", client.contact));
      card.append(element("p", "Добавлен " + new Date(client.created_at).toLocaleDateString("ru-RU")));
      const button = element("button", "Открыть карточку", { type: "button", class: "secondary" });
      button.addEventListener("click", async () => {
        const version = ++editorVersion;
        button.disabled = true;
        try {
          const result = await request(`${endpoint}/${client.id}`);
          if (version === editorVersion) edit(result.client, result.history, result.cases);
        } catch (error) {
          if (version === editorVersion) status.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
      if (tableMode) {
        const row = element("tr");
        const action = element("td");
        action.append(button);
        row.append(element("th", client.rp_name, { scope: "row" }), element("td", client.organization || "—"),
          element("td", client.archived_at ? "В архиве" : clientStatuses[client.status]), action);
        tableBody.append(row);
      } else {
        card.append(button);
        list.append(card);
      }
    }
    byId("clientPagination").hidden = !data.hasNext && page === 1;
    byId("clientPrevious").disabled = page === 1;
    byId("clientNext").disabled = !data.hasNext;
  } catch (error) {
    if (id === requestId) status.textContent = error.message;
  }
}

filters.addEventListener("submit", event => { event.preventDefault(); load(); });
byId("practiceClientView").addEventListener("change", () => load(page));
byId("newClient").addEventListener("click", () => edit());
byId("practiceNewClientCase").addEventListener("click", () => showCasesView(editedId));
byId("practiceClientDocuments").addEventListener("click", () => showDocuments(editedId));
byId("clientPrevious").addEventListener("click", () => load(page - 1));
byId("clientNext").addEventListener("click", () => load(page + 1));
byId("closeClient").addEventListener("click", () => {
  editorVersion++;
  editor.hidden = caseForm.hidden = true;
  byId("practiceClientAi").hidden = true;
  byId("practiceClientSummary").hidden = true;
  interactionForm.hidden = true;
  byId("newClient").focus();
});

caseForm.addEventListener("submit", async event => {
  event.preventDefault();
  const version = editorVersion;
  const url = `${endpoint}/${editedId}`;
  event.submitter.disabled = true;
  try {
    await request(url + "/case", "PUT", { caseId: caseForm.elements.caseId.value });
    const { history, cases } = await request(url);
    if (version !== editorVersion) return;
    renderHistory(history);
    await showCases(cases);
  } catch (error) {
    if (version !== editorVersion) return;
    caseStatus.textContent = error.message;
    event.submitter.disabled = false;
  }
});

editor.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.submitter;
  const version = editorVersion;
  const payload = Object.fromEntries(new FormData(editor));
  payload.archived = payload.archived === "true";
  if (payload.archived && !wasArchived && !window.confirm("Переместить карточку клиента в архив?")) return;
  payload.tags = payload.tags.split(",").map(tag => tag.trim()).filter(Boolean);
  submit.disabled = true;
  saveStatus.textContent = "Сохранение…";
  try {
    const result = await request(editedId ? `${endpoint}/${editedId}` : endpoint, editedId ? "PUT" : "POST", payload);
    if (version === editorVersion) {
      editedId = result.client.id;
      interactionForm.hidden = false;
      byId("clientEditorHeading").textContent = "Карточка клиента";
      wasArchived = Boolean(result.client.archived_at);
      renderHistory([result.activity, ...clientHistory].slice(0, 50));
      saveStatus.textContent = "Карточка сохранена.";
      if (caseForm.hidden) showCases();
      clientSummary();
      if (wasArchived) {
        caseForm.elements.caseId.disabled = caseForm.querySelector("button").disabled = true;
        caseStatus.textContent = "Карточка в архиве.";
      }
    }
    await load();
  } catch (error) {
    if (version === editorVersion) saveStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

const guide = byId("practiceGuide");
interactionForm.addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  const version = editorVersion;
  button.disabled = true;
  try {
    const record = await request(`${endpoint}/${editedId}/interactions`, "POST", { detail: interactionForm.elements.detail.value });
    if (version !== editorVersion) return;
    interactionForm.reset();
    renderHistory([record, ...clientHistory].slice(0,50));
    interactionStatus.textContent = "Взаимодействие добавлено.";
  } catch (error) {
    if (version === editorVersion) interactionStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
const guideSteps = [
  ["Clients", "Создайте клиента", "Нажмите «Добавить клиента», укажите RP-имя и сохраните карточку. Перенос в архив доступен в той же карточке."],
  ["Cases", "Откройте дело", "Укажите название, клиента и обстоятельства. В Kanban можно менять этап. В сохранённой карточке есть юридический ИИ."],
  ["Finance", "Учтите оплату", "Зарегистрируйте услугу в RP. Записывайте каждую оплату отдельной суммой, чтобы видеть остаток."],
  ["Tasks", "Запланируйте заседание", "Создайте задачу типа «Судебное заседание». Запись появится в календаре, а напоминание — в уведомлениях."],
  ["Documents", "Подготовьте документ", "Выберите шаблон, при необходимости свяжите документ с делом и сохраните. Для выгрузки используйте «Печать / PDF»."],
  ["Cases", "Сохраните результат Live Assistant", "В Live Assistant выберите клиента и дело. Чтобы добавить распознанный текст, отметьте флажок и нажмите «Сохранить в дело»."]
];

function guideStep(index) {
  const [panel, title, body] = guideSteps[index];
  const next = element("button", index + 1 < guideSteps.length ? "Далее" : "Завершить", { type: "button", class: "primary" });
  const close = element("button", "Закрыть обучение", { type: "button", class: "secondary" });
  close.addEventListener("click", () => { guide.hidden = true; byId("practiceStartGuide").focus(); });
  next.addEventListener("click", () => index + 1 < guideSteps.length ? guideStep(index + 1) : close.click());
  byId("practice" + panel + "Tab").click();
  guide.replaceChildren(element("h2", title), element("p", body), next, close);
  guide.hidden = false;
  next.focus();
}

byId("practiceStartGuide").addEventListener("click", () => guideStep(0));

export function openView() {
  const panel = new URL(location.href).searchParams.get("practice");
  if (panel === "government-draft") {
    const draft = takeCrmDraft();
    if (draft?.kind === "case") return showCasesView(undefined,undefined,true,draft);
    if (draft?.kind === "service") return openGovernmentService(draft);
    if (draft?.kind === "client") {
      byId("practiceClientsTab").click();
      edit({ rp_name:draft.name,notes:draft.description });
    }
    return load(page);
  }
  if (panel === "tasks") return showTasks();
  if (panel === "documents") return showDocuments();
  if (panel === "overview") {
    byId("practiceOverviewTab").click();
    return load(page);
  }
  if (byId("practiceOverviewTab").getAttribute("aria-pressed") === "true") void showOverview();
  return load(page);
}
