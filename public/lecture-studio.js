import { element, printDocument, request, sourceLink } from "./workspace-common.js";

const api = "/api/workspace/lectures";
const availableModes = [
  ["draft","Полный черновик"],["outline","Структура"],["improve","Улучшить"],["expand","Расширить"],
  ["shorten","Сократить"],["grammar","Исправить грамматику"],["simplify","Упростить"],["intro","Вступление"],
  ["conclusion","Заключение"],["examples","Примеры"],["questions","Вопросы аудитории"],["answers","Ответы на вопросы"]
];
const topics = ["Устройство Правительства RPM","Обязанности сотрудников Мэрии","Работа адвокатов",
  "Права и обязанности граждан","Конституция RPM","Административный кодекс","Уголовный кодекс",
  "Единый процессуальный кодекс","Судебная система","Государственный надзор","Субординация",
  "Служебная дисциплина","Дресс-код","Трудоустройство в Мэрию","Государственные организации"];
const checklist = ["Уточнить тему, аудиторию и место","Подготовить текст лично без нейросетей и готовых заготовок",
  "Проверить факты и правовые ссылки","Передать текст преподавателю на проверку",
  "Подтвердить участие минимум четырёх студентов и соблюдение условий голосового выступления","Подготовить ответы на вопросы"];
const btn = (label, callback) => {
  const node = element("button", label, { type: "button", class: "secondary" });
  node.addEventListener("click", callback);
  return node;
};
function field(parent, caption, control) {
  const label = element("label", caption);
  control.setAttribute("aria-label", caption);
  label.append(control);
  parent.append(label);
  return control;
}
function choose(options) {
  const select = element("select");
  select.append(...options.map(([value,label]) => element("option", label, { value })));
  return select;
}
const input = (max, attrs = {}) => element("input", null, { maxlength: max, ...attrs });
const box = title => {
  const section = element("section", null, { class: "panel government-tools" });
  section.append(element("h2", title));
  return section;
};

