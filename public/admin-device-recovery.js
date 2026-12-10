const form = document.getElementById("recovery");
const status = document.getElementById("status");
const devices = document.getElementById("devices");
const button = form.querySelector('button[type="submit"]');

form.elements.username.addEventListener("input", resetSelection);
form.elements.password.addEventListener("input", resetSelection);

function resetSelection() {
  devices.hidden = true;
  devices.disabled = true;
  form.elements.deviceId.replaceChildren();
  form.elements.confirm.checked = false;
  button.textContent = "Показать устройства";
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (button.disabled) return;
  const data = new FormData(form);
  const listing = devices.disabled;
  button.disabled = true;
  form.elements.username.readOnly = true;
  form.elements.password.readOnly = true;
  status.textContent = "";
  try {
    const response = await fetch("/api/admin/device-recovery", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: data.get("username"),
        password: data.get("password"),
        action: listing ? "list" : "revoke",
        deviceId: data.get("deviceId"),
        confirmation: data.get("confirm") === "on" ? "revoke-selected-device" : ""
      })
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 409) resetSelection();
      throw new Error(result.error || "Не удалось восстановить доступ.");
    }
    if (listing) {
      if (!result.devices.length) {
        status.textContent = "Активных устройств нет. Вы можете войти.";
        return;
      }
      const date = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "medium" });
      form.elements.deviceId.add(new Option("Выберите устройство", ""));
      for (const device of result.devices) {
        const label = device.device_name || "Устройство";
        const created = date.format(new Date(device.created_at));
        const lastSeen = date.format(new Date(device.last_seen_at));
        form.elements.deviceId.add(new Option(`${label} · добавлено ${created} · последний вход ${lastSeen}`, device.id));
      }
      devices.disabled = false;
      devices.hidden = false;
      button.textContent = "Отозвать выбранное устройство";
      form.elements.deviceId.focus();
      return;
    }
    form.elements.password.value = "";
    form.hidden = true;
    status.textContent = "Выбранное устройство отозвано. Теперь войдите заново.";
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
      form.elements.username.readOnly = false;
      form.elements.password.readOnly = false;
    }
  }
});
