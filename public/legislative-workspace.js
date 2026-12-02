import { element } from "./workspace-common.js";

const studio = document.getElementById("legislative");
const $ = id => studio.querySelector("#" + CSS.escape("ls-" + id));
const api = "/api/legislative-workspace";
const statuses = { draft: "Черновик", review: "На рассмотрении", changes: "Требует доработки",
  ready: "Готов к утверждению", approved: "Утверждён", published: "Опубликован", archived: "Архивирован" };
const topics = { authority: "Полномочия", rights: "Права", duties: "Обязанности", penalty: "Наказания", deadline: "Сроки", exception: "Исключения" };
const levels = { high: "высокая", medium: "средняя", low: "низкая" };
let role, draft, report = {}, sources = [], timer, queue = Promise.resolve(), changed = false;
let history = [], projects = [];
const reports = new Map();
const rejected = new WeakSet();
const e = (tag, text, attrs) => element(tag, text, attrs);
const message = text => { $("message").textContent = text; };

async function request(path, method = "GET", data, timeout = 12000) {
  const response = await fetch(path, { method, signal: AbortSignal.timeout(timeout),
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || `Ошибка запроса (${response.status}).`);
  return result;
}

function action(button, handler) {
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { message(""); await handler(); } catch (error) { message(error.message); }
    finally { button.disabled = false; }
  });
  return button;
}
const button = (text, fn) => action(e("button", text, { type: "button" }), fn);
const option = (value, label) => e("option", label, { value });
const userCanEdit = () => role !== "observer" && draft && ["draft", "changes"].includes(draft.status);
const current = () => ({ title: $("title").value, body: $("body").value, baseline: $("baseline").value,
  explanation: $("explanation").value, effective: $("effective").value || null, shared: $("shared").checked });

function save() {
  clearTimeout(timer);
  if (!draft || !changed || !userCanEdit()) return queue;
  const id = draft.id;
  queue = queue.catch(() => {}).then(async () => {
    if (!changed || draft?.id !== id) return;
    const snapshot = current();
    const updated = await request(api + "/drafts/" + id, "PATCH", { ...snapshot, version: draft.version });
    draft = { ...draft, ...updated };
    const project = projects.find(item => item.id === id);
    if (project) Object.assign(project,{version:updated.version,title:snapshot.title,updated_at:updated.updated_at,
      chapters:(snapshot.body.match(/^[^\S\n]*Глава\s/gimu)||[]).length,articles:(snapshot.body.match(/^[^\S\n]*Статья\s/gimu)||[]).length});
    renderProjects();
    changed = JSON.stringify(snapshot) !== JSON.stringify(current());
    message("Черновик сохранён.");
  });
  return queue;
}

function edit() {
  changed = true;
  clearTimeout(timer);
  timer = setTimeout(() => save().catch(error => message(error.message)), 1000);
  renderOutline();
  renderAnalysisStatus();
}

function renderAnalysisStatus() {
  const status = $("analysis-date");
  if (!draft?.lastAnalysis) { status.textContent = ""; return; }
  const stale = changed || draft.version !== draft.lastAnalysis.version;
  status.textContent = "Проверено " + new Date(draft.lastAnalysis.analyzed_at).toLocaleString("ru") +
    (stale ? " · документ изменён, нужна повторная проверка." : "");
}

function renderOutline() {
  const pattern = /^\s*(Глава|Раздел|Статья|(?:Пункт\s+)?\d+[.)]|Примечание|Исключение)(?=\s|:).*$/gimu;
  const term = $("outlineFilter").value.toLowerCase();
  const text = $("body").value;
  const entries = [...text.matchAll(pattern)].filter(match => match[0].toLowerCase().includes(term));
  $("outline").replaceChildren(...entries.map(match => {
    const item = e("li");
    const textLabel = match[0].trim();
    const label = textLabel.length > 84 ? textLabel.slice(0, 81).trimEnd() + "…" : textLabel;
    const entryButton = button(label, () => {
      $("body").focus();
      $("body").setSelectionRange(match.index, match.index + match[0].length);
      const end = entries.find(other => other.index > match.index && /^(Статья|Глава)/iu.test(other[1]))?.index ?? text.length;
      const entriesForArticle = (report.findings || []).filter(item => item.start >= match.index && item.start < end);
      $("connections").replaceChildren(e("h3", "Связанные положения"), ...entriesForArticle.flatMap(item =>
        item.citations.map(source => sourceNode(source))));
    });
    entryButton.title = textLabel;
    item.append(entryButton);
    return item;
  }));
}

