import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderNews } from "./news-content.js";
import { defaultDiscord } from "./public-release.js";

const origin = "https://rpm-attorney-assistant.onrender.com";
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const policy = [
  "default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  "form-action 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self' blob:"
];

function contentSecurityPolicy({ nonce, workspace = false, newsImages = false } = {}) {
  const scripts = ["'self'"];
  if (nonce) scripts.push("'nonce-" + nonce + "'");
  return [...policy.map(rule => newsImages && rule.startsWith("img-src ") ? rule + " https:" : rule), "script-src " + scripts.join(" "), "script-src-attr 'none'",
    workspace ? "frame-src 'self' blob:" : "frame-src 'none'"].join("; ");
}

export function sendProtectedPage(res, html, { newsImages = false } = {}) {
  const nonce = randomBytes(24).toString("base64");
  const body = html.replace(/<script(?=[\s>])/gu, '<script nonce="' + nonce + '"');
  return res.set({
    "Cache-Control": "no-store",
    "Content-Security-Policy": contentSecurityPolicy({ nonce, workspace: true, newsImages })
  }).type("html").send(body);
}

export function browserSecurity(req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
    "Content-Security-Policy": contentSecurityPolicy()
  });
  if (process.env.RENDER_GIT_COMMIT) res.set("X-RPM-Revision", process.env.RENDER_GIT_COMMIT);
  const safe = ["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (/^\/(?:api|app|owner|admin[^/]*|workspace|practice|charters|training|legislative-studio|index\.html)(?:\/|$)/iu.test(req.path) || req.query.tab) {
    res.set("X-Robots-Tag", "noindex, nofollow");
  }
  if (process.env.RENDER === "true") {
    if (!req.secure) {
      if (safe && req.originalUrl.startsWith("/")) return res.redirect(308, origin + req.originalUrl);
      return res.sendStatus(403);
    }
    res.set("Strict-Transport-Security", "max-age=31536000");
  }
  if (req.path.toLowerCase().startsWith("/api/")) {
    res.set("Cache-Control", "no-store");
    const suppliedOrigin = req.get("Origin");
    if (!safe && (["cross-site", "same-site"].includes(req.get("Sec-Fetch-Site")) ||
        (suppliedOrigin && suppliedOrigin !== req.protocol + "://" + req.get("Host")))) {
      return res.status(403).json({ error: "Запрос должен исходить с сайта RPM Attorney Assistant." });
    }
  }
  next();
}

