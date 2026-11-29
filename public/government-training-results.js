import { byId,element,request } from "./workspace-common.js";

const endpoint = "/api/workspace/government/training-results";
const form = byId("governmentTrainingFilter");
const rows = byId("governmentTrainingRows");
const status = byId("governmentTrainingStatus");
const controls = byId("governmentTrainingSettings");
let version = 0;
async function results() {
  const current = ++version;
  const query = new URLSearchParams(new FormData(form));
  const data = await request(endpoint + "?" + query);
  if (current !== version) return;
  byId("governmentTrainingCsv").href = endpoint + "/export.csv?" + query;
  rows.replaceChildren(...data.map(item => {
    const row = element("tr");
    row.append(...[item.nickname,item.title,item.score + "/100",item.attempts,item.best,item.average,
      item.seconds + " с",new Date(item.completed_at).toLocaleString("ru-RU")].map(value => element("td",value)));
    return row;
  }));
  status.textContent = data.length ? "Попыток в выборке: " + data.length : "Завершённых попыток по этим фильтрам пока нет.";
}
async function settings() {
  const data = await request(endpoint + "/settings");
  for (const item of data) {
    form.elements.role.append(element("option",item.title,{value:item.role}));
    const row = element("form",null,{class:"partner-actions"});
    const label = element("label",item.title);
    const score = element("input",null,{type:"number",required:"",min:0,max:100,step:1,value:item.passing_score});
    const button = element("button","Сохранить порог",{type:"submit"});
    label.append(score);
    row.append(label,button);
    row.addEventListener("submit",async event => {
      event.preventDefault();
      button.disabled = true;
      try {
        await request(endpoint + "/settings/" + item.role,"PUT",{score:Number(score.value)});
        status.textContent = "Проходной балл обновлён для новых попыток.";
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    });
    controls.append(row);
  }
}
const failure = error => { status.textContent = error.message; };
form.addEventListener("submit",event => { event.preventDefault(); void results().catch(failure); });
void Promise.all([results(),settings()]).catch(failure);