function teleprompter(title, text) {
  const dialog = element("dialog", null, { class: "lecture-prompter", "aria-label": "Телесуфлёр" });
  const toolbar = element("div", null, { class: "practice-actions" });
  const transcript = element("div", null, { class: "lecture-transcript", tabindex: "0" });
  const sections = text.split(/\n(?=#{1,6}\s)/u).filter(Boolean);
  transcript.append(...sections.map(part => element("p", part.replace(/^#{1,6}\s+/gmu,""))));
  const size = field(toolbar, "Шрифт", input(2, { type: "range", min: "18", max: "60", value: "30" }));
  const speed = field(toolbar, "Скорость", input(3, { type: "range", min: "10", max: "180", value: "50" }));
  const jump = field(toolbar, "Раздел", choose(sections.map((part,index) => [index, part.split("\n")[0].replace(/^#+\s*/u,"").slice(0,60)])));
  jump.addEventListener("change", () => transcript.children[Number(jump.value)]?.scrollIntoView());
  size.addEventListener("input", () => { transcript.style.fontSize = size.value + "px"; });
  transcript.style.fontSize = size.value + "px";
  const progress = element("progress", null, { value: 0, max: 100, "aria-label": "Прогресс выступления" });
  const timer = element("output", "0:00");
  let running = false;
  let elapsed = 0;
  let previous = 0;
  let position = 0;
  let frame;
  function tick(now) {
    if (!running) return;
    if (previous) {
      const delta = Math.min(now - previous, 100);
      elapsed += delta;
      position += delta * Number(speed.value) / 1000;
      transcript.scrollTop = position;
    }
    previous = now;
    const seconds = Math.floor(elapsed / 1000);
    timer.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2,"0");
    frame = requestAnimationFrame(tick);
  }
  transcript.addEventListener("scroll", () => {
    const max = transcript.scrollHeight - transcript.clientHeight;
    progress.value = max > 0 ? transcript.scrollTop / max * 100 : 100;
  });
  const toggle = btn("Продолжить", () => {
    running = !running;
    toggle.textContent = running ? "Пауза" : "Продолжить";
    previous = 0;
    position = transcript.scrollTop;
    if (running) frame = requestAnimationFrame(tick);
    else cancelAnimationFrame(frame);
  });
  toolbar.append(toggle, btn("На весь экран", () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void dialog.requestFullscreen?.().catch(() => {});
  }), btn("Закрыть", () => dialog.close()));
  dialog.addEventListener("close", () => {
    running = false;
    cancelAnimationFrame(frame);
    dialog.remove();
  }, { once: true });
  dialog.append(element("h2", title), toolbar, timer, progress, transcript);
  document.body.append(dialog);
  dialog.showModal();
}

export async function lectureStudio() {
  const root = element("div", null, { class: "government-tools" });
  const library = box("Библиотека лекций");
  const search = field(library, "Поиск по названию или теме", input(120, { type: "search" }));
  const records = element("div", null, { class: "practice-actions" });
  const archives = field(library, "Архив", element("input", null, { type: "checkbox" }));
  library.append(records);
  const editor = box("RPM AI Lecture Studio");
  const title = field(editor, "Название", input(200));
  const topic = field(editor, "Тема", input(200, { list: "lectureTopics" }));
  const suggestions = element("datalist", null, { id: "lectureTopics" });
  suggestions.append(...topics.map(item => element("option", null, { value: item })));
  editor.append(suggestions);
  const purpose = field(editor, "Режим подготовки", choose([["study","Учебный или демонстрационный"],["official","Самостоятельная официальная подготовка"]]));
  const official = box("Самостоятельная подготовка");
  official.append(element("p","Регламент университета, пункт 1.3. Материал должен быть подготовлен лично, без использования нейросетей и готовых заготовок."),
    element("a","Открыть регламент",{ href: sourceLink("municipality-lecture") }),
    element("a","Проверить нормы в библиотеке",{ href: "/charters" }));
  for (const step of checklist) field(official, step, element("input", null, { type: "checkbox" }));
  const citationInput = field(official,"Правовая ссылка для сверки",input(600,{
    placeholder:"Устав Мэрии, глава VI, статья 16"
  }));
  const citationResult = element("div",null,{role:"status"});
  const verify = btn("Сверить правовую ссылку",async () => {
    if (!citationInput.value.trim()) return;
    verify.disabled = true;
    try {
      const result = await request("/api/documents/resolve?" + new URLSearchParams({q:citationInput.value}));
      citationResult.replaceChildren(element("p",result.message));
      for (const match of result.matches) {
        citationResult.append(element("a",match.reference,{href:sourceLink(match.documentId,match.id)}),element("blockquote",match.text));
      }
    } catch (error) { citationResult.textContent = error.message; }
    finally { verify.disabled = false; }
  });
  official.append(verify,citationResult);
  const assistant = box("Черновик ИИ");
  const details = element("div", null, { class: "government-grid" });
  const contextFields = ["Организация","Должность выступающего","Аудитория","Уровень сложности","Стиль"].map(label =>
    [label,field(details,label,input(160))]);
  const preset = field(details, "Продолжительность", choose([3,5,10,15,20].map(x => [x,x + " мин"]).concat([["custom","Произвольная"]])));
  const duration = field(details, "Минуты", input(2,{type:"number",min:"1",max:"60",value:"3"}));
  duration.parentElement.hidden = true;
  preset.addEventListener("change", () => { duration.parentElement.hidden = preset.value !== "custom"; });
  const mode = field(details,"Действие ИИ",choose(availableModes));
  assistant.append(details);
  const instructions = field(assistant,"Требования и исходные материалы",element("textarea",null,{maxlength: 3000}));
  const catalog = await request("/api/documents");
  const sources = field(assistant,"До четырёх источников из библиотеки",element("select",null,{multiple:"",size:5}));
  sources.append(...catalog.map(doc => element("option",doc.name,{value:doc.id})));
  const body = field(editor,"Текст лекции",element("textarea",null,{maxlength:24000,rows:16}));
  const preview = element("article",null,{class:"panel",hidden:""});
  const count = element("p");
  const feedback = element("p",null,{role:"status"});
  const attribution = element("p");
  const history = field(editor,"История версий",choose([["","Сохранённых версий нет"]]));
  const controls = element("div",null,{class:"practice-actions"});
  const endpoint = id => api + "/" + id;
  let current;
  let versions = [];
  let dirty = false;
  let timer;
  let write = Promise.resolve();
  let items = [];
  function describe() {
    const words = body.value.trim().split(/\s+/u).filter(Boolean).length;
    count.textContent = words + " слов · ≈ " + Math.ceil(words / 125) + " мин";
    attribution.textContent = current?.aiDraft ? "Черновик ИИ. Для официальной лекции требуется самостоятельная работа." : "";
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    records.replaceChildren(...items.filter(item => item.archived === archives.checked &&
      (item.title + " " + item.topic).toLowerCase().includes(query)).map(item =>
      btn((item.favorite ? "★ " : "") + item.title, () => open(item.id))));
    if (!records.childElementCount) records.textContent = "Лекций в этом списке пока нет.";
  }
  async function load() {
    items = await request(api);
    filter();
  }
  function renderHistory() {
    history.replaceChildren(element("option","Выберите версию",{value:""}), ...versions.map(item =>
      element("option","Версия " + item.revision + " · " + new Date(item.saved_at).toLocaleString("ru-RU"),{ value: item.revision })));
  }
  function set(item) {
    current = item ? { id:item.id,revision:item.revision,aiDraft:item.ai_draft,favorite:item.favorite,archived:item.archived } :
      { aiDraft:false,favorite:false,archived:false };
    title.value = item?.title || "";
    topic.value = item?.topic || "";
    body.value = item?.body || "";
    preview.hidden = true;
    versions = item?.versions || [];
    dirty = false;
    purpose.value = "study";
    configure();
    describe();
    renderHistory();
  }
  function schedule() {
    dirty = true;
    preview.hidden = true;
    describe();
    clearTimeout(timer);
    timer = setTimeout(save, 1200);
  }
  function save() {
    clearTimeout(timer);
    write = write.then(async () => {
      if (!dirty) return true;
      if (!title.value.trim()) { feedback.textContent = "Введите название для сохранения."; return false; }
      dirty = false;
      const payload = { title:title.value,topic:topic.value,body:body.value,revision:current.revision,
        aiDraft:current.aiDraft,favorite:current.favorite,archived:current.archived };
      try {
        const item = await request(current.id ? endpoint(current.id) : api,current.id ? "PUT" : "POST",payload);
        current.id = item.id;
        current.revision = item.revision;
        versions.unshift({ ...item, saved_at:item.updated_at });
        renderHistory();
        feedback.textContent = "Сохранено.";
        await load();
        return true;
      } catch (error) {
        dirty = true;
        feedback.textContent = error.message;
        return false;
      }
    });
    return write;
  }
  async function open(id) {
    try {
      if (!(await save())) return;
      set(id ? await request(endpoint(id)) : null);
    } catch (error) { feedback.textContent = error.message; }
  }
  function configure() {
    assistant.hidden = purpose.value === "official";
    official.hidden = !assistant.hidden;
  }
  purpose.addEventListener("change",configure);
  [title,topic,body].forEach(control => control.addEventListener("input",schedule));
  search.addEventListener("input",filter);
  archives.addEventListener("change",filter);
  const generate = btn("Создать черновик ИИ",async () => {
    const sourceIds = Array.from(sources.selectedOptions,item => item.value);
    if (!topic.value.trim() || sourceIds.length > 4) {
      feedback.textContent = "Укажите тему и выберите не более четырёх источников.";
      return;
    }
    generate.disabled = true;
    const draft = current;
    const originalText = body.value;
    feedback.textContent = "Gemini готовит черновик…";
    try {
      const payload = { title:title.value,topic:topic.value,mode:mode.value,
        duration:Number(preset.value === "custom" ? duration.value : preset.value),
        instructions:[...contextFields.map(([name,control]) => name + ": " + control.value),instructions.value].join("\n"),
        body:body.value,sourceIds };
      const response = await fetch(api + "/generate", { method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(45_000) });
      window.rpmRedirectExpiredSession?.(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Генерация недоступна.");
      if (purpose.value === "official" || current !== draft || body.value !== originalText) {
        feedback.textContent = "Генерация завершена после смены режима или текста. Текущая лекция сохранена.";
        return;
      }
      body.value = result.body;
      current.aiDraft = true;
      schedule();
      feedback.textContent = "Черновик ИИ готов.";
    } catch (error) { feedback.textContent = error.message; }
    finally { generate.disabled = false; }
  });
  assistant.append(generate);
  controls.append(btn("Сохранить",save),
    btn("Дублировать",async () => {
      if (!(await save()) || !title.value.trim()) return;
      current = { aiDraft:current.aiDraft,favorite:false,archived:false };
      title.value = ("Копия · " + title.value).slice(0,200);
      versions = [];
      schedule();
      await save();
    }),
    btn("Избранное",() => { current.favorite = !current.favorite; schedule(); }),
    btn("Архивировать или восстановить",() => { current.archived = !current.archived; schedule(); }),
    btn("Восстановить версию",() => {
      const version = versions.find(item => String(item.revision) === history.value);
      if (!version) return;
      title.value = version.title;
      topic.value = version.topic;
      body.value = version.body;
      current.aiDraft ||= version.ai_draft;
      schedule();
    }),
    btn("Заголовок",() => { body.setRangeText("## Заголовок\n",body.selectionStart,body.selectionEnd,"end"); schedule(); body.focus(); }),
    btn("Пункт списка",() => { body.setRangeText("- Пункт\n",body.selectionStart,body.selectionEnd,"end"); schedule(); body.focus(); }),
    btn("Предпросмотр",() => {
      preview.hidden = !preview.hidden;
      if (preview.hidden) return;
      preview.replaceChildren();
      let list;
      for (const line of body.value.split(/\r?\n/u)) {
        const heading = line.match(/^#{1,6}\s+(.+)$/u);
        const item = line.match(/^[-*]\s+(.+)$/u);
        if (item) {
          if (!list) { list = element("ul"); preview.append(list); }
          list.append(element("li",item[1]));
        } else {
          list = undefined;
          if (line.trim()) preview.append(element(heading ? "h3" : "p",heading?.[1] || line));
        }
      }
    }),
    btn("Копировать",async () => {
      try { await navigator.clipboard.writeText(body.value); feedback.textContent = "Скопировано."; }
      catch { feedback.textContent = "Выделите текст для ручного копирования."; }
    }),
    btn("Скачать TXT",() => {
      const url = URL.createObjectURL(new Blob([body.value],{type:"text/plain;charset=utf-8"}));
      element("a",null,{href:url,download:"rpm-lecture.txt"}).click();
      setTimeout(() => URL.revokeObjectURL(url),1000);
    }),
    btn("Печать / PDF",() => printDocument({ title:title.value,body:body.value })),
    btn("Телесуфлёр",() => teleprompter(title.value || "Лекция",body.value)));
  library.append(btn("Новая лекция",() => open(null)));
  editor.append(official,assistant,attribution,count,controls,preview,feedback);
  root.append(library,editor);
  set(null);
  await load();
  return root;
}
