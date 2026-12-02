import { compareRevisions } from "./law-revisions.js";

export const documentLimit = 150_000;
export const legislativeRoles = ["governor", "deputy", "editor", "observer"];
export const legislativeStatuses = ["draft", "review", "changes", "ready", "approved", "published", "archived"];
const transitions = {
  draft: ["review", "archived"], review: ["changes", "ready", "archived"], changes: ["draft", "review", "archived"],
  ready: ["changes", "approved"], approved: ["changes", "published"], published: ["archived"], archived: ["draft"]
};
export const canEdit = role => ["owner", "governor", "deputy", "editor"].includes(role);
export const canTransition = (role, from, to) => canEdit(role) && transitions[from]?.includes(to) &&
  (!["approved", "published"].includes(to) || ["owner", "governor"].includes(role));

export function outline(text) {
  let offset = 0, chapter = "", article = "", point = "";
  const entries = [];
  for (const [line, raw] of text.split(/(?<=\n)/u).entries()) {
    const position = offset;
    offset += raw.length;
    const value = raw.trim();
    const heading = value.match(/^(Глава|Раздел|Статья)\s+([IVXLCDM]+|\d+(?:\.\d+)*)\b[\s.)—:–-]*/iu);
    const entry = value.match(/^(?:пункт\s+)?(\d+(?:\.\d+)*)(?:[.)](?=\s)|(?<=\d\.\d)(?=\s))/iu);
    const annotation = value.match(/^[\[(*\s]*(Примечани[ея]|Исключени[ея])(?:\s+(\d+))?[:.)\s]/iu);
    let kind, number;
    if (heading) {
      kind = { глава: "chapter", раздел: "section", статья: "article" }[heading[1].toLowerCase()];
      number = heading[2].toUpperCase();
      if (kind === "chapter") chapter = number;
      article = kind === "article" ? number : "";
      point = "";
    } else if (entry) {
      kind = "point";
      number = point = entry[1];
    } else if (annotation) {
      kind = /^и/iu.test(annotation[1]) ? "exception" : "note";
      number = annotation[2] || "";
    }
    if (kind) entries.push({ id: "line-" + (line + 1), kind, number, chapter, article, point,
      line, offset: position, title: value });
  }
  return entries;
}

function provisions(text) {
  const markers = outline(text).filter(entry => ["chapter", "section", "article"].includes(entry.kind));
  if (!markers.length && text) markers.push({ kind: "article", number: "", chapter: "", offset: 0, line: 0, title: "Текст документа" });
  if (markers[0]?.offset) markers.unshift({ kind: "article", number: "", chapter: "", offset: 0, line: 0, title: "Преамбула" });
  return markers.map((entry, index) => {
    const end = markers[index + 1]?.offset ?? text.length;
    const body = text.slice(entry.offset, end);
    return { ...entry, ref: [entry.chapter && "глава " + entry.chapter, entry.kind === "article" && entry.number && "статья " + entry.number].filter(Boolean).join(", "),
      text: body, end };
  });
}

function highlighted(before, after) {
  let start = 0, end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { prefix: before.slice(0, start), removed: before.slice(start, before.length - end),
    added: after.slice(start, after.length - end), suffix: end ? before.slice(-end) : "" };
}

function changedContext(text, prefix, length) {
  const start = text.lastIndexOf("\n", Math.max(0, prefix - 1));
  const end = text.indexOf("\n", prefix + length);
  return text.slice(start < 0 ? 0 : start + 1, end < 0 ? text.length : end);
}

function textSegments(delta) {
  const tokenize = text => text.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || [];
  const left = tokenize(delta.removed), right = tokenize(delta.added);
  const segments = [];
  const append = (type, text) => {
    if (!text) return;
    if (segments.at(-1)?.type === type) segments.at(-1).text += text;
    else segments.push({ type, text });
  };
  append("same", delta.prefix);
  if ((left.length + 1) * (right.length + 1) <= 400000) {
    const width = right.length + 1;
    const lengths = new Uint16Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        lengths[i * width + j] = left[i] === right[j] ? 1 + lengths[(i + 1) * width + j + 1] :
          Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) { append("same", left[i++]); j++; }
      else if (i < left.length && (j >= right.length || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) append("removed", left[i++]);
      else append("added", right[j++]);
    }
  } else {
    append("removed", delta.removed);
    append("added", delta.added);
  }
  append("same", delta.suffix);
  return segments;
}

export function compareBillText(before, after) {
  const old = provisions(before), next = provisions(after);
  const build = (entries, fullText) => entries.length ? { structure: entries, fullText } : {};
  const pairs = compareRevisions(build(old, before), build(next, after));
  const topics = { authority: /полномоч|компетенц/iu, rights: /вправе|прав[оа](?!\p{L})|разреш/iu, duties: /обязан|должен|запрещ/iu,
    penalty: /наказ|штраф|санкци|ответственност/iu, deadline: /срок|час|суток|дней|минут/iu, exception: /исключен|кроме|примечани/iu };
  return pairs.map(pair => {
    const left = old.find(entry => entry.line === pair.before?.line);
    const right = next.find(entry => entry.line === pair.after?.line);
    const delta = highlighted(left?.text || "", right?.text || "");
    const renumbered = Boolean(left && right && left.ref !== right.ref);
    const status = !left ? "added" : !right ? "removed" : left.text === right.text ? "unchanged" : "changed";
    const context = status === "unchanged" ? "" : [
      changedContext(left?.text || "", delta.prefix.length, delta.removed.length),
      changedContext(right?.text || "", delta.prefix.length, delta.added.length)
    ].join(" ");
    return { status, renumbered, before: left || null, after: right || null, highlight: delta,
      segments: textSegments(delta), topics: Object.entries(topics).filter(([, pattern]) => pattern.test(context)).map(([key]) => key) };
  });
}

export function applyBillChanges(text, patches) {
  if (!Array.isArray(patches) || !patches.length || patches.length > 100) return null;
  const sorted = [...patches].sort((a, b) => b.start - a.start);
  let boundary = text.length;
  let updated = text;
  for (const patch of sorted) {
    if (!Number.isSafeInteger(patch.start) || patch.start < 0 || typeof patch.original !== "string" || !patch.original ||
      typeof patch.replacement !== "string" || patch.start + patch.original.length > boundary ||
      text.slice(patch.start, patch.start + patch.original.length) !== patch.original) return null;
    boundary = patch.start;
    updated = updated.slice(0, patch.start) + patch.replacement + updated.slice(patch.start + patch.original.length);
  }
  return updated.length <= documentLimit ? updated : null;
}
