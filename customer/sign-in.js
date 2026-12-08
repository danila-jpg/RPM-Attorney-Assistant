const loginTab = document.getElementById("loginTab");
const registerTab = document.getElementById("registerTab");
const loginForm = document.getElementById("loginForm");
const registerForm = document.getElementById("registerForm");
const message = document.getElementById("message");
const discordSignIn = document.getElementById("discordSignIn");

function showMessage(text) {
  message.textContent = text;
  message.classList.add("visible");
}

function switchTab(register) {
  loginForm.hidden = register;
  registerForm.hidden = !register;
  loginTab.classList.toggle("active", !register);
  registerTab.classList.toggle("active", register);
  message.classList.remove("visible");
}

loginTab.addEventListener("click", () => switchTab(false));
registerTab.addEventListener("click", () => switchTab(true));

const discordResult = new URLSearchParams(location.search).get("discord");
if (discordResult) {
  showMessage(discordResult === "devices"
    ? "Достигнут лимит двух устройств. Обратитесь в поддержку."
    : "Вход через Discord не выполнен. Войдите по паролю RPM и проверьте привязку.");
  history.replaceState(null,"",location.pathname);
}
fetch("/api/customer/discord/available").then(response => response.json()).then(({ enabled }) => {
  discordSignIn.hidden = !enabled;
}).catch(() => {});

async function sendForm(form, endpoint) {
  const button = form.querySelector("button[type=submit]");
  const label = button.textContent;
  button.disabled = true;
  form.setAttribute("aria-busy", "true");
  button.textContent = "Подождите…";
  message.classList.remove("visible");

  const data = Object.fromEntries(new FormData(form).entries());

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(data)
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(result.error || "Не удалось выполнить запрос.");
    }

    if (result.success) {
      window.location.href = "/app/account.html";
      return;
    }

    showMessage("Сервер не подтвердил операцию.");
  } catch (error) {
    showMessage(error.message || "Ошибка подключения к серверу.");
  } finally {
    button.disabled = false;
    form.removeAttribute("aria-busy");
    button.textContent = label;
  }
}

loginForm.addEventListener("submit", event => {
  event.preventDefault();
  sendForm(loginForm, loginForm.action);
});

registerForm.addEventListener("submit", event => {
  event.preventDefault();
  sendForm(registerForm, registerForm.action);
});

import { mountPlanCards } from "/subscription-plans.js";
const catalog = document.getElementById("publicPlanCards");
mountPlanCards(catalog).catch(() => { catalog.textContent = "Каталог временно недоступен."; });
