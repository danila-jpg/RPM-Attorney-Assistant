import { element, request } from "./workspace-common.js";
import { renderRich, ensureContrast } from "./rich-notice.js";

const endpoint = "/api/workspace/rich-announcements";
const $ = id => document.getElementById(id);
const form = $("richAnnouncementForm");
const editor = $("announcement-editor");
const markdown = $("announcement-markdown");
const preview = $("workspaceAnnouncementPreview");
const status = $("workspaceAnnouncementStatus");
const history = $("workspaceAnnouncementHistory");
const tools = $("announcement-tools");
const mode = $("announcement-mode");
let id, existing, isMarkdown = false, rendering = 0, timer, selection;
const say = error => { status.textContent = error?.message || error; };
const button = (label,fn) => {
  const node = element("button",label,{type:"button",class:"secondary"});
  node.addEventListener("click", async () => {
    try { await fn(); } catch(error) { say(error); }
  });
  return node;
};

const input = () => ({source:isMarkdown ? markdown.value : editor.innerHTML,format:isMarkdown ? "markdown" : "html"});
const sanitize = () => request(endpoint+"/preview","POST",input());
function queuePreview() {
  clearTimeout(timer);
  const version = ++rendering;
  timer = setTimeout(async () => {
    try {
      const result = await sanitize();
      if (version !== rendering) return;
      preview.dataset.variant = $("announcement-preview-mode").value;
      const body = element("div");
      if (preview.dataset.variant === "compact") body.textContent = result.plain.slice(0,200);
      else renderRich(body,result.html);
      preview.replaceChildren(element("h3",form.elements.title.value || "Предпросмотр"), body);
      preview.toggleAttribute("data-low-contrast",ensureContrast(body));
    } catch (error) { if (version === rendering) say(error); }
  },300);
}

