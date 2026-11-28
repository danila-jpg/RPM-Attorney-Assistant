const form = document.getElementById("recovery");
const status = document.getElementById("status");

form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const data = new FormData(form);
  button.disabled = true;
  button.textContent = "Проверяем аккаунт…";
  status.textContent = "";
  try {
    const response = await fetch("/api/admin/device-recovery", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: data.get("username"),
        password: data.get("password"),
        confirmation: data.get("confirm") === "on" ? "revoke-my-devices" : ""
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось восстановить доступ.");
    form.elements.password.value = "";
    form.hidden = true;
    status.textContent = `Готово. Отозвано устройств: ${result.revokedDevices}; завершено сессий: ${result.endedSessions}. Теперь войдите заново.`;
    const link = document.createElement("a");
    link.href = "/admin-login";
    link.textContent = "Перейти ко входу администратора";
    status.append(document.createElement("br"), link);
  } catch (error) {
    status.textContent = error instanceof TypeError
      ? "Не удалось связаться с сервером. Проверьте соединение и повторите попытку."
      : error.message;
  } finally {
    if (!form.hidden) {
      button.disabled = false;
      button.textContent = "Подтвердить и восстановить доступ";
    }
  }
});