async function loadDrafts() {
  const list = await request(api);
  role = list.role;
  projects = list.drafts;
  renderProjects();

}

async function openDraft(id) {
  await save();
  if (!id) { draft = null; $("workspace").hidden = true; $("workflow").hidden = true; return; }
  draft = await request(api + "/drafts/" + id);
  history = [];
  changed = false;
  report = reports.get(id) || draft.lastAnalysis?.analysis || {};
  renderProjects();
  showScreen("editor");
  stage("body");
  for (const key of ["title", "body", "baseline", "explanation"]) $(key).value = draft[key];
  $("effective").value = draft.effective?.slice(0, 10) || "";
  $("shared").checked = draft.shared;
  $("state").value = draft.status;
  $("workspace").hidden = false;
  for (const key of ["title", "body", "baseline", "explanation", "effective", "shared", "old-file", "new-file", "save", "undo", "use-law", "copy-law", "batch"]) $(key).disabled = !userCanEdit();
  for (const control of studio.querySelectorAll("[data-mode],#ls-change-state,#ls-add-comment")) control.disabled = role === "observer";
  $("comparison").replaceChildren();
  renderOutline();
  renderReport();
  $("history").replaceChildren(...draft.history.map(item => button(`Редакция ${item.version} · ${new Date(item.created_at).toLocaleString("ru")}`, async () => {
    const snapshot = await request(api + "/drafts/" + id + "/history/" + item.version);
    $("comparison").replaceChildren(e("h2", "Редакция " + item.version), e("pre", snapshot.body));
    if (userCanEdit()) $("comparison").append(button("Восстановить в черновике", () => replaceBody(snapshot.body)));
  })));
  $("comments").replaceChildren(...draft.comments.map(item => e("p", item.body)));
}

function replaceBody(text) {
  if (!userCanEdit()) throw new Error("Черновик закрыт для редактирования.");
  history.push($("body").value);
  $("body").value = text;
  edit();
}

function sourceNode(source) {
  const block = e("div");
  const href = typeof source.href === "string" && /^\/(?:charters|project-rules)\?/u.test(source.href) ? source.href : "";
  block.append(href ? e("a", source.reference, { href, target: "_blank", rel: "noopener" }) : e("span", source.reference));
  if (!source.applicable) block.append(e("small", " · применимость требует уточнения"));
  if (source.quote) block.append(e("blockquote", source.quote));
  return block;
}

function apply(items) {
  const original = $("body").value;
  let boundary = original.length, updated = original;
  for (const item of [...items].sort((a, b) => b.start - a.start)) {
    if (!Number.isInteger(item.start) || !item.original || item.start + item.original.length > boundary ||
        original.slice(item.start, item.start + item.original.length) !== item.original) {
      throw new Error("Фрагмент изменился или пересекается с другой правкой. Повторите проверку.");
    }
    boundary = item.start;
    updated = updated.slice(0, item.start) + item.replacement + updated.slice(item.start + item.original.length);
  }
  replaceBody(updated);
}

