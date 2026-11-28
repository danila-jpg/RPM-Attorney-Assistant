import { mountPlanCards } from "/subscription-plans.js";
const catalog = document.getElementById("publicPlanCards");
mountPlanCards(catalog).catch(() => {
  catalog.textContent = "Каталог временно недоступен. Повторите попытку позже.";
});
