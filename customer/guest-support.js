const endpoint = "/api/guest-support";
const $ = id => document.getElementById(id);
const create = $("guest-create");
const reply = $("guest-reply");
const status = $("guest-status");
const readToken = () => /^#[A-Za-z0-9_-]{43}$/u.test(location.hash) ? location.hash.slice(1) : "";
let refreshRunning = false, previous = "";

async function request(path, method = "GET", data, token = readToken()) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (data) headers["Content-Type"] = "application/json";
  const response = await fetch(endpoint+path,{method,headers,cache:"no-store",credentials:"omit",
    signal:AbortSignal.timeout(10000),body:data && JSON.stringify(data)});
  const result = await response.json().catch(()=>null);
  if (!response.ok) throw new Error(result?.error || (response.status === 404 ? "Обращение недоступно. Проверьте ссылку." : "Не удалось выполнить запрос ("+response.status+")."));
  return result;
}
async function refresh() {
  const token = readToken();
  if (refreshRunning || !token) return;
  refreshRunning = true;
  try {
    const data = await request("/thread","GET",undefined,token);
    if (token !== readToken()) return;
    const version = JSON.stringify([data.ticket.status,data.messages.at(-1)?.id,data.messages.length]);
    if (version === previous) return;
    previous = version;
    $("guest-subject").textContent = data.ticket.subject;
    reply.hidden = data.ticket.status === "closed";
    $("guest-messages").replaceChildren(...data.messages.map(message=>{
      const row=document.createElement("li"), sender=document.createElement("strong"), time=document.createElement("small"), text=document.createElement("p");
      sender.textContent=message.sender_label;
      time.textContent=" · "+new Date(message.created_at).toLocaleString("ru");
      text.textContent=message.message;
      row.toggleAttribute("data-admin",message.sender_type==="admin");
      row.append(sender,time,text);
      return row;
    }));
    status.textContent = "";
  } catch(error) { status.textContent=error.message; }
  finally { refreshRunning=false; }
}
function enter() {
  const token=readToken();
  previous="";
  create.hidden=Boolean(token);
  $("guest-thread").hidden=!token;
  $("guest-messages").replaceChildren();
  $("guest-link").value=token?location.href:"";
  if(token) void refresh();
}
function run(form,submit) {
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    event.submitter.disabled=true;
    try { await submit(Object.fromEntries(new FormData(form))); }
    catch(error) { status.textContent=error.message; }
    finally { event.submitter.disabled=false; }
  });
}
run(create,async data=>{
  const file = data.screenshot;
  delete data.screenshot;
  if (file.size) {
    if (file.size > 1048576) throw new Error("Скриншот превышает 1 МБ.");
    data.image = await new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload=()=>resolve(reader.result.split(",")[1]);
      reader.onerror=()=>reject(new Error("Не удалось прочитать файл."));
      reader.readAsDataURL(file);
    });
  }
  const result=await request("","POST",data);
  location.hash=new URL(result.url,location.origin).hash;
  create.reset();
});
run(reply,async data=>{
  await request("/thread","POST",data);
  reply.reset();
  await refresh();
});
$("guest-copy").addEventListener("click",async ()=>{
  try { await navigator.clipboard.writeText($("guest-link").value); status.textContent="Ссылка скопирована."; }
  catch { $("guest-link").select(); }
});
window.addEventListener("hashchange",enter);
setInterval(()=>{if(!document.hidden) void refresh();},12000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden) void refresh();});
enter();
