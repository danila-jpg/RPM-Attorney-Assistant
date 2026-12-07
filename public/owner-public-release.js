const form = document.querySelector("#publicReleaseForm");
const { discordUrl, maintenanceService, maintenanceUntil } = form.elements;
const message = document.querySelector("#publicReleaseMessage");
const save = form.querySelector("button");

function show(settings) {
  discordUrl.value = settings.discordUrl;
  maintenanceService.value = settings.maintenanceService;
  const date = settings.maintenanceUntil ? new Date(settings.maintenanceUntil) : null;
  maintenanceUntil.value = date ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
  maintenanceUntil.required = Boolean(maintenanceService.value);
}

async function request(options) {
  const response = await fetch("/api/owner/public-release", options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Настройки сейчас недоступны.");
  return result;
}

document.addEventListener("owner-section", async event => {
  if (event.detail !== "publicRelease") return;
  save.disabled = true;
  message.textContent = "Загрузка настроек…";
  try {
    show(await request());
    message.textContent = "";
    save.disabled = false;
  } catch {
    message.textContent = "Не удалось загрузить настройки. Откройте раздел повторно.";
  }
});

maintenanceService.addEventListener("change", () => {
  maintenanceUntil.required = Boolean(maintenanceService.value);
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  save.disabled = true;
  message.textContent = "Сохранение…";
  try {
    show(await request({
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        discordUrl: discordUrl.value, maintenanceService: maintenanceService.value,
        maintenanceUntil: maintenanceService.value ? new Date(maintenanceUntil.value).toISOString() : null
      })
    }));
    message.textContent = "Настройки опубликованы.";
  } catch (error) {
    message.textContent = error.message || "Не удалось сохранить настройки.";
  } finally {
    save.disabled = false;
  }
});
