import { byId, element, request } from "./workspace-common.js";
import { showPracticePanel } from "./practice-cases.js";

const endpoint = "/api/workspace/practice/documents";
const editor = byId("practiceDocumentEditor");
const fields = editor.elements;
const templates = {
  complaint: ["Жалоба", "Адресат\nЗаявитель\n\nОбстоятельства\n\nПравовые основания\n\nТребования\n\nПриложения"],
  claim: ["Исковое заявление", "Суд\nИстец\nОтветчик\n\nОбстоятельства\n\nТребования и основания\n\nДоказательства\n\nПриложения"],
  agreement: ["Договор оказания юридических услуг", "Стороны\n\nПредмет договора\n\nСтоимость в RP и порядок оплаты\n\nСроки\n\nОбязательства сторон"],
  petition: ["Ходатайство", "Адресат\nУчастник\nНомер дела\n\nОбстоятельства\n\nПросьба\n\nПравовые основания"],
  other: ["Иной документ", ""]
};
let clientFilter = "";
let caseFilter = "";
let editingId;
let clients = [];
let cases = [];
let revision = 0;

function fill(input, entries, value) {
  input.replaceChildren(...entries.map(([key, label]) => element("option", label, { value: key })));
  input.value = value;
}

function selectCase(value = "") {
  fill(fields.caseId, [["","Без дела"], ...cases.filter(item => !fields.clientId.value || item.client_id === fields.clientId.value)
    .map(item => [item.id,item.title || "Без названия"])], value);
}

function edit(item = {}) {
  editingId = item.id;
  fill(fields.kind, Object.entries(templates).map(([key, [label]]) => [key,label]), item.kind || "other");
  fill(fields.clientId, [["","Без клиента"], ...clients.map(client => [client.id,client.rp_name])], item.client_id || clientFilter);
  selectCase(item.case_id || caseFilter);
  fields.title.value = item.title || "";
  fields.body.value = item.body || "";
  fields.discordUrl.value = item.discord_url || "";
  byId("practiceDocumentSaveStatus").textContent = "";
  editor.hidden = false;
  fields.title.focus();
}

function print(item) {
  const output = window.open("", "_blank");
  if (!output) return;
  output.opener = null;
  output.document.title = item.title;
  const heading = output.document.createElement("h1");
  heading.textContent = item.title;
  const body = output.document.createElement("pre");
  body.style.whiteSpace = "pre-wrap";
  body.textContent = item.body;
  output.document.body.append(heading, body);
  output.focus();
  output.print();
}

export async function showDocuments(clientId = "", caseId = "") {
  const token = ++revision;
  clientFilter = clientId;
  caseFilter = caseId;
  showPracticePanel("Documents");
  editor.hidden = true;
  byId("practiceAllDocuments").hidden = !clientId && !caseId;
  const status = byId("practiceDocumentsStatus");
  const list = byId("practiceDocumentList");
  const create = byId("practiceNewDocument");
  create.disabled = true;
  status.textContent = "Загрузка документов…";
  list.replaceChildren();
  try {
    const query = new URLSearchParams();
    if (caseId) query.set("caseId",caseId);
    else if (clientId) query.set("clientId",clientId);
    const [items, loadedClients, loadedCases] = await Promise.all([
      request(endpoint + "?" + query),
      request("/api/workspace/practice/client-options"), request("/api/workspace/practice/case-options")
    ]);
    if (token !== revision) return;
    clients = loadedClients;
    cases = loadedCases;
    list.replaceChildren(...items.map(item => {
      const card = element("article", null, { class: "panel practice-case" });
      const open = element("button", "Открыть документ", { type: "button", class: "secondary" });
      const pdf = element("button", "Печать / PDF", { type: "button", class: "secondary" });
      open.addEventListener("click", () => edit(item));
      pdf.addEventListener("click", () => print(item));
      card.append(element("h3", item.title), element("p", templates[item.kind][0]), open, pdf);
      if (item.discord_url) card.append(element("a", "Материалы в Discord", { href: item.discord_url, target: "_blank", rel: "noopener noreferrer" }));
      return card;
    }));
    create.disabled = false;
    status.textContent = items.length ? "" : "Документов пока нет.";
    return true;
  } catch (error) {
    if (token === revision) status.textContent = error.message;
  }
}

document.addEventListener("rpm-practice-document-draft", async event => {
  const draft = event.detail;
  if (await showDocuments(draft.client_id || "")) edit(draft);
});

byId("practiceDocumentsTab").addEventListener("click", () => showDocuments());
byId("practiceAllDocuments").addEventListener("click", () => showDocuments());
byId("practiceNewDocument").addEventListener("click", () => edit());
byId("practiceCloseDocument").addEventListener("click", () => { editor.hidden = true; });
fields.clientId.addEventListener("change", () => selectCase());
fields.kind.addEventListener("change", () => {
  const [title, body] = templates[fields.kind.value];
  if (!fields.title.value && fields.kind.value !== "other") fields.title.value = title;
  if (!fields.body.value) fields.body.value = body;
});
editor.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.submitter;
  const id = editingId;
  submit.disabled = true;
  try {
    await request(id ? `${endpoint}/${id}` : endpoint, id ? "PUT" : "POST", Object.fromEntries(new FormData(editor)));
    await showDocuments(clientFilter, caseFilter);
  } catch (error) {
    byId("practiceDocumentSaveStatus").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
