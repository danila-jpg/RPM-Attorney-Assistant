import { byId, element, request, sourceLink } from "./workspace-common.js";

const endpoint = "/api/workspace/government/editions";
const form = byId("governmentEditionEditor");
const fields = form.elements;
const list = byId("governmentEditionList");
const status = byId("governmentEditionStatus");
const preview = byId("governmentEditionPreview");
const originals = byId("governmentEditionOriginals");
const templateFormat = byId("governmentTemplateFormat");
function showTemplateFormat() { templateFormat.hidden = fields.category.value !== "template"; }
fields.category.addEventListener("change",showTemplateFormat);
const report = error => { status.textContent = error.message; };
let metadataId;
function editMetadata(entry) {
  metadataId = entry?.id;
  fields.documentId.disabled = fields.body.disabled = Boolean(entry);
  form.querySelector('[type="submit"]').textContent = entry ? "Обновить метаданные" : "Сохранить черновик";
  if (!entry) return;
  fields.documentId.value = entry.document_id;
  fields.name.value = entry.name;
  fields.category.value = entry.category;
  showTemplateFormat();
  fields.source.value = entry.source;
  fields.date.value = entry.revision_date;
  fields.name.focus();
}

async function load() {
  const [entries, documents] = await Promise.all([request(endpoint),request("/api/documents")]);
  originals.replaceChildren(element("option","Выберите существующий документ",{value:""}),
    ...documents.filter(doc => doc.organization === "Мэрия").map(doc =>
      element("option",doc.name,{value:doc.id})));
  const base = documents.filter(doc => doc.organization === "Мэрия" &&
    !entries.some(entry => entry.document_id === doc.id && entry.is_current)).map(doc => ({
    id:doc.id,document_id:doc.id,name:doc.name,revision_date:doc.revision,source:doc.source,state:"published",bundled:true
  }));
  list.replaceChildren(...[...entries,...base].map(entry => {
    const card = element("article",null,{class:"card"});
    const open = element("button","Предпросмотр",{type:"button",class:"secondary"});
    open.addEventListener("click",async () => {
      try {
        const item = await request((entry.bundled ? "/api/documents" : endpoint) + "/" + entry.id);
        preview.textContent = item.body ?? item.fullText;
        preview.hidden = false;
      } catch (error) { report(error); }
    });
    const mutate = element("button",entry.state === "published" ? "Архивировать" : "Опубликовать редакцию",{type:"button",class:"secondary"});
    mutate.addEventListener("click",async () => {
      mutate.disabled = true;
      try {
        await request(endpoint + "/" + entry.id,"PATCH",{action:entry.state === "published" ? "archive" : "publish"});
        status.textContent = "Статус редакции обновлён.";
        await load();
      } catch (error) { report(error); }
      finally { mutate.disabled = false; }
    });
    const state = { draft:"Черновик",published:"Опубликовано",archived:"Архив" }[entry.state];
    card.append(element("h4",entry.name),element("p",state + " · " + entry.revision_date + " · " + entry.source),open,mutate);
    if (entry.state === "draft") {
      const metadata = element("button","Изменить метаданные",{type:"button",class:"secondary"});
      metadata.addEventListener("click",() => editMetadata(entry));
      card.append(metadata);
    }
    if (entry.state === "published") card.append(element("a","В библиотеке",{href:sourceLink(entry.document_id)}));
    return card;
  }));
  if (!entries.length && !base.length) list.textContent = "Материалов пока нет.";
}
originals.addEventListener("change",async () => {
  editMetadata(null);
  const id = originals.value;
  if (!id) return;
  try {
    const doc = await request("/api/documents/" + id);
    if (id !== originals.value) return;
    fields.documentId.value = id;
    fields.name.value = doc.name;
    fields.category.value = doc.type;
    fields.source.value = doc.source || "";
    if (doc.type === "template") fields.body.value = doc.fullText;
    showTemplateFormat();
  } catch (error) { report(error); }
});
byId("governmentEditionUpload").addEventListener("change",async event => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 400000) { status.textContent = "Выберите TXT размером до 400 КБ."; return; }
  try {
    const text = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
    if (text.length > 100000) throw new Error("Допускается до 100 000 символов.");
    fields.body.value = text;
    status.textContent = "TXT загружен для предпросмотра.";
  } catch (error) { report(error); }
});
byId("governmentEditionShowPreview").addEventListener("click",() => {
  preview.textContent = fields.body.value;
  preview.hidden = false;
});
form.addEventListener("submit",async event => {
  event.preventDefault();
  event.submitter.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(form));
    if (metadataId) await request(endpoint + "/" + metadataId,"PATCH",{ ...payload, action:"metadata" });
    else await request(endpoint,"POST",payload);
    form.reset();
    showTemplateFormat();
    editMetadata(null);
    preview.hidden = true;
    status.textContent = "Редакция сохранена как черновик.";
    await load();
  } catch (error) { report(error); }
  finally { event.submitter.disabled = false; }
});
byId("governmentEditionReset").addEventListener("click",() => {
  form.reset();
  showTemplateFormat();
  editMetadata(null);
  preview.hidden = true;
});
void load().catch(report);