const discord = `<a class="discord-link" data-discord href="${defaultDiscord}" target="_blank" rel="noopener noreferrer">Присоединиться к Discord</a>`;
const community = `<section class="community"><h2>Официальное сообщество RPM Attorney Assistant</h2>
<p>Присоединяйтесь к нашему Discord-серверу, чтобы узнавать о новых обновлениях, получать техническую поддержку, оставлять предложения и общаться с другими пользователями.</p>${discord}</section>`;
const independence = "RPM Attorney Assistant — независимый помощник для ролевой игры. Проект не является официальным сервисом администрации RPM.";
const communityPages = new Set(["/contacts", "/support", "/help", "/developer"]);
const pages = {
  "/status": ["Статус системы", '<div id="publicStatus" aria-live="polite">Проверяем сервисы…</div><noscript>Включите JavaScript для проверки статуса.</noscript>'],
  "/privacy": ["Конфиденциальность", `<h2>Аккаунт и доступ</h2><p>Для регистрации сервис получает логин, RP-никнейм, одноразовый код и выбранный для RPM пароль. Сервер хранит хеш пароля. Cookie сессии и токен устройства нужны для входа и проверки устройства. В списке устройств может отображаться информация о браузере.</p>
    <h2>Данные рабочей панели</h2><p>Сервис хранит сохранённые дела и резервные копии, данные профиля, загруженные материалы, заказы, статусы лицензий и переписку с поддержкой. Сотрудники поддержки могут работать с обращениями и сведениями об аккаунте и подписке.</p>
    <h2>ИИ и микрофон</h2><p>При запуске функций ИИ сервер может передать Google Gemini текст запроса и контекст для ответа. В режиме серверной расшифровки в Gemini передаётся звук. Обработка речи в браузере зависит от его реализации. Пароль RPM в запросы ИИ не включается.</p>
    <h2>Управление данными</h2><p>В кабинете можно изменить профиль и пароль, отозвать устройство и управлять делами. Сервис может сохранять резервные копии дел. По вопросам доступа к данным, их исправления или удаления обратитесь в <a href="/support">поддержку</a>.</p>`],
  "/agreement": ["Пользовательское соглашение", `<h2>Назначение</h2><p>RPM Attorney Assistant предоставляет инструменты для разбора ситуаций и работы с материалами RP. Перед использованием результата пользователь проверяет применимость нормы и её редакцию.</p>
    <h2>Аккаунт</h2><p>Для регистрации требуется действующий одноразовый код. Пользователь отвечает за сохранность учётных данных и материалы, которые добавляет. Доступ к рабочей панели зависит от статуса аккаунта и лицензии.</p>
    <p>См. <a href="/terms">условия использования</a>, <a href="/subscription">условия подписки</a> и <a href="/privacy">политику конфиденциальности</a>.</p>`],
  "/terms": ["Условия использования", `<h2>Работа с материалами</h2><p>Используйте сервис для RP и добавляйте только материалы, которыми вправе пользоваться. Сверяйте выводы ИИ с редакцией правил и обстоятельствами сцены. Для правовых вопросов за пределами игры обращайтесь к квалифицированному специалисту.</p>
    <h2>Доступ и безопасность</h2><p>Пользуйтесь собственным аккаунтом. Храните пароль в тайне и отзывайте устройства, которыми больше не пользуетесь. Если заметили незнакомое устройство, обратитесь в <a href="/support">поддержку</a>.</p>`],
  "/subscription": ["Приобретение и продление подписки", `<h2>Приобретение</h2><p>Срок и стоимость указаны в <a href="/#plans">действующем каталоге</a>. Оплата производится игровой валютой RP и подтверждается администрацией вручную. После подтверждения первого заказа одноразовое приглашение используется для регистрации. Регистрация активирует лицензию на срок заказа.</p>
    <h2>Продление</h2><p>В кабинете выберите срок и создайте заказ на продление. Оплата подтверждается вручную. Итоговая дата доступна в кабинете после подтверждения. Для вопросов по заказу укажите его номер в обращении.</p>`],
  "/developer": ["О разработчике", `<p>RPM Attorney Assistant — проект для работы с законодательством и юридическими ситуациями в RP.</p><p>Разработчик в Telegram · <a href="https://t.me/QuantumMuse1">@QuantumMuse1</a>. Технические вопросы принимает <a href="/support">поддержка</a>.</p>`],
  "/contacts": ["Контакты", `<p>Разработчик в Telegram · <a href="https://t.me/QuantumMuse1">@QuantumMuse1</a></p><p>Администратор технической поддержки в Discord · <strong>Bombameneri</strong></p><p><a href="/app/account.html#supportSection">Обращения в личном кабинете</a></p>`],
  "/support": ["Техническая поддержка", `<h2>Без регистрации</h2><p><a href="/support/guest">Создать гостевое обращение</a></p><h2>Из личного кабинета</h2><p>Откройте <a href="/app/account.html#supportSection">раздел обращений</a>, укажите тему и опишите шаг, на котором возникла проблема. Ответ появится в переписке.</p><h2>Если войти не удаётся</h2><p>Напишите администратору поддержки в Discord · <strong>Bombameneri</strong>. Укажите логин и текст ошибки. Не отправляйте пароль или одноразовый код.</p><p><a href="/help">Открыть центр помощи</a></p>`],
  "/help": ["Центр помощи", `<details><summary>Где посмотреть награду Beta Tester?</summary><p>Откройте <a href="/app/account.html#releaseRewards">«Награды» в личном кабинете</a>. Если ваша покупка подтверждена до релиза, там появится памятная карточка. Покажите её администрации Discord для проверки идентификатора.</p></details>
    <details open><summary>Как создать аккаунт?</summary><p>После подтверждения оплаты получите одноразовый код. На <a href="/app/">странице входа</a> выберите «Регистрация» и задайте пароль для RPM.</p></details>
    <details><summary>Как начать разбор дела?</summary><p>Откройте рабочую панель из кабинета. Укажите обстоятельства и доказательства, выберите редакцию и запустите анализ. Проверьте найденные нормы перед сохранением результата.</p></details>
    <details><summary>Что делать, если достигнут лимит устройств?</summary><p>Откройте список устройств с уже доступного устройства и отзовите лишнее. Если войти не удаётся, обратитесь в <a href="/support">поддержку</a>.</p></details>
    <details><summary>Где посмотреть срок доступа?</summary><p>Дата окончания и статус доступны в <a href="/app/account.html#accountLicense">разделе подписки</a>.</p></details>`],
  "/updates": ["История обновлений", `<p>Версия веб-приложения в пакете · ${version}</p>
    <h2>0.12.2 · Панель праздничного события</h2><p>Исправлено отображение кнопок и загрузка настроек официального события.</p>
    <h2>0.12.1 · Праздничное событие</h2><p>Активация поздравления, управление наградами и отправка уведомления выполняются отдельно.</p>
    <h2>0.12.0 · Публичный релиз</h2><p>Обновлена главная, добавлены страница статуса, официальный Discord и памятная награда Beta Tester за подтверждённую покупку до релиза. Справочник адвоката продолжает искать по базе при сбое Gemini.</p>
    <h2>0.11.0 · Management &amp; Support Update</h2><p>Обновлены личный кабинет и панель владельца. В панели доступны нормативная база и редактор форматированных уведомлений. В поддержке появились гостевые обращения, архив с восстановлением, счётчики непрочитанных и настройка звука. При временной перегрузке Gemini запрос может быть повторён автоматически.</p>
    <h2>0.10.0 · Legislative Studio</h2><p>Проекты RPM SOUTH, сравнение редакций, проверка источников IC и OOC, редактор правок и законодательные инициативы. Раздел открывается в общем рабочем пространстве RPM, наследует тему и содержит учебный пример.</p>
    <h2>0.9.4 · RP Library 2.0</h2><p>Личные и общие RP-отыгровки, отдельные поля для готовых мужского и женского вариантов, построчное копирование и история общих шаблонов.</p>
    <h2>0.9.3 · RPM Government Assistant</h2><p>Обновлены обзор и навигация Мэрии, добавлен встроенный просмотр Устава и предпросмотр RP-команд. ИИ-помощник отвечает с проверяемыми ссылками. Доступны проверка дресс-кода, пять профилей RPM Training, перенос черновиков УДО в CRM и управление редакциями материалов.</p>
    <h2>0.9.2 · RPM AI Lecture Studio</h2><p>Конструктор учебных черновиков Gemini, самостоятельная подготовка по регламенту, библиотека с историей версий, экспорт и телесуфлёр.</p>
    <h2>0.9.1 · Мэрия и государственная служба</h2><p>Добавлены Устав Мэрии и шесть связанных источников, справочник по дресс-коду, RP-отыгровки и конструктор удостоверения, помощник по УДО, официальные аттестации и калькулятор надбавок.</p>
    <h2>0.9.0 · RPM Legal CRM 2.0</h2><p>В адвокатской практике доступны расширенные карточки клиентов, дела с доской Kanban, задачи и заседания в календаре, учёт игровых гонораров и аналитика. Добавлены шаблоны документов, печать в PDF и интерактивное обучение. Юридический ИИ и Live Assistant доступны из рабочего процесса по делу.</p>
    <h2>0.8.0 · Публичный сайт и безопасность</h2><p>Добавлены главная страница, справка, условия подписки и описание обработки данных. Обновлён вход в аккаунт. Лимиты запросов сохраняются при перезапуске.</p>
    <h2>0.8.1 · Восстановление доступа</h2><p>Добавлена проверка аккаунта перед отзывом старых устройств и сессий. Выход сохраняет привязку доверенного устройства для повторного входа.</p>
    <h2>Редакция АНК от 27.11.2026</h2><p>В библиотеке доступны 43 статьи действующей редакции и сравнение с предыдущей. В рабочем пространстве опубликовано уведомление.</p>
    <h2>Live Assistant</h2><p>Добавлена серверная расшифровка аудио через Gemini. Обновлены управление микрофоном и навигация.</p>
    <h2>Рабочая панель</h2><p>Добавлены структурированный анализ и рабочее пространство для ведения клиентов.</p>`]
};

