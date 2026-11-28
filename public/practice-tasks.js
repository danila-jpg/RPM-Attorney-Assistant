import { byId, element, request } from "./workspace-common.js";
import { priorities, taskKinds, taskStatuses } from "./practice-options.js";
import { showPracticePanel } from "./practice-cases.js";

const endpoint = "/api/workspace/practice/tasks";
const editor = byId("practiceTaskEditor");
const feedback = byId("practiceTaskSaveStatus");
const fields = editor.elements;
let clients = [];
let cases = [];
let selectedId;
let revision = 0;

function fill(select, entries, active) {
  select.replaceChildren(...entries.map(([value, title]) => element("option", title, { value })));
  select.value = active;
}

function fillCases(selected = "") {
  fill(fields.caseId, [["", "Без дела"], ...cases.filter(item => !fields.clientId.value || item.client_id === fields.clientId.value)
    .map(item => [item.id, item.title || "Без названия"])], selected);
}

function edit(task = {}) {
  selectedId = task.id;
  editor.reset();
  fields.title.value = task.title || "";
  fields.description.value = task.description || "";
  if (task.starts_at) {
    const date = new Date(task.starts_at);
    fields.startsAt.value = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
  }
  fill(fields.kind, Object.entries(taskKinds), task.kind || "personal");
  fill(fields.priority, Object.entries(priorities), task.priority || "normal");
  fill(fields.status, Object.entries(taskStatuses), task.status || "open");
  fill(fields.clientId, [["", "Без клиента"], ...clients.map(item => [item.id,item.rp_name])], task.client_id || "");
  fillCases(task.case_id || "");
  feedback.textContent = "";
  editor.hidden = false;
  fields.title.focus();
}

async function load() {
  const current = ++revision;
  const status = byId("practiceTasksStatus");
  const create = byId("practiceNewTask");
  create.disabled = true;
  status.textContent = "Загрузка задач…";
  try {
    const [tasks, visibleClients, visibleCases] = await Promise.all([request(endpoint),
      request("/api/workspace/practice/client-options"), request("/api/workspace/practice/case-options")]);
    if (current !== revision) return;
    clients = visibleClients;
    cases = visibleCases;
    const names = new Map(clients.map(item => [item.id,item.rp_name]));
    byId("practiceTaskList").replaceChildren(...tasks.map(task => {
      const card = element("article", null, { class: "panel practice-case" });
      const open = element("button", "Открыть задачу", { type: "button", class: "secondary" });
      open.addEventListener("click", () => edit(task));
      const deadline = new Date(task.starts_at);
      const overdue = ["open","doing"].includes(task.status) && +deadline < Date.now();
      card.append(element("h3", task.title), element("p", [taskKinds[task.kind], taskStatuses[task.status],
        priorities[task.priority], names.get(task.client_id)].filter(Boolean).join(" · ")),
      element("p", (overdue ? "Просрочено · " : "") + deadline.toLocaleString("ru-RU")), open);
      return card;
    }));
    create.disabled = false;
    status.textContent = tasks.length ? "" : "Задач пока нет.";
  } catch (error) {
    if (current === revision) status.textContent = error.message;
  }
}

export function showTasks() {
  showPracticePanel("Tasks");
  return load();
}

export async function createTaskFromOverview() {
  await showTasks();
  if (byId("practiceTasks").hidden || byId("practiceNewTask").disabled) return;
  edit();
}

byId("practiceTasksTab").addEventListener("click", showTasks);
byId("practiceNewTask").addEventListener("click", () => edit());
byId("practiceCloseTask").addEventListener("click", () => { editor.hidden = true; });
fields.clientId.addEventListener("change", () => fillCases());
editor.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.submitter;
  const payload = Object.fromEntries(new FormData(editor));
  const date = new Date(payload.startsAt);
  if (!Number.isFinite(+date)) {
    feedback.textContent = "Укажите корректный срок.";
    return;
  }
  payload.startsAt = date.toISOString();
  submit.disabled = true;
  try {
    const id = selectedId;
    await request(id ? `${endpoint}/${id}` : endpoint, id ? "PUT" : "POST", payload);
    editor.hidden = true;
    await load();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