function renderReport() {
  const term = $("findings-filter").value.toLowerCase();
  const container = $("report");
  container.replaceChildren(...(report.limits || []).map(text => e("p", text)));
  renderAnalysisStatus();
  if (report.coverage?.length) {
    const details = e("details");
    details.append(e("summary", "Покрытие проверки"), ...report.coverage.map(item => e("p", item.label + " · " + item.status)));
    container.append(details);
  }
  const severity = $("severity").value;
  const chapter = $("chapter-filter").value.trim().toUpperCase();
  const state = $("finding-state").value;
  const headings = chapter ? [...$("body").value.matchAll(/^\s*Глава\s+([IVXLCDM]+)\b/gimu)] : [];
  const matches = (report.findings || []).filter(item =>
    (!state || rejected.has(item) === (state === "handled")) &&
    (!severity || item.severity === severity) &&
    (!chapter || headings.findLast(match => match.index <= item.start)?.[1].toUpperCase() === chapter) &&
    [item.category, levels[item.severity], item.article, item.original].join(" ").toLowerCase().includes(term));
  const groups = new Map([
    ["Критические противоречия", []], ["Конфликты с правилами проекта", []],
    ["Юридические ошибки", []], ["Грамматические ошибки", []],
    ["Неоднозначные положения", []], ["Предлагаемые улучшения", []]
  ]);
  for (const item of matches) {
    const category = item.category || "";
    const label = category === "Правила проекта (OOC)" ? "Конфликты с правилами проекта"
      : /граммат|орфограф|пунктуац/iu.test(category) ? "Грамматические ошибки"
      : /неоднознач|неясн|двусмыслен/iu.test(category) ? "Неоднозначные положения"
      : item.severity === "high" ? "Критические противоречия"
      : item.technical || /улучш|редакцион/iu.test(category) ? "Предлагаемые улучшения" : "Юридические ошибки";
    groups.get(label).push(item);
  }
  for (const [label, findings] of groups) {
    if (findings.length) container.append(e("h3", label));
    for (const item of findings) {
      const card = e("article");
      card.append(e("h4", [item.category, item.article].filter(Boolean).join(" · ")),
        e("p", `Важность ${levels[item.severity]} · Уверенность ${levels[item.confidence]}`), e("blockquote", item.original), e("p", item.explanation),
        ...item.citations.map(sourceNode));
      if (Number.isInteger(item.start)) card.append(button("К фрагменту", () => {
        const input = $("body");
        if (input.value.slice(item.start,item.start+item.original.length) !== item.original) {
          throw new Error("Текст изменился. Запустите проверку текущей редакции.");
        }
        showTool("body");
        input.setSelectionRange(item.start,item.start+item.original.length);
      }));
      if (item.replacement !== null && Number.isInteger(item.start) && userCanEdit() && !rejected.has(item)) {
        const field = e("textarea", null, { rows: "4", "aria-label": "Предлагаемое исправление" });
        field.value = item.replacement;
        field.readOnly = true;
        card.append(field, button("Принять исправление", () => {
          if ((!item.technical || field.value !== item.replacement) && !confirm("Применить смысловую правку к черновику?")) return;
          apply([{ ...item, replacement: field.value }]); rejected.add(item); renderReport();
        }), button("Редактировать предложение", () => { field.readOnly = false; field.focus(); }));
      }
      card.append(button("Отклонить", () => { rejected.add(item); renderReport(); }),
        button("Предложить другой вариант", () => ai("legislative_correct", "Дай другой вариант для выбранного фрагмента.", item)),
        button("Объяснить подробнее", () => ai("legislative_correct", "Подробно объясни замечание. " + item.explanation, item)));
      container.append(card);
    }
  }
  for (const item of report.initiatives || []) {
    const card = e("article");
    card.append(e("h3", item.problem), e("p", item.solution), e("p", "Преимущества · " + item.benefits),
      e("p", "Недостатки · " + item.drawbacks), e("p", item.organizations.join(", ")), ...item.citations.map(sourceNode),
      button("Создать законопроект на основе предложения", () => {
        $("idea").value = item.problem + "\n" + item.solution;
        return ai("legislative_draft");
      }));
    container.append(card);
  }
  for (const item of report.impacts || []) {
    const card = e("article");
    card.append(e("h3", item.organization), e("p", item.effect), ...Object.entries({ rights: "Права", duties: "Обязанности",
      powers: "Полномочия", procedures: "Процедуры", risks: "Риски", workload: "Нагрузка", related: "Связанные документы" })
      .filter(([key]) => item[key]).map(([key, name]) => e("p", name + " · " + item[key])), ...item.citations.map(sourceNode));
    container.append(card);
  }
  if (report.draft) {
    const generated = report.draft;
    const panel = e("article");
    panel.append(e("h3", "Сгенерированный проект"), e("pre", generated.text), e("p", generated.explanation),
      sourceNode(generated.authority), e("p", `Повторная проверка · замечаний ${generated.verification.findings.length}`),
      ...generated.verification.limits.map(text => e("p", text)),
      button("Перенести в редактор", () => {
        if (!confirm("Заменить текст открытого черновика?")) return;
        replaceBody(generated.text); $("explanation").value = generated.explanation;
        report = generated.verification; renderReport();
      }));
    container.append(panel);
  }
  if (report.sources?.length) {
    const details = e("details");
    details.append(e("summary", "Источники, переданные на проверку"), ...report.sources.map(sourceNode));
    container.append(details);
  }
}