const description = "Рабочая панель адвоката в RP. Разбирайте дела, сверяйте законы, ведите клиентов и готовьтесь к игровым сценам.";
const tools = [
  ["Анализ юридических дел", "Соберите факты и доказательства, чтобы подготовить аргументы защиты."],
  ["Проверка действий полиции", "Сверьте процедуру задержания и действия сотрудников с правилами RP."],
  ["Справочник адвоката", "Ищите нормы и справочные материалы по ключевым словам даже при сбое Gemini."],
  ["Legal CRM 2.0", "Ведите карточки клиентов, дела, задачи и финансовые записи."],
  ["Government Assistant", "Открывайте шаблоны, документы и ссылки для работы в Мэрии."],
  ["Legislative Studio", "Сравнивайте редакции и готовьте проекты изменений нормативных документов."],
  ["Live Assistant", "Используйте голос и текст, чтобы запросить подсказку во время сцены."],
  ["Lecture Studio", "Готовьте и проводите учебные лекции по материалам RP."],
  ["RPM Training", "Разбирайте учебные сценарии и проверяйте знание правил."],
  ["RP Library", "Находите и систематизируйте шаблоны RP-отыгровок."],
  ["Нормативная база", "Читайте документы и проверяйте, какая редакция правил применима к делу."],
  ["Личный кабинет", "Управляйте профилем, устройствами, заказами и подпиской."],
  ["Техническая поддержка", "Уточняйте вопросы о доступе и следите за ответами на обращения."]
];
const landing = `
<section class="hero">
  <div><p class="eyebrow">Рабочая панель адвоката в RP</p><h1>RPM Attorney<br>Assistant</h1>
  <p class="lead">Разбирайте обстоятельства дела, сверяйте редакции законов и ведите клиентов из одной рабочей панели.</p>
  <div class="actions"><a class="button" href="/app/">Открыть помощник</a>${discord}</div>
  <p><a href="#demo">Посмотреть интерфейс</a></p></div>
  <figure class="hero-shot"><img src="/help-images/analysis.png" fetchpriority="high" width="1036" height="971" alt="Поля формы анализа дела и выбор редакции правил"><figcaption>Форма анализа дела в рабочей панели</figcaption></figure>
</section>
<section id="tools"><h2>Инструменты рабочей панели</h2><div class="cards tools-list">
  ${tools.map(([name, text]) => `<article><h3>${name}</h3><p>${text}</p></article>`).join("")}
</div></section>
<section id="demo"><h2>Интерфейс RPM</h2><p>Скриншоты рабочего пространства с демонстрационными данными.</p><div class="demo">
  <figure><a href="/help-images/analysis.png"><img loading="lazy" src="/help-images/analysis.png" width="1036" height="971" alt="Форма структурированного анализа"></a><figcaption>Разбор дела и экспорт анализа</figcaption></figure>
  <div class="demo-stack">
  <figure><a href="/help-images/laws.png"><img loading="lazy" decoding="async" src="/help-images/laws.png" width="1036" height="360" alt="Нормативная база с выбором документа и поиском"></a><figcaption>Поиск в нормативной базе</figcaption></figure>
  <figure><a href="/help-images/clients.png"><img loading="lazy" decoding="async" src="/help-images/clients.png" width="1036" height="450" alt="Поиск и фильтрация клиентов в Legal CRM"></a><figcaption>Поиск и фильтры Legal CRM</figcaption></figure>
  <figure><a href="/help-images/reference.png"><img loading="lazy" src="/help-images/reference.png" width="1036" height="258" alt="Поле вопроса и поиск по справочным материалам"></a><figcaption>Запрос по справочным материалам</figcaption></figure>
  </div>
</div></section>
<section id="plans"><h2>Тарифы подписки</h2><p>Тарифы отличаются сроком доступа. Оплата игровой валютой RP подтверждается вручную.</p>
<div id="publicPlanCards" class="subscription-catalog" aria-live="polite">Загрузка тарифов…</div>
<noscript><p>Для просмотра актуального каталога включите JavaScript.</p></noscript><p><a href="/subscription">Как приобрести и продлить подписку</a></p></section>
<section id="faq"><h2>Частые вопросы</h2>
<details><summary>Что понадобится для регистрации?</summary><p>Одноразовый код, логин, RP-никнейм и пароль для аккаунта RPM.</p></details>
<details><summary>Подходит ли помощник для реальных юридических дел?</summary><p>Приложение создано для ролевой игры и работает с материалами RPM. Для ситуаций вне игры обращайтесь к квалифицированному специалисту.</p></details>
<details><summary>Где получить помощь?</summary><p>Ответы на вопросы о входе и работе с делами собраны в <a href="/help">центре помощи</a>. По подписке и аккаунту поможет <a href="/support">техническая поддержка</a>.</p></details>
</section>
<section><h2>Поддержка и развитие</h2><div class="cards">
  <article><h3><a href="/support">Техническая поддержка</a></h3><p>Создайте обращение в кабинете или воспользуйтесь гостевой формой.</p></article>
  <article><h3><a href="/status">Статус системы</a></h3><p>Проверьте доступность Gemini, нормативной базы и других сервисов.</p></article>
  <article><h3><a href="/updates">История обновлений</a></h3><p>Узнайте, что изменилось в приложении.</p></article>
  <article><h3><a href="/developer">Разработчик</a></h3><p>Проект QuantumMuse.</p></article>
</div></section>
${community}`;

