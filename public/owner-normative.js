import { element as e, request } from "./workspace-common.js";

const endpoint = "/api/owner/legislative";
const $ = id => document.getElementById("normative-"+id);
const dialog = $("dialog"), form = $("form"), detail = $("detail"), list = $("list");
const status = $("status"), feedback = $("dialog-status");
const labels = {library:"Действующая библиотека",confirmed:"Подтверждён",received:"Источник получен",
  pending:"Ожидает подтверждения",archived:"Архив",withdrawn:"Снят с рассмотрения"};
const tabs = [
  ["Все документы",item=>!["archived","withdrawn"].includes(item.status)],
  ["Законодательство IC",item=>item.kind==="IC" && !["charter","policy"].includes(item.documentType)],
  ["Правила OOC",item=>item.kind==="OOC"],
  ["Уставы и регламенты",item=>["charter","policy"].includes(item.documentType)],
  ["Ожидают подтверждения",item=>["received","pending"].includes(item.status)],
  ["Архив",item=>["archived","withdrawn"].includes(item.status)]
];
let rows = [], selected = 0, target, metadataOnly = false, previewed, loaded = false;
function button(label, fn, primary = false) {
  const control = e("button",label,{type:"button",class:primary?"":"secondary"});
  control.addEventListener("click",async () => {
    control.disabled = true;
    try { await fn(); } catch(error) { (dialog.open ? feedback : status).textContent=error.message; }
    finally { control.disabled = false; }
  });
  return control;
}
function state(item) {
  const revision = item.effective || item.approved || item.signed_date || item.revision || "Дата редакции не указана";
  return [item.category,item.server || "Сервер не указан",revision,labels[item.status],
    Number.isInteger(item.chapterCount) && "Глав: "+item.chapterCount,Number.isInteger(item.articleCount) && "Статей: "+item.articleCount,
    item.updatedAt && "Обновлено "+new Date(item.updatedAt).toLocaleDateString("ru")].filter(Boolean).join(" · ");
}
function render() {
  const term = $("query").value.trim().toLocaleLowerCase("ru");
  const matches = rows.filter(item => tabs[selected][1](item) && [item.title,item.category,item.server].join(" ").toLocaleLowerCase("ru").includes(term));
  matches.sort((a,b)=>$("sort").value==="title" ? a.title.localeCompare(b.title,"ru") :
    (Date.parse(b.updatedAt)||0)-(Date.parse(a.updatedAt)||0));
  list.replaceChildren(...matches.map(item=>{
    const card = e("article",null,{class:"card"});
    card.append(e("h3",item.title),e("p",state(item)),button("Открыть",()=>open(item)));
    return card;
  }));
  if (!matches.length) list.append(e("p","Подходящих документов нет.",{class:"empty"}));
}
async function load() {
  status.textContent="Загружаю нормативную базу…";
  try { rows=await request(endpoint); render(); loaded=true; status.textContent=""; }
  catch(error) { status.textContent=error.message; }
}
const linkPath = item => item.sha256 ? "/revisions/"+item.sha256 : "/library/"+encodeURIComponent(item.id);
function show(title) {
  $("dialog-title").textContent=title;
  feedback.textContent="";
  detail.replaceChildren();
  form.hidden=true;
  if (!dialog.open) dialog.showModal();
}
async function open(item) {
  show(item.title);
  const data = await request(endpoint+linkPath(item));
  const controls = e("div",null,{class:"partner-actions"});
  controls.append(button("Обновить редакцию",()=>edit(item)));
  if (item.sha256) {
    controls.append(button("Редактировать сведения",()=>edit(item,true)));
    if (item.status !== "confirmed") controls.append(button("Подтвердить актуальность",async()=>{
      if (!confirm("Активировать редакцию для "+(item.server || "указанного сервера")+"? Предыдущая редакция останется в истории.")) return;
      await request(endpoint+linkPath(item),"PATCH",{action:"confirm"});
      await load();
      await open(rows.find(row=>row.sha256===item.sha256));
    }));
    if (!["archived","withdrawn"].includes(item.status)) controls.append(button("Архивировать",async()=>{
      if (!confirm("Переместить редакцию в архив?")) return;
      await request(endpoint+linkPath(item),"PATCH",{action:"archive"});
      dialog.close(); await load();
    }));
    const history = e("details");
    history.append(e("summary","История редакций"));
    for (const revision of data.revisions || []) {
      history.append(button(labels[revision.status]+" · "+new Date(revision.created_at).toLocaleDateString("ru"),async()=>{
        const other=rows.find(row=>row.sha256===revision.sha256);
        if (other) await open(other);
      }));
      if (revision.sha256!==item.sha256) history.append(button("Сравнить с текущим текстом",async()=>{
        const old=await request(endpoint+"/revisions/"+revision.sha256);
        await compare(old.original,data.original);
      }));
    }
    if (data.legacy?.original) history.append(button("Сравнить с прежней редакцией библиотеки",
      () => compare(data.legacy.original,data.original)));
    for (const entry of data.history || []) history.append(e("p",new Date(entry.created_at).toLocaleString("ru")+" · "+entry.action));
    detail.append(history);
  }
  detail.prepend(controls,e("p",state(item)));
  detail.append(e("pre",data.original));
}
function edit(item, metadata = false) {
  target=item; metadataOnly=metadata; previewed=undefined;
  show(metadata ? "Сведения редакции" : item ? "Новая редакция" : "Добавить документ");
  form.reset();
  for (const field of ["category","server","approved","effective","url"]) form.elements[field].value=item?.[field] || "";
  form.elements.title.value=item?.title || "";
  form.elements.documentType.value=item?.kind==="OOC"?"ooc":item?.documentType || "law";
  form.elements.documentType.disabled=metadata;
  $("file").closest("label").hidden=metadata;
  form.elements.text.closest("label").hidden=metadata;
  $("preview").hidden=metadata;
  form.querySelector('button:not([type="button"])').textContent=metadata?"Сохранить сведения":"Сохранить на проверку";
  form.hidden=false;
}
const normalize = value => String(value || "").normalize("NFKC").trim().toLocaleLowerCase("ru");
async function encoded() {
  const file = $("file").files[0];
  const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(form.elements.text.value);
  if (!bytes.length || bytes.length > 1000000) throw new Error("Добавьте оригинал TXT до 1 МБ.");
  const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  if (!text.trim()) throw new Error("Документ пуст.");
  let binary="";
  for(let offset=0;offset<bytes.length;offset+=8192) binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  return {text,file:btoa(binary)};
}
async function compare(before,after) {
  if (before.length>150000 || after.length>150000) {
    detail.append(e("p","Сравнение ограничено 150 000 символами на редакцию."));
    return;
  }
  const {changes}=await request("/api/legislative-workspace/compare","POST",{before,after});
  const summary=e("details",null,{open:""});
  const changed=changes.filter(item=>item.status!=="unchanged" || item.renumbered);
  summary.append(e("summary","Изменённые положения · "+changed.length),...changed.map(item=>{
    const row=e("details");
    row.append(e("summary",[item.before?.ref,item.after?.ref].filter(Boolean).join(" → ") || item.status),
      e("pre",item.before?.text || ""),e("pre",item.after?.text || ""));
    return row;
  }));
  detail.append(summary);
}
async function preview() {
  if (!form.reportValidity()) return false;
  const values=Object.fromEntries(new FormData(form));
  const input=await encoded();
  const candidates = rows.filter(item=>normalize(item.title)===normalize(values.title) &&
    item.kind===(values.documentType==="ooc"?"OOC":"IC"));
  const match=target || candidates.find(item=>["library","confirmed","received"].includes(item.status)) || candidates[0];
  detail.replaceChildren(e("p",match?"Новая редакция: "+match.title:"Новый документ"),e("pre",input.text));
  if (match) {
    const old=await request(endpoint+linkPath(match));
    await compare(old.original,input.text);
  }
  previewed={...values,file:input.file,kind:values.documentType==="ooc"?"OOC":"IC",
    documentType:values.documentType==="ooc"?"law":values.documentType,
    ...(match ? {sourceId:match.id} : {})};
  delete previewed.text;
  return true;
}
$("add").addEventListener("click",()=>edit());
$("close").addEventListener("click",()=>dialog.close());
$("preview").addEventListener("click",()=>preview().catch(error=>{feedback.textContent=error.message;}));
form.addEventListener("input",()=>{previewed=undefined;});
form.addEventListener("submit",async event=>{
  event.preventDefault();
  event.submitter.disabled=true;
  try {
    if (metadataOnly) await request(endpoint+linkPath(target),"PATCH",{...Object.fromEntries(new FormData(form)),action:"metadata"});
    else {
      if (!previewed) {
        if (await preview()) feedback.textContent="Проверьте предпросмотр и нажмите «Сохранить на проверку» ещё раз.";
        return;
      }
      await request(endpoint,"POST",previewed);
    }
    dialog.close(); await load(); status.textContent="Сохранено.";
  } catch(error) {feedback.textContent=error.message;}
  finally {event.submitter.disabled=false;}
});
for(const [index,[title]] of tabs.entries()) {
  const control=button(title,()=>{
    selected=index;
    for(const [i,node] of [...$("tabs").children].entries()) node.setAttribute("aria-pressed",String(i===index));
    render();
  });
  control.setAttribute("aria-pressed",String(index===0));
  $("tabs").append(control);
}
$("query").addEventListener("input",render);
$("sort").addEventListener("change",render);
document.addEventListener("owner-section",event=>{if(event.detail==="normativeSources"&&!loaded) void load();});
if(location.hash==="#normativeSources") void load();
