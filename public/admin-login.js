import { normalizeAuthReturnPath } from "/auth-return.js";

document.getElementById("login").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button:not([type="button"])');
  const status = document.getElementById("status");
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = "Вход…";
  try {
    const response = await fetch("/api/admin/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Не удалось войти.");
    const session = await fetch("/api/panel/permissions", { cache: "no-store" });
    if (!session.ok) throw new Error("Сессия входа не подтверждена. Проверьте, разрешены ли cookies для этого сайта.");
    const permissions = await session.json();
    if (!permissions.isAdmin) throw new Error("Сессия администратора не подтверждена. Повторите вход.");
    const requested = new URLSearchParams(location.search).get("returnTo");
    const returnTo = normalizeAuthReturnPath(requested, permissions.isOwner);
    location.assign(returnTo || (permissions.isOwner ? "/owner" : "/admin"));
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
