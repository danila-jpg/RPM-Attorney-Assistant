const panel = document.getElementById("linkedAccounts");
const node = name => panel.querySelector('[data-discord="' + name + '"]');
const dialog = node("confirm");
const confirmation = dialog.querySelector("form");
const preferences = node("preferences");
let action;
let data;
let busy = false;
const path = "/api/customer/discord";

async function request(suffix = "",method = "GET",body = {}) {
  const response = await fetch(path + suffix,method === "GET" ? { cache:"no-store" } : {
    method,headers:{ "Content-Type":"application/json" },body:JSON.stringify(body)
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || (response.status === 409
      ? "Действие уже выполнено или недоступно. Проверьте настройки." : "Не удалось выполнить запрос."));
  }
  if (response.status === 200) return response.json();
}

function render() {
  const { profile,active,expiresAt,enabled,dm,roles } = data;
  node("name").textContent = profile?.name || "Discord";
  node("connection").textContent = profile ? "Подключён" : enabled ? "Аккаунт не подключён" : "Подключение пока недоступно";
  node("avatar").hidden = !profile?.avatar;
  if (profile?.avatar) node("avatar").src = profile.avatar;
  for (const name of ["facts","unlink"]) node(name).hidden = !profile;
  node("invite").hidden = !profile || profile.member === true;
  node("link").hidden = Boolean(profile) || !enabled;
  node("preferences").hidden = !profile || !dm;
  node("test").hidden = !profile?.dmEnabled || !dm;
  node("sync").hidden = !profile || !roles;
  node("privacy").hidden = profile?.dmStatus !== "blocked";
  if (!profile) return;
  const end = expiresAt ? new Date(expiresAt) : null;
  const minutes = active ? Math.max(0,Math.ceil((end - Date.now())/60000)) : 0;
  node("linked").textContent = new Date(profile.linkedAt).toLocaleDateString("ru-RU");
  node("access").textContent = (active ? "Активна" : "Нет действующей подписки") + (end ? " · " + end.toLocaleString("ru-RU") : "");
  node("remaining").textContent = [Math.floor(minutes/1440) + " дн.",Math.floor(minutes%1440/60) + " ч",minutes%60 + " мин"].join(" ");
  node("roles").textContent = profile.roles.join(" · ") || "Пока нет";
  node("dm").textContent = !profile.dmEnabled || !dm ? "Выключены" : ({
    blocked:"Discord запрещает доставку",sent:"Последняя доставка успешна",failed:"Ошибка доставки"
  })[profile.dmStatus] || "Включены";
  preferences.elements.enabled.checked = profile.dmEnabled;
  for (const input of preferences.querySelectorAll('[name="category"]')) input.checked = profile.categories.includes(input.value);
}

async function load() { data = await request(); render(); }
async function run(task,output = node("feedback")) {
  if (busy) return;
  busy = true;
  output.textContent = "";
  panel.setAttribute("aria-busy","true");
  try { await task(); } catch (error) { output.textContent = error.message; }
  finally { busy = false; panel.removeAttribute("aria-busy"); }
}

for (const name of ["link","unlink"]) node(name).addEventListener("click",() => {
  action = name;
  confirmation.reset();
  node("confirm-title").textContent = name === "link" ? "Подключить Discord" : "Отключить Discord";
  node("opt-in").hidden = name !== "link" || !data.dm;
  node("confirm-feedback").textContent = "";
  dialog.showModal();
});
node("cancel").addEventListener("click",() => dialog.close());
dialog.addEventListener("close",() => confirmation.reset());
confirmation.addEventListener("submit",event => {
  event.preventDefault();
  run(async () => {
    const password = confirmation.elements.password.value;
    const optIn = !node("opt-in").hidden && confirmation.elements.optIn.checked;
    confirmation.elements.password.value = "";
    const result = await request("/" + action,"POST",{ password,optIn });
    if (action === "link") return location.assign(result.url);
    dialog.close();
    location.reload();
  },node("confirm-feedback"));
});
preferences.addEventListener("submit",event => {
  event.preventDefault();
  run(async () => {
    const values = new FormData(preferences);
    await request("/preferences","PUT",{ enabled:values.has("enabled"),categories:values.getAll("category") });
    await load();
    node("feedback").textContent = "Настройки сохранены.";
  });
});
node("check").addEventListener("click",() => run(async () => {
  await load();
  node("feedback").textContent = data.profile ? "Привязка подтверждена." : "Discord не подключён.";
}));
node("test").addEventListener("click",() => run(async () => {
  await request("/test","POST");
  node("feedback").textContent = "Тест поставлен в очередь. Проверьте личные сообщения.";
}));
node("sync").addEventListener("click",() => run(async () => {
  await request("/roles","POST");
  node("feedback").textContent = "Синхронизация ролей поставлена в очередь.";
}));
const result = new URLSearchParams(location.search).get("discord");
run(async () => {
  await load();
  if (result) {
    node("feedback").textContent = result === "linked" ? "Discord подключён." :
      result === "conflict" ? "Один из аккаунтов уже связан." : "Подключение не завершилось.";
    history.replaceState(null,"",location.pathname + location.hash);
  }
});
