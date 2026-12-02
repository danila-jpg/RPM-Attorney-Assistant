import { element, request } from "./workspace-common.js";

const panel = document.getElementById("legislativeAccess");
const form = panel.querySelector("form");
const status = panel.querySelector("[role=status]");
const endpoint = "/api/owner/legislative-access";

async function load() {
  const rows = await request(endpoint);
  panel.querySelector("[data-grants]").replaceChildren(...rows.map(row => {
    const role = [...form.elements.role.options].find(option => option.value === row.role)?.textContent;
    return element("li", row.username + " · " + (role || row.role));
  }));
}
panel.addEventListener("toggle", () => {
  if (panel.open) load().catch(error => { status.textContent = error.message; });
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = form.querySelector("button");
  submit.disabled = true;
  try {
    await request(endpoint, "PUT", { username: form.elements.username.value.trim(), role: form.elements.role.value || null });
    await load();
    status.textContent = "Права сохранены.";
  } catch (error) { status.textContent = error.message; }
  finally { submit.disabled = false; }
});
