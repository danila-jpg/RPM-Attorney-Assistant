import { byId, element, request } from "./workspace-common.js";
import { serviceKinds } from "./practice-options.js";
import { showCasesView, showPracticePanel } from "./practice-cases.js";
import { createTaskFromOverview } from "./practice-tasks.js";

const endpoint = "/api/workspace/practice/finance";
const editor = byId("practiceServiceEditor");
const list = byId("practiceServiceList");
const periodForm = byId("practicePeriod");
const statuses = { unpaid: "Не оплачено", partial: "Частично оплачено", paid: "Оплачено", overdue: "Просрочено", cancelled: "Отменено" };
const dayFormat = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Europe/Riga" });
const money = amount => BigInt(amount).toLocaleString("ru-RU") + " RP";
let services = [];
let loading = 0;
const paymentAttempts = new Map();

function field(parent, name, label, input) {
  input.name = name;
  const wrapper = element("label", label);
  wrapper.append(input);
  parent.append(wrapper);
  return input;
}

function select(items, placeholder) {
  const input = element("select");
  input.append(element("option", placeholder, { value: "" }),
    ...items.map(([id, label]) => element("option", label, { value: id })));
  return input;
}

async function openEditor(prefill) {
  const status = byId("practiceServiceStatus");
  const fields = byId("practiceServiceFields");
  const save = editor.querySelector("[type=submit]");
  editor.hidden = false;
  save.disabled = true;
  status.textContent = "Загрузка клиентов и дел…";
  fields.replaceChildren();
  try {
    const [clients, cases] = await Promise.all([
      request("/api/workspace/practice/client-options"), request("/api/workspace/practice/case-options")
    ]);
    const client = field(fields, "clientId", "Клиент", select(
      clients.filter(item => !item.archived_at).map(item => [item.id, item.rp_name]), "Выберите клиента"));
    client.required = true;
    const related = field(fields, "caseId", "Дело по услуге", select([], "Без дела"));
    client.addEventListener("change", () => related.replaceChildren(...select(
      cases.filter(item => item.client_id === client.value).map(item => [item.id, item.title]), "Без дела").options));
    const kind = field(fields, "kind", "Вид услуги", select(Object.entries(serviceKinds), "Выберите услугу"));
    kind.required = true;
    const title = field(fields, "title", "Название услуги", element("input", null, { required: "", maxlength: 200 }));
    kind.addEventListener("change", () => { if (!title.value) title.value = serviceKinds[kind.value] || ""; });
    const description = field(fields, "description", "Описание", element("textarea", null, { maxlength: 8000 }));
    if (prefill?.title) {
      kind.value = "detention";
      title.value = prefill.title;
      description.value = prefill.description;
      const matching = clients.filter(item => !item.archived_at && item.rp_name === prefill.name);
      client.value = matching.length === 1 ? matching[0].id : "";
      client.dispatchEvent(new Event("change"));
    }
    field(fields, "price", "Стоимость (RP)", element("input", null, { required: "", inputmode: "numeric", pattern: "[1-9][0-9]{0,17}" }));
    field(fields, "providedOn", "Дата оказания", element("input", null, { type: "date", required: "" })).value = dayFormat.format(new Date());
    field(fields, "dueOn", "Срок оплаты", element("input", null, { type: "date", required: "" }));
    save.disabled = !clients.some(item => !item.archived_at);
    status.textContent = save.disabled ? "Сначала создайте клиента." : "";
  } catch (error) {
    status.textContent = error.message;
  }
}

export function openGovernmentService(draft) {
  showPracticePanel("Finance");
  void load("Finance");
  return openEditor(draft);
}

