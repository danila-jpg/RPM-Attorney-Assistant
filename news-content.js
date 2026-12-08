import MarkdownIt from "markdown-it";

export const categories = {
  update: ["Обновление", 0x8954db],
  release: ["Официальный релиз", 0x71368a],
  fix: ["Исправление ошибок", 0xa657da],
  maintenance: ["Технические работы", 0xce8a45],
  important: ["Важное объявление", 0xd25279],
  feature: ["Новые возможности", 0x527ae0],
  roadmap: ["Планы развития", 0x5987a8],
  community: ["Сообщество", 0x49a691]
};
export const siteUpdates = "https://rpm-attorney-assistant.onrender.com/updates";
export const noMentions = { parse: [], repliedUser: false };
export const snowflake = value => typeof value === "string" && /^\d{17,20}$/u.test(value);
export const uuid = value => typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(value);
export const escapeHtml = value => String(value).replace(/[&<>"']/gu, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
markdown.disable("image");

export function publicImage(value) {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validateNews(input, { draft = false } = {}) {
  const { title, body, version = "", category, images = [] } = input || {};
  if (typeof title !== "string" || !title.trim() || title.length > 240 ||
      typeof body !== "string" || (!draft && !body.trim()) || body.length > 24000 ||
      typeof version !== "string" || !/^[\w.\-+]{0,40}$/u.test(version) ||
      typeof category !== "string" || !Object.hasOwn(categories, category) ||
      !Array.isArray(images) || images.length > 10 || !images.every(publicImage)) return null;
  return { title: title.trim(), body, version, category, images: [...new Set(images)] };
}

export function renderNews(news) {
  const date = news.published_at ? new Date(news.published_at).toISOString() : "";
  const label = [categories[news.category][0], news.version, date.slice(0, 10)].filter(Boolean).join(" · ");
  const images = news.images.map(url => '<a href="' + escapeHtml(url) +
    '" rel="noopener noreferrer"><img loading="lazy" referrerpolicy="no-referrer" alt="Изображение новости" src="' +
    escapeHtml(url) + '"></a>').join("");
  return '<article id="news-' + escapeHtml(news.id) + '"><h2>' + escapeHtml(news.title) +
    '</h2><p>' + escapeHtml(label) + '</p>' + markdown.render(news.body) + images + '</article>';
}

export function splitNews(body) {
  const parts = [];
  let remaining = body;
  while (remaining.length > 3800) {
    const newline = remaining.lastIndexOf("\n", 3799);
    const space = remaining.lastIndexOf(" ", 3799);
    let cutoff = newline >= 2400 ? newline + 1 : space >= 2400 ? space + 1 : 3800;
    if (/[\uD800-\uDBFF]/u.test(remaining[cutoff - 1])) cutoff--;
    parts.push(remaining.slice(0, cutoff));
    remaining = remaining.slice(cutoff);
  }
  if (remaining.length) parts.push(remaining);
  return parts;
}

function discordTextParts(body) {
  const pieces = splitNews(body);
  let fence = "";
  return pieces.map((piece,index) => {
    const opener = fence ? fence + "\n" : "";
    for (const match of piece.matchAll(/^(\s{0,3})(```)([^\s`]{0,40})[ \t]*$/gmu)) {
      if (!fence) fence = match[2] + match[3];
      else if (!match[3]) fence = "";
    }
    const closer = fence && index < pieces.length - 1 ? "\n```" : "";
    return opener + piece + closer;
  });
}

export function newsEmbeds(news) {
  const [category, color] = categories[news.category];
  const text = discordTextParts(news.body);
  const total = Math.max(text.length, news.images.length);
  return Array.from({ length: total }, (_, index) => {
    const label = [category, news.version, total > 1 ? (index + 1) + "/" + total : ""].filter(Boolean).join(" · ");
    return {
      title: news.title,
      url: siteUpdates + (news.on_site ? "#news-" + news.id : ""),
      ...(text[index]?.trim() ? { description: text[index] } : {}),
      ...(news.images[index] ? { image: { url: news.images[index] } } : {}),
      color, timestamp: new Date(news.published_at).toISOString(),
      footer: { text: label + " · RPM:" + news.id + ":" + index }
    };
  });
}