async function ai(mode, instruction = "", item = null) {
  await save();
  const id = draft.id;
  const version = draft.version;
  const input = current();
  const ids = [...$("initiative-sources").selectedOptions].map(item => item.value);
  const text = item ? item.original : mode === "legislative_draft" ? $("idea").value : mode === "legislative_initiatives" ? "" : input.body;
  message("Анализирую материалы…");
  const result = await request(api + "/ai", "POST", { mode, text, before: input.baseline, request: instruction.slice(0, 4000),
    ids: mode === "legislative_initiatives" ? ids : [],
    ...(!item && mode === "legislative_analysis" ? {draftId:id,version} : {}) }, 600000);
  if (draft?.id !== id) return;
  if (mode === "legislative_analysis" && !(result.limits || []).some(item => item.includes("Сервис ИИ не вернул"))) {
    draft.lastAnalysis = {version,analyzed_at:new Date().toISOString()};
  }
  if (item) {
    const position = report.findings.indexOf(item);
    const alternatives = result.findings.map(finding => ({ ...finding, article: item.article,
      start: Number.isInteger(finding.start) && Number.isInteger(item.start) ? finding.start + item.start : null }));
    if (position >= 0 && alternatives.length) report.findings.splice(position, 1, ...alternatives);
    report.limits = [...(report.limits || []), ...result.limits];
  } else report = result;
  reports.set(id,report);
  renderProjects();
  renderReport();
  message("Анализ завершён.");
}