function serviceCard(service) {
  const card = element("article", null, { class: "panel practice-case" });
  card.append(element("h3", service.title), element("p", `${service.rp_name} · ${statuses[service.status]}`),
    element("p", `Стоимость ${money(service.amount)} · Оплачено ${money(service.paid)} · Остаток ${money(service.balance)}`),
    element("p", `Срок оплаты ${service.due_on}`));
  if (service.description) card.append(element("p", service.description));
  if (service.payments.length) {
    const history = element("ul");
    history.append(...service.payments.map(payment => element("li", `${dayFormat.format(new Date(payment.paid_at))} · ${money(payment.amount)}`)));
    card.append(history);
  }
  if (BigInt(service.balance) > 0n) {
    const form = element("form", null, { class: "practice-actions" });
    const input = field(form, "value", "Оплата (RP)", element("input", null, {
      inputmode: "numeric", required: "", pattern: "[1-9][0-9]{0,17}"
    }));
    const submit = element("button", "Записать оплату", { type: "submit", class: "secondary" });
    const feedback = element("p", "", { role: "status" });
    form.append(submit, feedback);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const value = input.value;
      const cached = paymentAttempts.get(service.id);
      const paymentId = cached?.value === value ? cached.paymentId : crypto.randomUUID();
      paymentAttempts.set(service.id, { value, paymentId });
      submit.disabled = true;
      try {
        await request(`${endpoint}/${service.id}/payments`, "POST", { paymentId, value });
        paymentAttempts.delete(service.id);
        feedback.textContent = "Оплата записана.";
        await load("Finance");
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    });
    card.append(form);
  }
  if (service.status !== "cancelled" && !service.payments.length) {
    const cancel = element("button", "Отменить услугу", { type: "button", class: "secondary" });
    const feedback = element("p", "", { role: "status" });
    cancel.addEventListener("click", async () => {
      if (!window.confirm("Отменить неоплаченную услугу?")) return;
      cancel.disabled = true;
      try {
        await request(`${endpoint}/${service.id}/cancel`, "POST", {});
        await load("Finance");
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        cancel.disabled = false;
      }
    });
    card.append(cancel, feedback);
  }
  return card;
}

