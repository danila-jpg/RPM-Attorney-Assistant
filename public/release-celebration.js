import { discordIcon } from "/site/discord-icon.js";
import { renderRich } from "/rich-notice.js";

const endpoint = "/api/customer/release-event/";
const palette = ["#ad78fc", "#f6cd76", "#fff", "#8adaff", "#7546f6"];
const formatDate = value => new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "Europe/Riga" }).format(new Date(value));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

async function request(path, method = "GET") {
  const response = await fetch(endpoint + path, { method });
  if (response.status === 204 || response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error("Не удалось загрузить информацию о релизе.");
  return response.json();
}

function discord() {
  const link = element("a", "Присоединиться к Discord", "discord-link");
  link.href = "https://discord.gg/GHCx6uRtM";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.insertAdjacentHTML("afterbegin", discordIcon);
  fetch("/api/public/community").then(r => r.ok ? r.json() : {}).then(({ discordUrl }) => {
    if (/^https:\/\/discord\.gg\/[A-Za-z0-9-]+$/u.test(discordUrl)) link.href = discordUrl;
  }).catch(() => {});
  return link;
}

function confetti(dialog, seconds) {
  if (!seconds || document.documentElement.dataset.motion === "reduce" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = element("canvas", "", "release-confetti");
  canvas.setAttribute("aria-hidden", "true");
  dialog.append(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas.remove();
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  resize();
  addEventListener("resize", resize);
  const particles = Array.from({ length: Math.min(115, Math.max(45, Math.round(innerWidth / 8))) }, (_, i) => ({
    x: Math.random(), y: -Math.random() * 0.9, speed: 0.29 + Math.random() * 0.37,
    tilt: Math.random() * Math.PI, color: palette[i % palette.length]
  }));
  const start = performance.now();
  let frame;
  function stop() {
    cancelAnimationFrame(frame);
    removeEventListener("resize", resize);
    canvas.remove();
  }
  dialog.addEventListener("close", stop, { once: true });
  function draw(now) {
    const time = (now - start) / 1000;
    if (time >= seconds) return stop();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = Math.min(1, (seconds - time) * 2);
    for (const p of particles) {
      ctx.setTransform(1, 0, 0, 1, (p.x + Math.sin(p.tilt + time * 2) * 0.045) * canvas.width,
        (p.y + time * p.speed) * canvas.height);
      ctx.rotate(p.tilt + time * 3);
      ctx.fillStyle = p.color;
      ctx.fillRect(0, 0, 8, 4);
    }
    ctx.resetTransform();
    frame = requestAnimationFrame(draw);
  }
  frame = requestAnimationFrame(draw);
}

async function saveCard({ event, reward }) {
  const canvas = element("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 1200, 630);
  gradient.addColorStop(0, "#231238");
  gradient.addColorStop(1, "#100a21");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = "#d8ad61";
  ctx.lineWidth = 2;
  ctx.strokeRect(30, 30, 1140, 570);
  const logo = new Image();
  logo.src = "/site/logo.png";
  if (await logo.decode().then(() => true, () => false)) ctx.drawImage(logo, 558, 60, 84, 84);
  ctx.textAlign = "center";
  const line = (text, y, font, color = "#fff") => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(text, 600, y, 1010);
  };
  line("RPM Attorney Assistant", 204, "bold 52px Georgia");
  line("Официальный релиз", 267, "32px system-ui", "#e7dafa");
  line(reward ? "Beta Tester — Founding Member" : "Памятная карточка", 353, "bold 43px Georgia", "#f6cd76");
  line("QuantumMuse", 425, "32px system-ui");
  line(formatDate(event.release_at) + "  ·  v" + event.version, 501, "25px system-ui", "#d9c9ed");
  if (reward) line("ID награды  " + reward.reward_id, 552, "21px system-ui", "#e7dafa");
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Не удалось сохранить карточку.");
  const url = URL.createObjectURL(blob);
  const link = element("a");
  link.href = url;
  link.download = "rpm-release-" + event.version + ".png";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function showCelebration(data, animate = false) {
  const { event, rpName, reward } = data;
  const dialog = element("dialog", "", "release-dialog");
  dialog.setAttribute("aria-label", "Поздравление с релизом");
  const shell = element("div", "", "release-shell");
  const brand = element("div", "", "release-brand");
  const logo = element("img");
  logo.src = "/site/logo.png"; logo.width = 52; logo.height = 52; logo.alt = "";
  brand.append(logo, element("span", formatDate(event.release_at) + " · v" + event.version));
  const close = button("Закрыть", () => dialog.close());
  close.className = "release-close";
  close.autofocus = true;
  shell.append(brand, close, element("h2", "Поздравляем, " + rpName + "!"),
    element("p", "RPM Attorney Assistant официально вышел в релиз!", "release-lead"));
  for (const text of (event.greeting || "Сегодня начинается новая глава истории нашего проекта.").split(/\n\s*\n/u)) {
    shell.append(element("p", text.replaceAll("{RP_NAME}", () => rpName)));
  }
  if (reward) {
    shell.append(
      element("p", "Спасибо, что поддерживали RPM Attorney Assistant ещё на этапе бета-тестирования. Благодаря вашей поддержке, предложениям и обратной связи наш помощник стал лучше."),
      element("p", "Мы проделали большой путь от первых экспериментальных версий до полноценного приложения."),
      element("p", "Но это только начало!"),
      element("p", "Мы продолжим развивать проект, добавлять новые инструменты, улучшать искусственный интеллект и прислушиваться к вашим предложениям."));
    const award = element("section", "", "release-award");
    award.append(element("h3", "Ваша эксклюзивная награда — Beta Tester"),
      element("p", "В честь официального релиза пользователи, которые поддерживали проект до его выхода, смогут получить специальную роль Beta Tester на нашем Discord-сервере."),
      element("p", "Перед закрытием этого окна сделайте скриншот поздравления или сохраните памятную карточку. Владелец сможет подтвердить участие по идентификатору награды."),
      element("p", "Присоединяйтесь к нашему Discord-серверу и обратитесь к администрации для получения роли."),
      element("p", reward.reward_id, "release-id"));
    shell.append(award);
  }
  shell.append(element("p", "Подробнее об изменениях можно узнать в разделе новостей."),
    element("p", "Спасибо, что стали частью истории RPM Attorney Assistant!", "release-lead"),
    element("p", "С уважением,\nQuantumMuse — разработчик RPM Attorney Assistant.", "release-signature"));
  const status = element("p");
  status.setAttribute("role", "status");
  const news = element("a", "Что нового?");
  news.href = "/updates";
  const actions = element("div", "", "release-actions");
  actions.append(discord(), news, button("Сохранить поздравление", () => {
    saveCard(data).catch(error => { status.textContent = error.message; });
  }), button("Продолжить работу", () => dialog.close()));
  const footer = element("footer", "", "release-footer");
  footer.append(actions, status);
  dialog.append(shell, footer);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  if (animate) confetti(dialog, event.animation_seconds);
}

const account = document.getElementById("releaseRewards");
if (account) {
  request("reward").then(data => {
    const body = account.querySelector(".release-reward-body");
    if (!data) return;
    body.replaceChildren(element("h3", "Beta Tester — Founding Member"),
      element("p", "Вы поддерживали RPM Attorney Assistant до официального релиза и стали частью истории проекта."),
      element("p", "Подтверждено · право получено " + formatDate(data.reward.eligible_since)),
      element("p", data.reward.reward_id, "release-id"));
    const actions = element("div", "", "release-actions");
    actions.append(button("Посмотреть поздравление", () => showCelebration(data)), button("Сохранить карточку", () => {
      saveCard(data).catch(error => { account.querySelector("output").textContent = error.message; });
    }), discord());
    body.append(actions);
  }).catch(error => { account.querySelector("output").textContent = error.message; });
  request("notice").then(data => {
    if (!data) return;
    const news = element("details", "", "release-news");
    const content = element("div");
    renderRich(content, data.rich_html);
    news.append(element("summary", data.title), content);
    (document.getElementById("overview") || account).append(news);
  }).catch(() => {});
}

if (account || document.querySelector("[data-release-claim]")) {
  const claim = () => request("claim", "POST").then(data => {
    if (data) showCelebration(data, true);
  }).catch(() => {});
  if (document.visibilityState === "visible") claim();
  else document.addEventListener("visibilitychange", function visible() {
    if (document.visibilityState !== "visible") return;
    document.removeEventListener("visibilitychange", visible);
    claim();
  });
}