async function showComparison() {
  const { changes } = await request(api + "/compare", "POST", { before: $("baseline").value, after: $("body").value });
  const panel = $("comparison");
  panel.replaceChildren(e("h2", "Сравнение редакций"));
  for (const item of changes.filter(change => change.status !== "unchanged" || change.renumbered)) {
    const card = e("article");
    card.append(e("h3", ({ added: "Добавлено", removed: "Удалено", changed: "Изменено", unchanged: "Перенумеровано" })[item.status] +
      " · " + (item.after?.ref || item.before?.ref || "Текст")));
    if (item.renumbered) card.append(e("p", item.before.ref + " → " + item.after.ref));
    if (item.topics.length) card.append(e("p", item.topics.map(topic => topics[topic]).join(", ")));
    const pair = e("div", null, { class: "studio-pair" });
    for (const type of ["removed", "added"]) {
      const pre = e("pre");
      for (const segment of item.segments) {
        if (segment.type === "same") pre.append(segment.text);
        else if (segment.type === type) pre.append(e(item.status === "changed" ? "mark" : type === "added" ? "ins" : "del", segment.text));
      }
      pair.append(pre);
    }
    const inline = e("details");
    const rendered = e("pre");
    for (const { type, text } of item.segments) {
      if (type === "same") rendered.append(text);
      else rendered.append(e(type === "added" ? "ins" : "del", text));
    }
    inline.append(e("summary", "Выделение в тексте"), rendered);
    card.append(pair, inline); panel.append(card);
  }
  return changes;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  e("a", null, { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readImport(file) {
  if (file.size > 2900000) throw new Error("Файл превышает 2,9 МБ.");
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  return request(api + "/import", "POST", { filename: file.name, base64: data }, 30000);
}

async function importFile(id, target) {
  const file = $(id).files[0];
  if (!file) return;
  const preview = await readImport(file);
  $("preview").replaceChildren(e("h3", file.name), e("pre", preview.text), e("p", `Распознано элементов структуры · ${preview.outline.length}`),
    button("Вставить текст", () => {
      if (target === "body") replaceBody(preview.text);
      else { $(target).value = preview.text; edit(); }
      $("preview").replaceChildren();
    }));
}

async function createDraft(data) {
  await save();
  const item = await request(api + "/drafts", "POST", data);
  await loadDrafts();
  await openDraft(item.id);
}

const steps = [["new-file","Импорт"],["library","Прежняя редакция"],["studio-review","Анализ"],["body","Исправления"],["export","Экспорт"]];
function stage(id) {
  for (const control of $("workflow").querySelectorAll("button")) {
    if (control.dataset.step === id) control.setAttribute("aria-current","step");
    else control.removeAttribute("aria-current");
  }
}

function renderProjects() {
  const analyzed = projects.filter(item => item.analyzed_at);
  $("analyzed-projects").replaceChildren(...analyzed.map(item =>
    button(item.title + " · " + new Date(item.analyzed_at).toLocaleString("ru"), () => openDraft(item.id))));
  if (!analyzed.length) $("analyzed-projects").append(e("p", "Сохранённых проверок пока нет."));
  const term = $("project-search").value.trim().toLocaleLowerCase("ru");
  const status = $("project-status").value;
  const items = projects.filter(item => item.title.toLocaleLowerCase("ru").includes(term) &&
    (status ? item.status === status : item.status !== "archived"));
  if ($("project-sort").value === "title") items.sort((a,b) => a.title.localeCompare(b.title,"ru"));
  $("projects").replaceChildren(...items.map(item => {
    const card = e("article");
    const analysis = reports.get(item.id);
    card.append(e("h3",item.title),e("p",statuses[item.status]+" · "+new Date(item.updated_at).toLocaleDateString("ru")),
      e("p",`Глав · ${item.chapters}. Статей · ${item.articles}.`),e("p",analysis ? "Открытых замечаний · "+(analysis.findings || []).filter(finding => !rejected.has(finding)).length : "В этой сессии анализа нет"),
      button("Открыть",async () => { await openDraft(item.id); showScreen("editor"); showTool("body"); }));
    if (role !== "observer") {
      const menu = e("details");
      menu.append(e("summary","Действия"),button("Дублировать",async () => {
        await openDraft(item.id);
        const snapshot = current();
        await createDraft();
        $("title").value = ("Копия · "+snapshot.title).slice(0,200);
        $("baseline").value = snapshot.baseline;
        replaceBody(snapshot.body);
        await save();
        await loadDrafts();
      }));
      if (["draft","changes","review","published"].includes(item.status)) menu.append(button("Архивировать",async () => {
        await save();
        await request(api+"/drafts/"+item.id,"PATCH",{version:projects.find(project => project.id === item.id)?.version || item.version,status:"archived"});
        if (draft?.id === item.id) await openDraft("");
        await loadDrafts();
      }));
      if (["draft","changes"].includes(item.status)) {
        menu.append(button("Переименовать",async () => {
          const title = window.prompt("Название законопроекта",item.title)?.trim();
          if (!title || title === item.title) return;
          await save();
          const project = projects.find(project => project.id === item.id);
          await request(api+"/drafts/"+item.id,"PATCH",{title,version:project.version});
          if (draft?.id === item.id) await openDraft(item.id);
          await loadDrafts();
          showScreen("library-screen");
        }));
        if (item.owned) menu.append(button("Удалить мой черновик",async () => {
          if (!confirm("Убрать черновик из библиотеки?")) return;
          await save();
          await request(api+"/drafts/"+item.id,"DELETE");
          if (draft?.id === item.id) await openDraft("");
          await loadDrafts();
        }));
      }
      card.append(menu);
    }
    return card;
  }));
  if (!items.length) $("projects").append(e("p","Подходящих законопроектов пока нет."));
}

function showTool(target) {
  stage(target);
  const control = $(target);
  for (let parent = control.parentElement; parent && parent !== studio; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  if (control instanceof HTMLDetailsElement) control.open = true;
  control.scrollIntoView({ block: "nearest" });
  control.focus();
}

function showScreen(screen) {
  studio.dataset.screen = screen;
  $("home").hidden = screen === "home";
  for (const id of ["primary","studio-tools","check-screen","create-screen","improve-screen","library-screen","check-history","workspace","workflow"]) {
    const visible = screen === "home" ? ["primary","studio-tools"].includes(id)
      : screen === "editor" ? ["workspace","workflow"].includes(id) : screen === id;
    $(id).hidden = !visible;
  }
}

function mountTools() {
  const tools = [
    ["✓","Проверить законопроект","Загрузите текст и получите замечания.","check-screen"],
    ["§","Создать новый закон","Опишите задачу и получите проект.","create-screen"],
    ["↗","Улучшить законодательство","Найдите пробелы в выбранных источниках.","improve-screen"]
  ];
  if (role !== "observer") for (const [icon,title,description,target] of tools) {
    const card = button("", () => showScreen(target));
    card.className = "studio-tool";
    card.append(e("span",icon,{"aria-hidden":"true"}),e("strong",title),e("small",description));
    $("studio-tools").append(card);
  }
  $("primary").append(button("Мои законопроекты",async () => { await loadDrafts(); showScreen("library-screen"); }),
    button("История проверок",async () => { await loadDrafts(); showScreen("check-history"); }));
}

function basisFor(title, text) {
  const normalized = value => value.toLocaleLowerCase("ru").replace(/ё/gu,"е").trim();
  const names = [title,...text.split(/\r?\n/u).slice(0,4)].map(normalized);
  return sources.find(source => source.type === "law" && names.includes(normalized(source.name)));
}
function sourceText(source) {
  return source?.fullText || (source?.articles || []).map(article => article.title+"\n"+article.text).join("\n\n");
}

function progressLabel(doc) {
  const revision = doc.revision || "дата редакции не указана";
  const status = doc.status === "library" ? "действующий каталог RPM" :
    doc.applicable ? "применимость подтверждена" : "применимость требует подтверждения";
  return doc.title+" · "+revision+" · "+status+" · Статьи "+doc.processedArticles+"/"+doc.totalArticles+
    " · Фрагменты "+doc.processedSections+"/"+doc.totalSections;
}

function initiativeCard(item,saved = false) {
  const card = e("article",null,{class:"studio-initiative"});
  const details = e("details");
  details.append(e("summary","Подробнее"),e("p",item.explanation),e("blockquote",item.original),
    e("h4","Предлагаемая редакция"),e("pre",item.solution),
    e("p","Преимущества · "+(item.benefits || "Не указаны")),
    e("p","Риски · "+(item.drawbacks || "Не указаны")),
    e("h4","Правовые основания"),...(Array.isArray(item.citations) ? item.citations.map(sourceNode) : []));
  card.append(e("h3",item.problem),e("p",[levels[item.severity],item.article].filter(Boolean).join(" · ")),details,
    button("Скопировать исправление",async () => { await navigator.clipboard.writeText(item.solution); message("Исправление скопировано."); }),
    button("Создать законопроект",() => {
      $("create-title").value = "";
      $("create-problem").value = item.problem.slice(0,3500);
      $("create-request").value = item.solution;
      showScreen("create-screen");
    }));
  if (!saved) card.append(button("Сохранить предложение",async () => {
    await request(api+"/saved-initiatives","PUT",item);
    message("Предложение сохранено.");
  }),button("Отклонить предложение",() => card.remove()));
  return card;
}

function bindSimpleScreens() {
  action($("home"),async () => { await save(); showScreen("home"); });
  $("check-file").addEventListener("change",async () => {
    try {
      const file = $("check-file").files[0];
      if (!file) return;
      $("check-text").value = (await readImport(file)).text;
      if (!$("check-title").value) $("check-title").value = file.name.replace(/\.[^.]+$/u,"");
    } catch (error) { message(error.message); }
  });
  action($("check-start"),async () => {
    const title = $("check-title").value.trim();
    const body = $("check-text").value.trim();
    if (!title || !body) throw new Error("Укажите название и вставьте текст закона.");
    const selected = $("check-baseline").value;
    const source = selected === "auto" ? basisFor(title,body) : sources.find(item => item.id === selected);
    await createDraft({title,body,baseline:sourceText(source)});
    $("check-text").value = "";
    $("check-file").value = "";
    showScreen("editor");
    if (source) await showComparison();
    await ai("legislative_analysis");
    showTool("studio-review");
  });
  action($("create-start"),async () => {
    const title = $("create-title").value.trim(), problem = $("create-problem").value.trim();
    if (!title || !problem) throw new Error("Укажите название закона и проблему.");
    const panel = $("create-result");
    panel.replaceChildren(e("p","Подбираю основания и готовлю проект…"));
    try {
      const result = await request(api+"/ai","POST",{mode:"legislative_draft",text:title+"\n"+problem,request:$("create-request").value},600000);
      panel.replaceChildren(...(result.limits || []).map(limit => e("p",limit)));
      if (!result.draft) { panel.append(e("p","Для подготовки проекта нужно уточнить правовые основания.")); return; }
      panel.append(e("pre",result.draft.text),button("Сохранить и редактировать",async () => {
        await createDraft({title,body:result.draft.text});
        showScreen("editor");
      }));
    } catch(error) { panel.replaceChildren(); throw error; }
  });
  action($("improve-start"),async () => {
    const id = $("improve-source").value;
    const panel = $("improve-result");
    const status = e("p","Подбираю источники…",{"role":"status"});
    panel.replaceChildren(status);
    const response = await fetch(api+"/ai",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/x-ndjson"},
      body:JSON.stringify({mode:"legislative_initiatives",text:"Найди конкретные пробелы и противоречия в нормативной базе RPM SOUTH.",ids:id?[id]:[]}),
      signal:AbortSignal.timeout(600000)});
    if (!response.ok) throw new Error("Не удалось запустить анализ ("+response.status+").");
    let pending = "", result;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "progress") status.textContent = progressLabel(event.progress);
        if (event.type === "result") result = event.report;
      }
    }
    if (!result) throw new Error("Соединение прервалось до получения результатов.");
    panel.replaceChildren(...(result.documents || []).map(doc => e("p",progressLabel(doc))),
      ...(result.limits || []).map(limit => e("p",limit)));
    if (!id) panel.prepend(e("p","Обзор базы по релевантным выдержкам. Для последовательной проверки выберите отдельный документ."));
    const used = e("details");
    used.append(e("summary","Дополнительные источники · "+(result.sources || []).length),
      ...(result.sources || []).map(sourceNode));
    panel.append(used);
    if (!result.initiatives.length) panel.append(e("p","В обработанном тексте подходящих предложений не найдено."));
    panel.append(...result.initiatives.map(item => initiativeCard(item)));
  });
  action($("saved-initiatives"),async () => {
    const items = await request(api+"/saved-initiatives");
    $("improve-result").replaceChildren(e("h3","Сохранённые предложения"),...items.map(item => initiativeCard(item,true)));
    if (!items.length) $("improve-result").append(e("p","Предложений пока нет."));
  });
}