function period(form = periodForm) {
  const fields = form.elements;
  const selected = fields.period.value;
  fields.from.disabled = fields.to.disabled = selected !== "custom";
  if (selected === "custom") return [fields.from.value, fields.to.value];
  if (selected === "all") return ["", ""];
  const today = dayFormat.format(new Date());
  if (selected === "today") return [today, today];
  if (selected === "month") return [today.slice(0, 7) + "-01", today];
  if (selected === "year") return [today.slice(0, 4) + "-01-01", today];
  const monday = new Date(today + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return [monday.toISOString().slice(0, 10), today];
}

function chart(target, title, entries, format) {
  target.append(element("h3", title));
  if (!entries.length) {
    target.append(element("p", "За выбранный период данных нет."));
    return;
  }
  const maximum = entries.reduce((max, [, value]) => value > max ? value : max, 1n);
  for (const [label, value] of entries) {
    const wrapper = element("label", `${label} · ${format(value)}`, { class: "practice-chart-row" });
    wrapper.append(element("progress", null, { max: 1000, value: (value * 1000n / maximum).toString() }));
    target.append(wrapper);
  }
}

function renderAnalytics() {
  const [from, to] = period();
  const metrics = byId("practiceMetrics");
  const charts = byId("practiceCharts");
  const status = byId("practiceAnalyticsStatus");
  metrics.replaceChildren();
  charts.replaceChildren();
  if (from && to && from > to) {
    status.textContent = "Начало периода должно быть раньше окончания.";
    byId("practicePeriodCsv").hidden = true;
    return;
  }
  byId("practicePeriodCsv").hidden = false;
  byId("practicePeriodCsv").href = endpoint + "/export?" + new URLSearchParams({ from, to });
  const inPeriod = day => (!from || day >= from) && (!to || day <= to);
  const sum = rows => rows.reduce((total, value) => total + BigInt(value), 0n);
  const active = services.filter(item => item.status !== "cancelled");
  const selected = active.filter(item => inPeriod(item.provided_on));
  const received = [];
  const daily = new Map();
  const kinds = new Map();
  const popular = new Map();
  for (const service of selected) popular.set(service.kind, (popular.get(service.kind) || 0n) + 1n);
  for (const service of services) for (const payment of service.payments) {
    const day = dayFormat.format(new Date(payment.paid_at));
    if (!inPeriod(day)) continue;
    const value = BigInt(payment.amount);
    received.push(value);
    daily.set(day, (daily.get(day) || 0n) + value);
    kinds.set(service.kind, (kinds.get(service.kind) || 0n) + value);
  }
  const values = [
    ["Заработок за всё время", money(sum(services.map(service => service.paid)))],
    ["Доход за период", money(sum(received))],
    ["Ожидаемые платежи", money(sum(active.map(service => service.balance)))],
    ["Просроченные платежи", money(sum(active.filter(service => service.status === "overdue").map(service => service.balance)))],
    ["Средняя стоимость услуг периода", selected.length ? money(sum(selected.map(service => service.amount)) / BigInt(selected.length)) : "—"],
    ["Полностью оплаченные услуги периода", String(selected.filter(service => service.status === "paid").length)]
  ];
  for (const [label, value] of values) {
    const card = element("article", null, { class: "panel" });
    card.append(element("h3", label), element("p", value));
    metrics.append(card);
  }
  status.textContent = services.length ? "" : "Пока нет зарегистрированных услуг.";
  chart(charts, "Динамика доходов", [...daily].sort(([a], [b]) => a.localeCompare(b)), money);
  chart(charts, "Доходы по категориям", [...kinds].map(([kind, value]) => [serviceKinds[kind], value]), money);
  chart(charts, "Популярные виды услуг", [...popular].sort((a, b) => a[1] < b[1] ? 1 : -1)
    .map(([kind, value]) => [serviceKinds[kind], value]), String);
}

async function load(panel) {
  const token = ++loading;
  const status = byId(panel === "Finance" ? "practiceFinanceStatus" : "practiceAnalyticsStatus");
  status.textContent = "Загрузка финансов…";
  try {
    const data = await request(endpoint);
    if (token !== loading) return;
    services = data;
    if (panel === "Analytics") return renderAnalytics();
    list.replaceChildren(...services.map(serviceCard));
    status.textContent = services.length ? "" : "Пока нет зарегистрированных услуг.";
  } catch (error) {
    if (token === loading) status.textContent = error.message;
  }
}

for (const panel of ["Finance", "Analytics"]) byId("practice" + panel + "Tab").addEventListener("click", () => {
  showPracticePanel(panel);
  load(panel);
});
const overview = byId("practiceOverviewPeriod");
let overviewVersion = 0;

export async function showOverview() {
  const version = ++overviewVersion;
  const status = byId("practiceOverviewStatus");
  const [from, to] = period(overview);
  if (from && to && from > to) {
    status.textContent = "Проверьте даты периода.";
    return;
  }
  status.textContent = "Загрузка обзора…";
  try {
    const { metrics, upcoming, activity } = await request("/api/workspace/practice/overview?" + new URLSearchParams({ from, to }));
    if (version !== overviewVersion) return;
    const metricsList = [
      ["Активные клиенты", metrics.active_clients, "◎"], ["Открытые дела", metrics.open_cases, "▤"],
      ["Завершённые дела", metrics.completed_cases, "✓"], ["Доход за период", money(metrics.income), "↗"],
      ["К получению", money(metrics.unpaid), "◷"], ["Просроченные задачи", metrics.overdue_tasks, "!"]
    ];
    byId("practiceOverviewMetrics").replaceChildren(...metricsList.map(([title, value, icon]) => {
      const card = element("article", null, { class: "practice-metric" });
      card.append(element("span", icon, { class: "practice-metric-icon", "aria-hidden": "true" }),
        element("h3", title), element("p", value));
      return card;
    }));
    byId("practiceUpcoming").replaceChildren(...(upcoming.length ? upcoming.map(item => element("li",
      `${item.date_only ? dayFormat.format(new Date(item.starts_at)) : new Date(item.starts_at).toLocaleString("ru-RU")} · ${item.category === "court" ? "Заседание" : "Встреча"} · ${item.title}`))
      : [element("li", "В календаре нет предстоящих встреч и заседаний.", { class: "practice-empty" })]));
    const actions = { created: "Карточка создана", updated: "Карточка обновлена", archived: "Карточка в архиве",
      case_linked: "Дело привязано", service_created: "Услуга зарегистрирована", payment_received: "Оплата получена",
      service_cancelled: "Услуга отменена", interaction: "Взаимодействие" };
    byId("practiceActivity").replaceChildren(...(activity.length ? activity.map(item => element("li",
      `${new Date(item.created_at).toLocaleString("ru-RU")} · ${item.rp_name} · ${actions[item.action] || item.action}`))
      : [element("li", "За выбранный период действий пока нет.", { class: "practice-empty" })]));
    status.textContent = "";
  } catch (error) {
    if (version === overviewVersion) status.textContent = error.message;
  }
}

byId("practiceOverviewTab").addEventListener("click", () => { showPracticePanel("Overview"); showOverview(); });
byId("practiceOverview").querySelectorAll("[data-practice-create]").forEach(button => {
  button.addEventListener("click", () => {
    if (button.dataset.practiceTab === "Cases") return showCasesView(undefined, undefined, true);
    if (button.dataset.practiceTab === "Tasks") return createTaskFromOverview();
    byId("practice" + button.dataset.practiceTab + "Tab").click();
    byId(button.dataset.practiceCreate).click();
  });
});
overview.addEventListener("change", showOverview);
overview.addEventListener("submit", event => { event.preventDefault(); showOverview(); });
byId("practiceNewService").addEventListener("click", openEditor);
byId("practiceCloseService").addEventListener("click", () => { editor.hidden = true; });
periodForm.addEventListener("change", renderAnalytics);
periodForm.addEventListener("submit", event => { event.preventDefault(); renderAnalytics(); });
editor.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.submitter;
  const status = byId("practiceServiceStatus");
  submit.disabled = true;
  try {
    await request(endpoint, "POST", Object.fromEntries(new FormData(editor)));
    editor.hidden = true;
    await load("Finance");
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