function command(name,value) {
  editor.focus();
  if (selection) {
    const current = getSelection();
    current.removeAllRanges();
    current.addRange(selection);
  }
  document.execCommand(name,false,value);
  queuePreview();
}
document.addEventListener("selectionchange", () => {
  const current = getSelection();
  if (current.rangeCount && editor.contains(current.anchorNode) && editor.contains(current.focusNode)) selection = current.getRangeAt(0).cloneRange();
});
editor.addEventListener("paste",event => {
  event.preventDefault();
  document.execCommand("insertText",false,event.clipboardData.getData("text/plain"));
});
editor.addEventListener("drop",event => event.preventDefault());
for (const [label,name,value] of [
  ["Жирный","bold"],["Курсив","italic"],["Подчеркнуть","underline"],["Зачеркнуть","strikeThrough"],
  ["H1","formatBlock","h1"],["H2","formatBlock","h2"],["H3","formatBlock","h3"],["Абзац","formatBlock","p"],
  ["Маркированный список","insertUnorderedList"],["Нумерованный список","insertOrderedList"],
  ["Цитата","formatBlock","blockquote"],["Код","formatBlock","pre"],["Линия","insertHorizontalRule"],
  ["Слева","justifyLeft"],["По центру","justifyCenter"],["Справа","justifyRight"],["По ширине","justifyFull"],
  ["Отменить","undo"],["Повторить","redo"],["Сбросить форматирование","removeFormat"],["Эмодзи ✨","insertText","✨"]
]) tools.append(button(label,()=>command(name,value)));
tools.append(button("Ссылка",() => {
  const href = window.prompt("URL ссылки");
  if (href && /^(?:https?:\/\/|mailto:|\/(?!\/))/iu.test(href)) command("createLink",href);
}),button("Таблица 2 × 2",()=>command("insertHTML","<table><thead><tr><th>Название</th><th>Значение</th></tr></thead><tbody><tr><td>Текст</td><td>Текст</td></tr></tbody></table><p><br></p>")));
const colors = [["Белый","#ffffff"],["Чёрный","#000000"],["Фиолетовый","#8b5cf6"],["Красный","#dc2626"],["Зелёный","#15803d"],["Синий","#1d4ed8"],["Голубой","#0891b2"],["Жёлтый","#eab308"],["Оранжевый","#ea580c"],["Розовый","#db2777"],["Бирюзовый","#0f766e"],["Серый","#6b7280"]];
for (const [label,name] of [["Цвет текста","foreColor"],["Фон текста","hiliteColor"]]) {
  const select = element("select",null,{"aria-label":label});
  const hex = element("input",null,{"aria-label":"HEX · "+label,placeholder:"#8b5cf6",maxlength:"7"});
  select.append(element("option",label,{value:""}),...colors.map(([title,value])=>element("option",title,{value})));
  const picker = element("input",null,{type:"color","aria-label":"Произвольный "+label.toLowerCase(),value:"#8b5cf6"});
  const recent = element("select",null,{"aria-label":"Недавние цвета · "+label});
  let used = [];
  function applyColor(value) {
    hex.value = picker.value = value;
    command("styleWithCSS",true);
    command(name,value);
    used = [value,...used.filter(color=>color!==value)].slice(0,5);
    recent.replaceChildren(element("option","Недавние",{value:""}),...used.map(color=>element("option",color,{value:color})));
  }
  recent.append(element("option","Недавние",{value:""}));
  select.addEventListener("change",()=>{ if (select.value) applyColor(select.value); });
  recent.addEventListener("change",()=>{ if (recent.value) applyColor(recent.value); });
  picker.addEventListener("change",()=>applyColor(picker.value));
  tools.append(select,picker,recent,hex,button("Применить HEX",()=> {
    if (!/^#[a-f0-9]{6}$/iu.test(hex.value)) throw new Error("Введите шестизначный HEX-цвет.");
    applyColor(hex.value);
  }));
}
const sizes = element("select",null,{"aria-label":"Размер текста"});
sizes.append(element("option","Размер текста",{value:""}),...["12","14","16","18","24","32"].map(value=>element("option",value+" px",{value})));
sizes.addEventListener("change",() => {
  if (!sizes.value || !selection || selection.collapsed) return;
  const span = element("span");
  span.style.fontSize = sizes.value+"px";
  span.append(selection.cloneContents());
  command("insertHTML",span.outerHTML);
});
tools.append(sizes);

mode.addEventListener("click",async () => {
  try {
    const result = await sanitize();
    isMarkdown = !isMarkdown;
    if (isMarkdown) markdown.value = result.html;
    else renderRich(editor,result.html);
    selection = null;
    editor.hidden = tools.hidden = isMarkdown;
    markdown.hidden = !isMarkdown;
    mode.textContent = isMarkdown ? "Визуальный редактор" : "Markdown";
    queuePreview();
  } catch(error) { say(error); }
});

const templates = ["Масштабное обновление","Обновление законодательства","Исправление ошибок","Технические работы",
  "Важное объявление","Новая функция","Информация о подписке","Акция"];
const template = $("announcement-template");
let personalTemplates = [];
async function loadTemplates() {
  personalTemplates = await request(endpoint+"/templates");
  template.replaceChildren(element("option","Выберите шаблон",{value:""}),
    ...templates.map(title=>element("option",title,{value:title})),
    ...personalTemplates.map((item,index)=>element("option",item.title,{value:"personal:"+index})));
}
$("announcement-save-template").addEventListener("click",async () => {
  try {
    const title = window.prompt("Название шаблона")?.trim();
    if (!title) return;
    await request(endpoint+"/templates","POST",{...input(),title});
    await loadTemplates();
    say("Шаблон сохранён.");
  } catch(error) { say(error); }
});
template.addEventListener("change",() => {
  if (!template.value || (input().source && !confirm("Заменить содержимое шаблоном?"))) return;
  if (template.value.startsWith("personal:")) {
    const item = personalTemplates[Number(template.value.slice(9))];
    if (isMarkdown) markdown.value = item.rich_html;
    else renderRich(editor,item.rich_html);
    queuePreview();
    return;
  }
  const children = [element("h2",template.value),element("p","Кратко опишите новость."),element("hr"),
    element("h3","Что важно знать"),element("p","Добавьте детали и необходимые действия.")];
  children[0].style.color = "#8b5cf6";
  if (isMarkdown) markdown.value = children.map(node=>node.outerHTML).join("\n");
  else editor.replaceChildren(...children);
  queuePreview();
});

function reset() {
  form.reset();
  editor.replaceChildren();
  markdown.value = "";
  id = existing = selection = null;
  form.querySelector('button[value="draft"]').hidden = false;
  form.querySelector('button[value="publish"]').textContent = "Подтвердить публикацию";
  queuePreview();
}
$("announcement-reset").addEventListener("click",reset);
form.addEventListener("input",queuePreview);
$("announcement-preview-mode").addEventListener("change",queuePreview);
function edit(item) {
  reset();
  id = item.id;
  existing = item;
  for (const [name,value] of Object.entries(item.metadata || {})) if (form.elements[name] && value) form.elements[name].value=value;
  form.elements.title.value = item.title;
  if (item.rich_html) renderRich(editor,item.rich_html);
  else editor.textContent = item.body || "";
  if (isMarkdown) markdown.value = editor.innerHTML;
  form.querySelector('button[value="draft"]').hidden = !item.draft;
  form.querySelector('button[value="publish"]').textContent = item.draft ? "Подтвердить публикацию" : "Сохранить изменения";
  form.scrollIntoView({block:"start"});
  queuePreview();
}
const state = item => item.archived_at ? "archived" : item.draft ? "draft" :
  new Date(item.published_at)>new Date() ? "scheduled" : "published";
const states = {archived:"Архив",draft:"Черновик",scheduled:"Запланировано",published:"Опубликовано"};
async function load() {
  const items = await request(endpoint);
  const filter = $("announcement-filter").value;
  history.replaceChildren(...items.filter(item=>filter==="all"||state(item)===filter).map(item=>{
    const row=element("article",null,{class:"card"});
    row.append(element("h4",item.title),element("p",[states[state(item)],new Date(item.published_at).toLocaleString("ru"),
      item.edited_at && "Изменено "+new Date(item.edited_at).toLocaleString("ru")].filter(Boolean).join(" · ")));
    if (item.recipient_count) row.append(element("p","Получателей "+item.recipient_count+" · Прочитали "+item.read_count+
      " · Непрочитано "+Math.max(0,item.recipient_count-item.read_count)+" · "+Math.round(item.read_count/item.recipient_count*100)+"%"));
    row.append(button("Редактировать",()=>edit(item)),button(item.archived_at?"Восстановить":"В архив",async()=>{
      await request("/api/workspace/announcements/"+item.id,"PATCH",{archived:!item.archived_at});
      await load();
    }),button("История редакций",async()=>{
      const rows=await request(endpoint+"/"+item.id+"/history");
      const list=element("ul");
      list.append(...rows.map(entry=>element("li",new Date(entry.created_at).toLocaleString("ru")+" · "+entry.snapshot.title)));
      row.append(rows.length?list:element("p","Редакций пока нет."));
    }));
    return row;
  }));
  if (!history.childElementCount) history.textContent = "В этом разделе пока нет уведомлений.";
}
$("announcement-filter").addEventListener("change",()=>load().catch(say));
function confirmPublication(count,title,html) {
  const modal = $("announcement-confirm");
  const body = element("div");
  renderRich(body,html);
  $("announcement-confirm-body").replaceChildren(element("p","Получателей · "+count),element("h4",title),body);
  modal.returnValue = "";
  modal.showModal();
  ensureContrast(body);
  return new Promise(resolve=>modal.addEventListener("close",()=>resolve(modal.returnValue==="publish"),{once:true}));
}
form.addEventListener("submit",async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const values = Object.fromEntries(new FormData(form));
    const content = input();
    const usernames = values.usernames.split(",").map(value=>value.trim()).filter(Boolean);
    const draft = submit.value === "draft";
    const pending = draft === false && (!existing || existing.draft);
    if (pending) {
      const [count,result] = await Promise.all([request(endpoint+"/audience","POST",{audience:values.audience,usernames}),request(endpoint+"/preview","POST",content)]);
      if (!result.plain || !count.total) throw new Error("Добавьте текст и выберите получателей.");
      if (!await confirmPublication(count.total,values.title,result.html)) return;
    }
    id ||= crypto.randomUUID();
    await request(endpoint+"/"+id,"PUT",{...values,...content,usernames,draft,confirmed:pending,
      publishAt:values.publishAt ? new Date(values.publishAt).toISOString() : ""});
    reset();
    say(draft?"Черновик сохранён.":"Уведомление сохранено.");
    await load();
  } catch(error) { say(error); } finally { submit.disabled=false; }
});
load().catch(say);
loadTemplates().catch(say);
