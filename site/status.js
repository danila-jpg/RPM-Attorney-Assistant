const status = document.querySelector("#publicStatus");
const labels = {
  operational: "Работает",
  degraded: "Нестабильная работа",
  offline: "Недоступен",
  maintenance: "Технические работы",
  unknown: "Статус неизвестен"
};
const formatDate = date => new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" }).format(new Date(date));

try {
  const response = await fetch("/api/public/status", { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error();
  const { checkedAt, services } = await response.json();
  const list = document.createElement("dl");
  for (const service of services) {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = service.name;
    description.dataset.state = service.state;
    description.textContent = labels[service.state] || labels.unknown;
    if (service.maintenanceUntil) description.append(" до " + formatDate(service.maintenanceUntil));
    list.append(term, description);
  }
  const timestamp = document.createElement("p");
  timestamp.textContent = "Проверено " + formatDate(checkedAt);
  status.replaceChildren(list, timestamp);
} catch {
  status.textContent = "Статус неизвестен. Обновите страницу для повторной проверки.";
}
