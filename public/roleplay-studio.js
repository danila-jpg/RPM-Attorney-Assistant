import { element as el,request } from "./workspace-common.js";

const endpoint = "/api/workspace/roleplay";
let preference;
let pendingPreference = Promise.resolve();
export function preferredRoleplayVariant() {
  preference ??= request(endpoint+"/preference").then(result => result.variant).catch(() => "male");
  return preference;
}
export function rememberRoleplayVariant(variant) {
  if (variant === "universal") return Promise.resolve();
  preference = Promise.resolve(variant);
  const save = pendingPreference.then(() => request(endpoint+"/preference","PUT",{variant}));
  pendingPreference = save.catch(() => {});
  return save;
}
const variants = [["male","Мужской"],["female","Женский"],["universal","Универсальный"]];
const commands = ["me","mee","do","todo","try","shout","n"];
const button = (label,action) => {
  const item = el("button",label,{type:"button",class:"secondary"});
  item.addEventListener("click",action);
  return item;
};
function select(items) {
  const control = el("select");
  for (const [value,label] of items) control.append(el("option",label,{value}));
  return control;
}
function field(parent,label,control) {
  const wrapper = el("label",label);
  control.setAttribute("aria-label",label);
  wrapper.append(control);
  parent.append(wrapper);
  return control;
}
const format = line => commands.includes(line.type) ? "/" + line.type + " " + line.text : line.text;
const defaults = () => ({title:"",description:"",category:"",roles:[],source:"",icon:"",order:0,male:[],female:[],universal:[],favorite:false});

