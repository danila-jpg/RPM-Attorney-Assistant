import { element as el,request } from "./workspace-common.js";

const endpoint = "/api/workspace/roleplay";
const variants = [["male","Мужской"],["female","Женский"],["universal","Универсальный"]];
const commands = ["me","mee","do","todo","try","shout","n"];
const types = [["speech","Реплика"],...commands.map(key => [key,"/"+key]),["command","Игровая команда"],["text","Текст"]];
const modes = [["create","Создать"],["improve","Улучшить"],["grammar","Проверить грамматику"],["natural","Сделать естественнее"],["male","Мужской вариант"],["female","Женский вариант"],["shorten","Сократить"],["alternative","Альтернатива"]];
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
const parse = line => {
  const parts = line.match(/^\/(me|mee|do|todo|try|shout|n)\s+(.+)/u);
  return parts ? {type:parts[1],text:parts[2]} : {type:line.startsWith("/") ? "command" : "text",text:line};
};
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
  let rows = [];
  async function load() {
    rows = (await request(endpoint)).filter(item => item.shared === shared && (!readOnly || !item.archived));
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
      (scope.value === "all" || (scope.value === "favorite" && row.data.favorite) || (scope.value === "recent" && recent.has(row.id))))) {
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
      variant.addEventListener("change",previewLines);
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
    const textFields = [["title","Название",120],["description","Описание",500],["category","Категория",80],["icon","Иконка",24],["source","Источник",250]];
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
    const current = field(editor,"Редактируемый вариант",select(variants));
    const lines = el("div",null,{class:"government-tools"});
    const output = el("pre",null,{class:"government-source",hidden:""});
    function draw() {
      const entries = data[current.value];
      lines.replaceChildren(...entries.map((line,index) => {
        const row = el("div",null,{class:"gov-toolbar rp-line","data-rp-type":line.type});
        const type = select(types);
        type.value=line.type;
        type.setAttribute("aria-label","Тип строки "+(index+1));
        const value = el("input",null,{maxlength:1600,value:line.text,"aria-label":"Текст строки "+(index+1)});
        type.addEventListener("change",() => {
          if (type.value === "todo" && !line.text.includes(" : ")) line.text += " : ";
          line.type=type.value;
          draw();
        });
        value.addEventListener("input",() => { line.text=value.value; output.hidden=true; });
        function move(step) {
          const other=index+step;
          if (other<0 || other>=entries.length) return;
          [entries[index],entries[other]]=[entries[other],entries[index]];
          draw();
        }
        row.append(type);
        if (line.type === "todo") {
          const [,action = line.text,speech = ""] = line.text.match(/^(.*?) : (.*)$/u) || [];
          const actionField = field(row,"Действие строки "+(index+1),el("input",null,{maxlength:798,value:action}));
          const speechField = field(row,"Реплика строки "+(index+1),el("input",null,{maxlength:798,value:speech}));
          const updateTodo = () => {
            line.text=actionField.value.trim()+" : "+speechField.value.trim();
            output.hidden=true;
          };
          actionField.addEventListener("input",updateTodo);
          speechField.addEventListener("input",updateTodo);
        } else row.append(value);
        row.append(button("↑",() => move(-1)),button("↓",() => move(1)),
          button("Убрать строку",() => { entries.splice(index,1); draw(); }));
        return row;
      }));
      output.hidden=true;
    }
    current.addEventListener("change",draw);
    const ai = el("details",null,{class:"gov-chapter"});
    const task = field(ai,"Игровая ситуация",el("textarea",null,{maxlength:4000}));
    const mode = field(ai,"Режим Gemini",select(modes));
    const generate = button("Получить черновик",async () => {
      generate.disabled=true;
      const key = ["male","female"].includes(mode.value) ? mode.value : current.value;
      try {
        const prompt=[task.value,...data[current.value].map(format)].filter(Boolean).join("\n").slice(0,5000);
        const result = await request(endpoint+"/generate","POST",{mode:mode.value,prompt},32000);
        data[key]=result.text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(parse);
        current.value=key;
        draw();
        status.textContent="Черновик готов. Проверьте строки перед сохранением.";
      } catch (error) { fail(error); } finally { generate.disabled=false; }
    });
    ai.prepend(el("summary","AI RP Studio"));
    ai.append(generate);
    const submit = button(shared ? "Опубликовать для покупателей" : "Сохранить отыгровку",async () => {
      submit.disabled=true;
      try { await save(data,item,item?.archived || false); closeEditor(); await load(); status.textContent="Сохранено."; }
      catch (error) { fail(error); } finally { submit.disabled=false; }
    });
    editor.append(lines,button("Добавить строку",() => { data[current.value].push({type:"speech",text:""}); draw(); }),
      button("Предварительный просмотр",() => { output.textContent=data[current.value].map(format).join("\n") || "Вариант пуст."; output.hidden=false; }),
      output,ai,submit,button("Закрыть редактор",closeEditor));
    draw();
  }
  if (!readOnly) toolbar.append(button("+ Добавить отыгровку",() => edit(null)),scope);
  toolbar.append(rolesFilter,query);
  rolesFilter.addEventListener("change",render);
  query.addEventListener("input",render);
  scope.addEventListener("change",render);
  root.append(el("h2",shared ? "Общие отыгровки" : "Мои отыгровки"),toolbar,status,editor,list);
  void load().catch(fail);
  return root;
}
