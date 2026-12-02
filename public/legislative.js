import { byId, element } from "./workspace-common.js";

const isOwner = location.pathname === "/owner/legislative";
const isGovernment = location.pathname === "/government-assistant";
const isStudio = isGovernment || ["/legislative-studio", "/legislative-studio/reviews"].includes(location.pathname);
const base = isOwner ? "/api/owner/legislative" : "/api/legislative";
const labels = { received: "Актуальность не подтверждена", pending: "Ожидает подтверждения", confirmed: "Подтверждена",
  archived: "Архив", withdrawn: "Закрытый архив" };
const changeLabels = { changed: "Изменено", removed: "Удалено", added: "Добавлено", exceptions: "Исключения", powers: "Полномочия", deadlines: "Сроки" };
const status = byId("status");
const params = new URLSearchParams(location.search);
let favorites = [];

const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function request(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) });
  if (response.status === 204) return null;
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || `Ошибка запроса (${response.status}).`);
  return result;
}
const node = (tag, text, attrs) => element(tag, text, attrs);
const link = (text, href) => node("a", text, { href });
const position = (sha, anchor = "") => location.pathname + "?revision=" + sha + (anchor ? "#" + anchor : "");
const say = text => { status.textContent = text; };
const guarded = fn => async event => {
  event?.preventDefault();
  const control = event?.submitter || (event?.currentTarget?.tagName === "BUTTON" ? event.currentTarget : null);
  if (control) control.disabled = true;
  try { say(""); await fn(event); } catch (error) { say(error.message); }
  finally { if (control) control.disabled = false; }
};
const button = (text, action) => {
  const result = node("button", text, { type: "button" });
  result.addEventListener("click", guarded(action));
  return result;
};
const list = children => {
  const result = node("ul");
  for (const child of children) { const item = node("li"); item.append(child); result.append(item); }
  return result;
};
const details = (label, ...children) => {
  const item = node("details");
  item.append(node("summary", label), ...children);
  return item;
};
function renderFavorites() {
  byId("favorites").replaceChildren(...favorites.map(item => {
    const li = node("li");
    li.append(link(item.reference || `Редакция ${item.sha256.slice(0, 12)} · ${item.anchor}`, position(item.sha256, item.anchor)));
    return li;
  }));
}

function renderSources(sources) {
  const groups = ["OOC", "IC"].map(kind => {
    const section = node("section");
    const grid = node("div", null, { class: "source-list" });
    for (const source of sources.filter(item => item.kind === kind)) {
      const card = node("article");
      const heading = node("h3");
      heading.append(link(source.title, position(source.sha256)));
      card.append(heading, node("p", [source.category, source.server, labels[source.status]].filter(Boolean).join(" · ")));
      grid.append(card);
    }
    section.append(node("h2", kind === "OOC" ? "OOC · Правила проекта" : "IC · Законодательство штата"), grid);
    return section;
  });
  byId("sources").replaceChildren(...groups);
}

async function loadCatalog(query = "") {
  const response = await request(base + (query ? "?q=" + encodeURIComponent(query) : ""));
  if (isOwner) return renderSources(response);
  favorites = response.favorites;
  renderFavorites();
  renderSources(response.sources);
  const container = byId("results");
  container.replaceChildren();
  if (query) container.append(node("h2", "Результаты поиска"), response.results.length
    ? list(response.results.map(result => link(`${result.sourceKind} · ${result.reference}`, position(result.revision, result.anchor))))
    : node("p", "Совпадений нет."));
}

function compareForm(current, revisions) {
  const panel = node("div");
  if (revisions.length < 2) return panel;
  const form = node("form");
  const previous = node("select", null, { name: "before", "aria-label": "Предыдущая редакция" });
  for (const item of revisions.filter(item => item.sha256 !== current)) {
    previous.append(node("option", labels[item.status] + " · " + item.sha256.slice(0, 12), { value: item.sha256 }));
  }
  form.append(previous, node("button", "Сравнить с открытой редакцией"));
  const report = node("div");
  form.addEventListener("submit", guarded(async () => {
    const result = await request(base + "/compare?" + new URLSearchParams({ before: previous.value, after: current }));
    report.replaceChildren(node("p", result.changes.length ? "Изменения" : "Изменений в положениях нет."));
    for (const change of result.changes) {
      report.append(details(changeLabels[change.type] + " · " + (change.after || change.before).reference,
        node("p", [...change.topics.map(topic => changeLabels[topic]), ...change.related].join(" · ")),
        node("pre", change.before?.text || ""), node("pre", change.after?.text || "")));
    }
    if (result.recheckSuggested) report.append(link("Повторно проверить законопроект", "/legislative-studio"));
  }));
  panel.append(form, report);
  return panel;
}