export function roleplayStudio(shared = false, readOnly = false) {
  const root = el("section",null,{class:"panel government-tools rp-studio"});
  const list = el("div",null,{class:"government-tools"});
  const status = el("p",null,{role:"status"});
  const editor = el("div",null,{class:"government-tools",hidden:""});
  const toolbar = el("div",null,{class:"gov-toolbar"});
  const scope = select([["all","Все"],["favorite","Избранное"],["recent","Недавно использованные"]]);
  scope.setAttribute("aria-label","Показать отыгровки");
  const query = el("input",null,{type:"search",placeholder:"Поиск по тексту и должности","aria-label":"Поиск сохранённых отыгровок"});
  const rolesFilter = select([["","Все должности"]]);
  rolesFilter.setAttribute("aria-label","Фильтр по должности");
  const recent = new Set();
  let sharedFavorites = new Set();
  let rows = [];
  async function load() {
    rows = (await request(endpoint)).filter(item => item.shared === shared && (!readOnly || !item.archived));
    if (readOnly) sharedFavorites = new Set((await request("/api/workspace/favorites"))
      .filter(item => item.category === "government-roleplay").map(item => item.target));
    const previous = rolesFilter.value;
    rolesFilter.replaceChildren(el("option","Все должности",{value:""}),
      ...[...new Set(rows.flatMap(item => item.data.roles))].sort().map(role => el("option",role,{value:role})));
    if ([...rolesFilter.options].some(option => option.value === previous)) rolesFilter.value = previous;
    render();
  }
  function fail(error) { status.textContent = error.message; }
  function closeEditor() {
    editor.hidden = true;
    editor.replaceChildren();
  }
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); status.textContent = "Скопировано."; }
    catch { status.textContent = "Буфер обмена недоступен."; }
  }
  async function save(data,item,archived = false) {
    return request(endpoint+(item ? "/"+item.id : ""),item ? "PUT" : "POST",{data,shared,archived,revision:item?.revision});
  }
  function render() {
    const term = query.value.trim().toLocaleLowerCase("ru");
    list.replaceChildren();
    for (const item of rows.filter(row => JSON.stringify(row.data).toLocaleLowerCase("ru").includes(term) &&
      (!rolesFilter.value || row.data.roles.includes(rolesFilter.value)) &&
      (scope.value === "all" || (scope.value === "favorite" && (readOnly ? sharedFavorites.has(row.id) : row.data.favorite)) || (scope.value === "recent" && recent.has(row.id))))) {
      const card = el("details",null,{class:"gov-chapter"});
      const name = (item.data.icon ? item.data.icon + " " : "") + item.data.title + (item.archived ? " · Архив" : "");
      card.append(el("summary",name),el("p",[item.data.description,item.data.category,item.data.roles.join(", "),item.data.source].filter(Boolean).join(" · ")));
      const variant = select(variants.filter(([key]) => item.data[key].length));
      const preview = el("ol",null,{class:"gov-command-list"});
      function previewLines() {
        preview.replaceChildren(...(item.data[variant.value] || []).map(line => {
          const row = el("li",null,{"data-rp-type":line.type});
          row.append(el("span",format(line)),button("Копировать",() => copy(format(line))));
          return row;
        }));
      }
      variant.setAttribute("aria-label","Вариант шаблона");
      let changed = false;
      void preferredRoleplayVariant().then(value => {
        if (!changed && item.data[value].length) {
          variant.value = value;
          previewLines();
        }
      });
      variant.addEventListener("change",() => {
        changed = true;
        previewLines();
        void rememberRoleplayVariant(variant.value).catch(fail);
      });
      card.addEventListener("toggle",() => { if (card.open) recent.add(item.id); });
      previewLines();
      const actions = el("details");
      actions.append(el("summary","Действия"),button("Редактировать",() => edit(item)),
        button("Дублировать",() => edit(null,{...item.data,title:"Копия · "+item.data.title})),
        button(item.archived ? "Восстановить" : shared ? "Архивировать" : "Удалить из личной библиотеки",async () => {
          try { await save(item.data,item,!item.archived); await load(); } catch (error) { fail(error); }
        }),
        button("История редакций",async () => {
          try {
            const history = await request(endpoint+"/"+item.id+"/history");
            actions.append(el("p",history.length ? history.map(entry => entry.revision+" · "+entry.data.title).join("; ") : "Предыдущих редакций нет."));
          } catch (error) { fail(error); }
        }));
      if (!shared) actions.append(button(item.data.favorite ? "Убрать из избранного" : "В избранное",async () => {
        try { await save({...item.data,favorite:!item.data.favorite},item,item.archived); await load(); } catch (error) { fail(error); }
      }));
      card.append(variant,preview,button("Копировать всю последовательность",() => copy(item.data[variant.value].map(format).join("\n"))));
      if (readOnly) card.append(button(sharedFavorites.has(item.id) ? "Убрать из избранного" : "В избранное",async () => {
        try {
          const saved = !sharedFavorites.has(item.id);
          await request("/api/workspace/favorites","PUT",{category:"government-roleplay",target:item.id,saved});
          await load();
        } catch (error) { fail(error); }
      }));
      if (!readOnly) card.append(actions);
      list.append(card);
    }
    if (!list.childElementCount) list.append(el("p","Сохранённых отыгровок по этим условиям нет.",{class:"gov-empty"}));
  }
  function edit(item, seed = item?.data || defaults()) {
    const data = structuredClone(seed);
    editor.hidden = false;
    editor.replaceChildren(el("h3",item ? "Редактирование" : "Новая отыгровка"));
    const fields = el("div",null,{class:"government-grid"});
    const textFields = [["title","Название",120],["category","Категория",80]];
    for (const [key,label,max] of textFields) {
      const control = field(fields,label,el("input",null,{maxlength:max,value:data[key]}));
      control.addEventListener("input",() => { data[key]=control.value; });
    }
    const roles = field(fields,"Должности через запятую",el("input",null,{maxlength:600,value:data.roles.join(", ")}));
    roles.addEventListener("input",() => { data.roles=roles.value.split(",").map(role => role.trim()).filter(Boolean); });
    if (shared) {
      const order = field(fields,"Порядок отображения",el("input",null,{type:"number",value:data.order}));
      order.addEventListener("input",() => { data.order=Number(order.value); });
    }
    editor.append(fields);
    for (const [key,label] of variants) {
      if (key === "universal" && !data[key].length) continue;
      const control = field(editor,label,el("textarea",data[key].map(format).join("\n"),{rows:6,maxlength:60000}));
      control.addEventListener("input",() => {
        data[key]=control.value.split(/\r?\n/u).filter(line => line.trim()).map(text => ({type:"text",text}));
      });
    }
    const submit = button(shared ? "Опубликовать для покупателей" : "Сохранить отыгровку",async () => {
      if (!data.male.length || !data.female.length) {
        status.textContent="Заполните мужской и женский варианты.";
        return;
      }
      submit.disabled=true;
      try { await save(data,item,item?.archived || false); closeEditor(); await load(); status.textContent="Сохранено."; }
      catch (error) { fail(error); } finally { submit.disabled=false; }
    });
    editor.append(submit,button("Закрыть редактор",closeEditor));
  }
  if (!readOnly) toolbar.append(button("+ Добавить отыгровку",() => edit(null)));
  if (!shared || readOnly) toolbar.append(scope);
  toolbar.append(rolesFilter,query);
  rolesFilter.addEventListener("change",render);
  query.addEventListener("input",render);
  scope.addEventListener("change",render);
  root.append(el("h2",shared ? "Общие отыгровки" : "Мои отыгровки"),toolbar,status,editor,list);
  void load().catch(fail);
  return root;
}