function page(title, content, pathname) {
  const home = pathname === "/";
  const summary = home ? description : title + " · RPM Attorney Assistant";
  const links = Object.entries(pages).map(([url, [label]]) => `<a href="${url}">${label}</a>`).join("");
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${home ? "RPM Attorney Assistant — юридический помощник для RP" : summary}</title>
<meta name="description" content="${summary}"><meta name="theme-color" content="#110b1e">
<meta property="og:type" content="website"><meta property="og:site_name" content="RPM Attorney Assistant">
<meta property="og:title" content="${title}"><meta property="og:description" content="${summary}">
<meta property="og:url" content="${origin + pathname}"><meta property="og:image" content="${origin}/site/preview.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:locale" content="ru_RU"><meta property="og:image:alt" content="Логотип и название RPM Attorney Assistant">
<link rel="canonical" href="${origin + pathname}">
<link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/site/site.css">
<link rel="stylesheet" href="/site/community.css"><script type="module" src="/site/community.js"></script>
${pathname === "/status" ? '<script type="module" src="/site/status.js"></script>' : ""}
${home ? '<link rel="stylesheet" href="/subscription-plans.css"><script type="module" src="/site/catalog.js"></script>' : ""}
</head><body>
<header class="wrap top"><a class="brand" href="/"><img src="/site/logo.png" width="36" height="36" alt="">RPM Attorney Assistant</a>
<nav aria-label="Основная навигация"><a href="/#tools">Инструменты</a><a href="/#plans">Тарифы</a><a href="/help">Помощь</a>${discord}<a class="button compact" href="/app/">Войти</a></nav></header>
<main class="wrap ${home ? "" : "document"}">${home ? content : '<a href="/">← Главная</a><h1>' + title + "</h1>" + content}</main>
<footer class="wrap"><p>RPM Attorney Assistant · v${version}</p><p>${independence}</p><nav aria-label="Информация о сервисе">${links}${discord}</nav></footer>
</body></html>`;
}

export function sendSiteError(res, status) {
  const title = status === 404 ? "Страница не найдена" : "Не удалось открыть страницу";
  const message = status === 404 ? "Проверьте адрес или вернитесь на главную." :
    "Повторите попытку. Текущее состояние сервисов указано на странице статуса.";
  res.status(status).set("X-Robots-Tag", "noindex, nofollow").type("html").send(page(title,
    '<p>' + message + '</p><p><a href="/status">Статус системы</a></p>', "/error"));
}

export function registerPublicSite(app, root, pool) {
  const directory = path.join(root, "site");
  app.use(["/app", "/admin-login"], (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  for (const name of ["site.css", "catalog.js", "logo.png", "preview.png", "community.css", "community.js", "discord-icon.js", "status.js"]) {
    app.get("/site/" + name, (req, res) => res.sendFile(name, { root: directory }));
  }
  for (const name of ["analysis.png", "reference.png", "laws.png", "clients.png"]) {
    app.get("/help-images/" + name, (req, res) => res.sendFile(name, { root: path.join(root, "public", "help-images") }));
  }
  app.get("/favicon.ico", (req, res) => res.sendFile("favicon.ico", { root: directory }));
  app.get("/robots.txt", (_req, res) => res.type("text").send(
    "User-agent: *\nDisallow: /api/\nDisallow: /owner\nDisallow: /admin\nDisallow: /app/\nSitemap: " + origin + "/sitemap.xml\n"
  ));
  app.get("/sitemap.xml", (_req, res) => res.type("xml").send(
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    ["/", ...Object.keys(pages)].map(route => "<url><loc>" + origin + route + "</loc></url>").join("") + "</urlset>"
  ));
  app.get("/", (req, res, next) => {
    if (typeof req.query.tab === "string") return next("route");
    res.type("html").send(page("RPM Attorney Assistant", landing, "/"));
  });
  for (const [pathname, [title, body]] of Object.entries(pages)) {
    app.get(pathname, async (_req, res) => {
      let news = "";
      if (pathname === "/updates" && pool) {
        const { rows } = await pool.query(`SELECT id,title,body,category,version,images,published_at FROM rpm_news
          WHERE state='published' AND on_site ORDER BY published_at DESC,id DESC LIMIT 200`).catch(error => {
          if (error.code !== "42P01") throw error;
          return { rows: [] };
        });
        if (rows.length) {
          res.set("Content-Security-Policy",contentSecurityPolicy({ newsImages:true }));
          news = rows.map(renderNews).join("");
        }
      }
      res.type("html").send(page(title, news + body + (communityPages.has(pathname) ? community : ""), pathname));
    });
  }
}