function bind() {
  bindSimpleScreens();
  action($("judicial-review"), async () => {
    const {diff,findings,coverage,model,modelLimits} = await request(api+"/judicial-review");
    const panel = $("judicial-report");
    panel.replaceChildren(e("p","Подписано 03.12.2026. Дата вступления в силу требует подтверждения."));
    if (coverage) panel.append(e("p",coverage));
    for (const item of findings || []) {
      const row = e("article");
      row.append(e("h3",item.title),e("p",item.explanation),e("blockquote",item.proposal));
      panel.append(row);
    }
    const aiNotes = e("details");
    aiNotes.append(e("summary","Предварительные замечания Gemini"),
      ...model.map(item => {
        const card = e("article");
        card.append(e("h4",item.article),e("blockquote",item.original),e("p",item.explanation),
          e("pre",item.proposal || "Требуется уточнение."),...item.sources.map(sourceNode));
        return card;
      }),...modelLimits.map(text => e("p",text)));
    panel.append(aiNotes);
    for (const [status,label] of [["added","Добавлено"],["removed","Удалено"],["changed","Изменено"]]) {
      const entries = diff.filter(item => item.status === status);
      const group = e("details");
      group.append(e("summary",label+" · "+entries.length));
      for (const item of entries) {
        const row = e("details");
        row.append(e("summary",item.key));
        if (item.before) row.append(e("h4","Прежняя редакция"),e("pre",item.before));
        if (item.after) row.append(e("h4","Подписанный текст"),e("pre",item.after));
        group.append(row);
      }
      panel.append(group);
    }
  });
  for (const [label,target] of [["Загрузка закона","new-file"],["Сравнение","library"],
    ["Проверка","studio-review"],["Замечания","findings-filter"],["Правки","body"],
    ["Инициативы","initiative-sources"],["Экспорт","export"]]) {
    $("guide-actions").append(button(label,async () => {
      $("studio-guide").close();
      if (!draft) { showScreen(role === "observer" ? "library-screen" : "check-screen"); return; }
      showScreen("editor");
      showTool(target);
    }));
  }
  action($("studio-help"), () => $("studio-guide").showModal());
  for (const id of ["title", "body", "baseline", "shared", "effective", "explanation"]) $(id).addEventListener("input", edit);
  $("outlineFilter").addEventListener("input", renderOutline);
  for (const id of ["findings-filter","severity","chapter-filter","finding-state"]) $(id).addEventListener("input", renderReport);
  for (const [id, target] of [["old-file", "baseline"], ["new-file", "body"]]) $(id).addEventListener("change", () =>
    importFile(id, target).catch(error => message(error.message)));
  action($("save"), save);
  action($("undo"), () => { if (history.length) { $("body").value = history.pop(); edit(); } });
  action($("compare"), showComparison);
  action($("export"), () => download("rpm-bill.txt", $("body").value));
  action($("copy-text"), async () => { await navigator.clipboard.writeText($("body").value); message("Текст скопирован."); });
  action($("print"), () => { $("print-copy").textContent = $("body").value; window.print(); });
  function lawText() {
    const source = sources.find(item => item.id === $("library").value);
    if (!source) throw new Error("Выберите закон из базы.");
    return source.fullText || (source.articles || []).map(item => item.title + "\n" + item.text).join("\n\n");
  }
  action($("use-law"), () => {
    $("baseline").value = lawText();
    edit();
  });
  action($("copy-law"), () => {
    if (!$("body").value || confirm("Заменить текст открытого черновика копией закона?")) replaceBody(lawText());
  });
  action($("change-state"), async () => {
    await save();
    const status = $("state").value;
    const requires = ["approved", "published"].includes(status);
    if (requires && !confirm("Подтвердить статус законопроекта в рабочем пространстве?")) return;
    await request(api + "/drafts/" + draft.id, "PATCH", { version: draft.version, status, confirm: requires });
    await loadDrafts(); await openDraft(draft.id);
  });
  action($("add-comment"), async () => {
    await request(api + "/drafts/" + draft.id + "/comments", "POST", { body: $("comment").value });
    $("comments").prepend(e("p", $("comment").value)); $("comment").value = "";
  });
  action($("batch"), () => {
    const items = (report.findings || []).filter(item => item.technical && item.replacement !== null && !rejected.has(item));
    const panel = e("article");
    panel.append(e("h3", "Предпросмотр технических правок"), ...items.map(item => e("pre", item.original + "\n→ " + item.replacement)));
    if (items.length) panel.append(button("Применить показанные правки", () => {
      apply(items); items.forEach(item => rejected.add(item)); renderReport();
    }));
    $("report").prepend(panel);
  });
  action($("package"), async () => {
    const changes = (await showComparison()).filter(item => item.status !== "unchanged" || item.renumbered);
    const input = current();
    const summary = Object.entries(Object.groupBy(changes, item => item.status)).map(([key, items]) =>
      ({ added: "добавлено", removed: "удалено", changed: "изменено", unchanged: "перенумеровано" })[key] + " " + items.length).join(", ");
    const announcement = `**${input.title}**\nВступление в силу: ${input.effective || "подлежит утверждению"}.\n${summary || "Первичная редакция."}`;
    download("rpm-publication-package.txt", [input.title, input.body, "Перечень изменений", changes.map(item =>
      [item.status, item.before?.ref, item.after?.ref].filter(Boolean).join(" · ")).join("\n"), "Краткое описание\n" + summary,
      "Пояснительная записка\n" + input.explanation, "Текст объявления для Discord\n" + announcement].join("\n\n"));
  });
  for (const control of studio.querySelectorAll("[data-mode]")) action(control, () => ai(control.dataset.mode));
  window.addEventListener("beforeunload", event => { if (changed) event.preventDefault(); });

}