async function openRevision(sha) {
  const { source, original, provisions, revisions, history, legacy } = await request(base + "/revisions/" + encodeURIComponent(sha));
  const container = byId("document");
  const metadata = [source.kind, labels[source.status], source.server, source.signed_date && "Подписан " + source.signed_date,
    source.governor && "Губернатор " + source.governor, source.signature && "Подпись " + source.signature,
    source.approved && "Утверждён " + source.approved, source.effective && "Вступление в силу " + source.effective,
    source.path, "SHA‑256 " + source.sha256];
  container.replaceChildren(node("h2", source.title), node("p", metadata.filter(Boolean).join(" · ")));
  if (source.notes?.length) container.append(details("Требует уточнения", list(source.notes)));
  if (source.publications.length) container.append(details("Даты публикаций", list(source.publications.map(item => item.label))));
  const urls = [...new Set([source.url, ...source.links])].filter(url => /^https?:\/\//iu.test(url || ""));
  if (urls.length) container.append(details("Ссылки из источника", list(urls.map(url => link(url, url)))));
  if (!["pending", "withdrawn"].includes(source.status)) container.append(link("Скачать оригинал", "/api/legislative/revisions/" + sha + "/original"));
  container.append(details("Оригинальный текст", button("Копировать оригинал", () => navigator.clipboard.writeText(original)), node("pre", original)));
  container.append(details("История редакций", list(revisions.map(item => link(labels[item.status] + " · " +
    new Date(item.created_at).toLocaleDateString("ru") + " · " + item.sha256.slice(0, 12), position(item.sha256))))));
  container.append(compareForm(sha, revisions));
  if (legacy) container.append(details("Сравнение с прежней записью · " + legacy.name,
    ...legacy.changes.filter(change => change.status !== "unchanged" || change.moved).map(change =>
      details(changeLabels[change.status] || "Перенесено", node("pre", change.before?.text || ""), node("pre", change.after?.text || "")))));
  if (isOwner) {
    const controls = node("div");
    const change = async (action, data = {}) => {
      const result = await request(base + "/revisions/" + sha, json("PATCH", { action, ...data }));
      await loadCatalog();
      await openRevision(sha);
      if (result.recheckSuggested) say("Источник обновлён. Повторите проверку связанных законопроектов в Legislative Studio.");
    };
    if (source.status !== "confirmed") controls.append(button("Подтвердить актуальность и опубликовать", () => change("confirm")));
    if (["received", "confirmed", "pending"].includes(source.status)) controls.append(button("Архивировать", () => change("archive")));
    controls.append(button("Переиндексировать", () => change("reindex")));
    const form = node("form");
    for (const [name, title, type] of [["category", "Категория", "text"], ["server", "Сервер", "text"],
      ["approved", "Дата утверждения", "date"], ["effective", "Дата вступления в силу", "date"]]) {
      const label = node("label", title);
      label.append(node("input", null, { name, type, value: source[name] || (name === "category" ? source.title : "") }));
      form.append(label);
    }
    form.append(node("button", "Сохранить реквизиты"));
    form.addEventListener("submit", guarded(() => change("metadata", Object.fromEntries(new FormData(form)))));
    container.append(controls, form, details("Журнал изменений", list(history.map(item => item.action + " · " + new Date(item.created_at).toLocaleString("ru")))));
  }
  container.append(details("Оглавление", list(provisions.map(entry => link(entry.reference, "#" + entry.id)))));
  for (const entry of provisions) {
    const article = node("article", null, { id: entry.id });
    article.append(node("h3", entry.reference), node("pre", entry.text), button("Копировать", () => navigator.clipboard.writeText(entry.text)));
    if (!isOwner) {
      const saved = () => favorites.some(item => item.sha256 === sha && item.anchor === entry.id);
      const favorite = button(saved() ? "Убрать из избранного" : "В избранное", async () => {
        const next = !saved();
        await request(base + "/favorites/" + sha + "/" + entry.id, json("PUT", { saved: next }));
        favorites = favorites.filter(item => item.sha256 !== sha || item.anchor !== entry.id);
        if (next) favorites.push({ sha256: sha, anchor: entry.id, reference: entry.reference });
        favorite.textContent = next ? "Убрать из избранного" : "В избранное";
        renderFavorites();
      });
      article.append(favorite);
    }
    container.append(article);
  }
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

function renderReview(result, mode) {
  const report = byId("report");
  report.replaceChildren(node("h2", "Проверки"), list(result.coverage.map(item => `${item.label} · ${item.status}${item.reason ? " · " + item.reason : ""}`)));
  for (const [heading, findings] of [["Замечания", result.findings.filter(item => item.relation === "conflict")],
    ["Конфликты источников и вопросы актуальности", result.findings.filter(item => ["source-conflict", "uncertain"].includes(item.relation))]]) {
    if (!findings.length) continue;
    report.append(node("h2", heading));
    for (const finding of findings) {
      const item = node("article");
      item.append(node("h3", finding.category), node("p", finding.article), node("blockquote", finding.billQuote));
      for (const source of [finding.source, finding.second].filter(Boolean)) {
        item.append(source.href ? link(source.reference, source.href) : node("p", source.reference), node("blockquote", source.quote));
      }
      if (finding.otherQuote) item.append(node("blockquote", finding.otherQuote));
      for (const [label, value] of [["Объяснение", finding.explanation], ["Последствия", finding.consequences], ["Исправление", finding.fix],
        ["Уверенность", { low: "низкая", medium: "средняя", high: "высокая" }[finding.confidence]]]) {
        if (value) item.append(node("p", label + " · " + value));
      }
      report.append(item);
    }
  }
  if (result.sourceIssues.length) report.append(details("Источники с неподтверждённой применимостью", list(result.sourceIssues.map(item => item.href ? link(item.reference, item.href) : item.reference))));
  if (mode === "draft") {
    report.append(node("h2", "Предложения"));
    if (!result.proposals.length) report.append(node("p", "Недостаточно подтверждённых оснований для предложений."));
    for (const item of result.proposals) report.append(details(item.authority.reference, node("pre", item.text), node("blockquote", item.authority.quote), node("p", item.explanation)));
  }
  if (result.administration.length) report.append(node("h2", "Требуется согласование с администрацией RPM"), list(result.administration));
}

async function loadBills() {
  const rows = await request(base + "/bills");
  byId("bills").replaceChildren(...list(rows.map(bill => link(bill.title + (bill.recheckSuggested ? " · Повторить проверку" : ""),
    location.pathname + "?bill=" + bill.id))).children);
}

const title = isOwner ? "Управление источниками RPM" : isGovernment ? "Government Assistant" : isStudio ? "Legislative Studio" : "Правила проекта";
document.title = title + " · RPM";
byId("title").textContent = title;
byId("ownerBack").hidden = !isOwner && !isGovernment;
byId("catalog").hidden = isStudio;
byId("studio").hidden = !isStudio;
byId("owner").hidden = !isOwner;
byId("search").hidden = isOwner;
byId("saved").hidden = isOwner;
byId("search").addEventListener("submit", guarded(event => loadCatalog(event.currentTarget.elements.q.value.trim())));
byId("review").addEventListener("submit", guarded(async event => {
  const mode = event.submitter?.value || "review";
  const form = new FormData(event.currentTarget);
  say("Проверяю применимые источники…");
  renderReview(await request(base + "/review", json("POST", { ...Object.fromEntries(form), mode })), mode);
  await loadBills();
  say("");
}));
byId("upload").addEventListener("submit", guarded(async event => {
  const form = Object.fromEntries(new FormData(event.currentTarget));
  if (!form.file.size || form.file.size > 1000000) throw new Error("Выберите TXT до 1 МБ.");
  const bytes = new Uint8Array(await form.file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const result = await request(base, json("POST", { ...form, file: btoa(binary) }));
  location.href = position(result.sha256);
}));
if (!isStudio) guarded(async () => {
  await loadCatalog();
  if (params.get("revision")) await openRevision(params.get("revision"));
})();
else guarded(async () => {
  await loadBills();
  if (!params.get("bill")) return;
  const saved = await request(base + "/bills/" + encodeURIComponent(params.get("bill")));
  byId("review").elements.text.value = saved.bill;
  byId("review").elements.server.value = saved.server;
  renderReview(saved.report, saved.mode);
  if (saved.recheckSuggested) say("Источники изменились. Можно повторить проверку этого текста.");
})();
