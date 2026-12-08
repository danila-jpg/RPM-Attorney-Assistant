import { element } from "./workspace-common.js";
const $ = id => document.getElementById(id);
const wrap = document.querySelector(".wrap");
const content = $("owner-content");
const nav = $("mainTabs");
const toggle = $("owner-menu-toggle");
const dialog = $("owner-search");
const search = dialog.querySelector("input");
const results = $("owner-search-results");
const groups = [
  ["Бизнес",[
    ["overview","Обзор","⌂"],["orders","Заказы","▤","ordersSection"],["plans","Подписки и тарифы","◇","plansSection"],
    ["partners","Партнёры","♧","partners"],["payouts","Выплаты","↗","payouts"],
    ["customers","Покупатели","♙",null,"/index.html?tab=customers"]
  ]],
  ["Персонал",[
    ["admins","Администраторы","♙","adminMessage"],["support","Поддержка","□",null,"/index.html?tab=support"]
  ]],
  ["Контент",[
    ["communityNews","Публичные новости","◇","communityNews"],
    ["workspaceAnnouncements","Уведомления","✦","workspaceAnnouncements"],
    ["normativeSources","Нормативная база","§","normativeSources"],
    ["governmentEditions","Документы Мэрии","▤","governmentEditions"],
    ["roleplayOwner","RP-отыгровки","◇","roleplayOwner"],["governmentLinks","Ссылки и аттестации","↗","governmentLinks"],
    ["ownerHelpMetrics","Центр помощи","?","ownerHelpMetrics"]
  ]],
  ["Система",[
    ["discordIntegration","Discord-интеграция","↗","discordIntegration"],
    ["aiSettings","Настройки ИИ","⚙","aiSettings"],
    ["releaseEvent","Событие релиза","✦","releaseEvent"],
    ["publicRelease","Публичный сайт","◇","publicRelease"],
    ["legislativeAccess","Доступ к Legislative Studio","⚿","legislativeAccess"],
    ["governmentTrainingResults","Результаты обучения","▥","governmentTrainingResults"],
    ["metrics","Метрики инструментов","▥","ownerLiveMetrics"],["audit","Журнал действий","◷","audit"]
  ]]
];
const entries = groups.flatMap(([,items])=>items);
const panels = new Map();
const panelChildren = [...content.children];
for (const [key,label,icon,id] of entries) {
  if (!id) continue;
  const target = $(id);
  if (!target) continue;
  const panel = panelChildren.find(child=>child===target || child.contains(target));
  if (panel) panels.set(panel,key);
}
if ($("ownerPracticeUsage")) {
  const panel=panelChildren.find(child=>child.contains($("ownerPracticeUsage")));
  if (panel) panels.set(panel,"metrics");
}
for (const child of panelChildren) {
  if (!panels.has(child) && child.matches(".section,.layout,.grid,.filters,details,#globalMessage")) panels.set(child,"overview");
}
function navigate(key) {
  if (location.hash !== "#"+key) location.hash=key;
  else activate();
}
function link([key,label,icon,,url]) {
  const node=element("a",null,{href:url || "#"+key});
  node.dataset.section=key;
  node.append(element("span",icon,{"aria-hidden":"true"}),element("span",label));
  return node;
}
for (const [title,items] of groups) {
  const section=element("div");
  section.append(element("h2",title),...items.map(link));
  nav.append(section);
}
function activate() {
  const requested=location.hash.slice(1);
  const selected=entries.some(([key,,, ,url])=>key===requested&&!url) ? requested : "overview";
  for (const [panel,key] of panels) panel.hidden=key!==selected;
  for (const item of nav.querySelectorAll("a")) {
    if (item.dataset.section===selected) item.setAttribute("aria-current","page");
    else item.removeAttribute("aria-current");
  }
  document.dispatchEvent(new CustomEvent("owner-section",{detail:selected}));
}
toggle.addEventListener("click",()=>{
  nav.hidden=!nav.hidden;
  wrap.classList.toggle("owner-nav-collapsed",nav.hidden);
  toggle.setAttribute("aria-expanded",String(!nav.hidden));
});
function filter() {
  const value=search.value.trim().toLocaleLowerCase("ru");
  results.replaceChildren(...entries.filter(([,label])=>label.toLocaleLowerCase("ru").includes(value)).map(link));
}
const openSearch=()=>{filter();dialog.showModal();search.focus();};
$("owner-search-open").addEventListener("click",openSearch);
search.addEventListener("input",filter);
results.addEventListener("click",event=>{
  const item=event.target.closest("a");
  if (!item) return;
  dialog.close();
  if (item.hash) { event.preventDefault(); navigate(item.dataset.section); }
});
document.addEventListener("keydown",event=>{
  if (!(event.ctrlKey||event.metaKey) || event.key.toLowerCase()!=="k" || event.target.closest("input,textarea,[contenteditable]")) return;
  event.preventDefault();
  if(!dialog.open) openSearch();
});
window.addEventListener("hashchange",activate);
activate();