let initialization;
export function openView() {
  initialization ??= initialize().catch(error => { message(error.message); });
  return initialization;
}

async function initialize() {
  $("project-status").replaceChildren(option("", "Все активные"), ...Object.entries(statuses).map(([id,label]) => option(id,label)));
  for (const id of ["project-search","project-status","project-sort"]) $(id).addEventListener("input", renderProjects);
  for (const [id,label] of steps) {
    const control = button(label, () => { stage(id); showTool(id); });
    control.dataset.step = id;
    $("workflow").append(control);
  }
  await loadDrafts();
  bind();
  mountTools();
  showScreen("home");
  message("");
  $("state").replaceChildren(...Object.entries(statuses).map(([id, label]) => option(id, label)));
  const [laws, catalog] = await Promise.all([request("/api/laws"), request("/api/legislative")]);
  sources = laws.documents || laws;
  $("library").replaceChildren(option("", "Выберите закон"), ...sources.filter(source => source.type === "law").map(source => option(source.id, source.name)));
  const normative = sources.filter(source => ["law","charter","policy"].includes(source.type));
  const options = () => normative.map(source => option(source.id, (source.type === "law" ? "IC · " : "Уставы и регламенты · ") + source.name));
  const projectRules = () => catalog.sources.filter(source => source.kind === "OOC").map(source => option(source.id, "OOC · " + source.title));
  $("check-baseline").replaceChildren(option("auto","Определить автоматически"),option("","Без сравнения"), ...normative.filter(source=>source.type==="law").map(source=>option(source.id,source.name)));
  $("improve-source").replaceChildren(option("","Обзор нормативной базы"),...options(),...projectRules());
  $("initiative-sources").replaceChildren(...options(),...projectRules());
}
