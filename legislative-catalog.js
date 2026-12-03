import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("./legislative-sources", import.meta.url));
export const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
const linesOf = text => text.split(/\r\n|\n|\r/u);
const normalized = text => text.toLowerCase().replaceAll("ё", "е");
const categories = {
  "project-general": "Основные правила", regions: "Регионы и бизнесы", crime: "Криминал",
  ghetto: "Гетто", farming: "Фермерство", "state-organizations": "Государственные организации"
};
const sourceNotes = {
  "project-general": [
    "Пункты 3.4 и 3.5 общих правил комендантского часа требуют уточнения совместимости предельного срока и продления.",
    "Применимость п. 5.6 игрового процесса к коммерческой модели внешнего помощника требует уточнения администрации RPM."
  ],
  regions: ["В основных правилах регионов повторены номера 16 и 19."],
  farming: ["Номер 13 повторён. Актуальность упомянутых старых правил требует подтверждения."],
  ghetto: ["В исходнике есть незаполненные разделы и вводные блоки разных дат."]
};

export async function readBundle() {
  const manifest = JSON.parse(await readFile(resolve(directory, "manifest.json"), "utf8"));
  return Promise.all(manifest.sources.map(async metadata => {
    const path = resolve(directory, metadata.path);
    if (!path.startsWith(directory + sep)) throw new Error("Invalid source path");
    const original = await readFile(path);
    const fullText = decodeOriginal(original);
    if (checksum(original) !== metadata.sha256 || original.length !== metadata.bytes ||
        linesOf(fullText).length - Number(/\n$/u.test(fullText)) !== metadata.lines) {
      throw new Error("Source verification failed: " + metadata.id);
    }
    const row = { source_id: metadata.id, sha256: metadata.sha256, kind: metadata.kind,
      metadata: { ...metadata, category: categories[metadata.id], notes: sourceNotes[metadata.id],
        ...(metadata.id === "state-organizations" ? { governor: "Лиам Уэйн", signature: "trpd" } : {}) },
      original, status: "received" };
    if (metadata.kind === "IC") {
      const chapters = indexSource(row).filter(entry => entry.chapter);
      for (const [heading, count] of Object.entries(metadata.chapter_article_counts)) {
        const chapter = heading.match(/^Глава ([IVXLCDM]+)/u)[1];
        const numbers = chapters.filter(entry => entry.chapter === chapter).map(entry => Number(entry.number));
        if (numbers.length !== count || numbers.some((number, index) => number !== index + 1)) {
          throw new Error("Unexpected article numbering in " + heading);
        }
      }
      if (chapters.length !== metadata.article_count) throw new Error("Unexpected article count");
    }
    return row;
  }));
}

export const decodeOriginal = bytes => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

export async function seedLegislativeCatalog(db, legacy = []) {
  const judicial = await readFile(resolve(directory,"pending/judicial-2026-12-03.txt"));
  const sha256 = "740b862a936626920f99e9dc118c9b20db4ce5c2b75d3d9323ec2e32475c7dad";
  if (checksum(judicial) !== sha256) throw new Error("Judicial source checksum mismatch");
  await db.query(`INSERT INTO rpm_legislative_sources(source_id,sha256,kind,metadata,original,status)
    VALUES ('judicial',$1,'IC',$2,$3,'pending') ON CONFLICT (sha256) DO NOTHING`,[sha256,{
    title:"Судебный кодекс",category:"Кодексы",server:"SOUTH",approved:"2026-12-03",effective:null,
    governor:"Torpeda | Лиам Уэйн",signature:"trpd",chapter_count:14,article_count:95
  },judicial]);
  for (const row of await readBundle()) {
    const prior = row.kind === "IC" && legacy.some(doc => doc.id === row.source_id ||
      normalized(doc.name || "").includes("о государственных организациях"));
    await db.query(`INSERT INTO rpm_legislative_sources(source_id,sha256,kind,metadata,original,status)
      VALUES ($1,$2,$3,$4,$5,CASE WHEN $6 OR EXISTS (
        SELECT 1 FROM rpm_legislative_sources WHERE source_id=$1) THEN 'pending' ELSE 'received' END)
      ON CONFLICT (sha256) DO NOTHING`,
    [row.source_id, row.sha256, row.kind, row.metadata, row.original, prior]);
  }
}

export function indexSource(row) {
  const lines = linesOf(decodeOriginal(row.original));
  const markers = [];
  let chapter = "", section = "";
  for (const [line, raw] of lines.entries()) {
    const value = raw.trim().replace(/^(?:>\s*|#{1,6}\s+|\*\*|\x60)+/u, "");
    if (row.kind === "IC") {
      const heading = value.match(/^Глава\s+([IVXLCDM]+)\./iu);
      if (heading) chapter = heading[1].toUpperCase();
      const number = value.match(/^Статья\s+(\d+)\./iu)?.[1];
      if (number) markers.push({ line, chapter, number, kind: "article" });
      continue;
    }
    const heading = /^(?:правила|основные правила|дополнение|общие правила)(?!\p{L})/iu.test(value) ||
      (row.kind === "OOC" && value.length < 105 && !/^[\d[>(]/u.test(value) &&
        (/[:.]$/u.test(value) || /^\s*>\s*\d/u.test(lines[line + 1] || "")));
    if (heading) section = value;
    const number = value.match(/^(\d+(?:\.\d+)*)(?:[.)](?=\s)|(?<=\d\.\d)(?=\s))/u)?.[1];
    if (number || heading || (value && (!line || !lines[line - 1].trim()))) markers.push({ line, section, number: number || "", kind: number ? "point" : "section" });
  }
  const duplicates = new Set();
  return markers.flatMap((entry, index) => {
    let end = markers[index + 1]?.line ?? lines.length;
    if (row.kind === "IC") {
      const boundary = lines.slice(entry.line + 1, end).findIndex(value => /^\s*(?:Глава\s+[IVXLCDM]+\.|Дата подписания:|Дата вступления)/iu.test(value));
      if (boundary >= 0) end = entry.line + 1 + boundary;
    }
    const body = lines.slice(entry.line, end).join("\n").trimEnd();
    if (row.source_id === "project-general" && entry.section === "Армия/Полиция:" && /^1\.[1-5]$/u.test(entry.number)) {
      const key = entry.number + ":" + body.trim();
      if (duplicates.has(key)) return [];
      duplicates.add(key);
    }
    const reference = [row.metadata.title, entry.chapter && `глава ${entry.chapter}`,
      entry.section, entry.number && `${entry.kind === "article" ? "статья" : "пункт"} ${entry.number}`,
      row.kind === "OOC" && `строка ${entry.line + 1}`].filter(Boolean).join(", ");
    return [{ ...entry, endLine: end, id: `line-${entry.line + 1}`, provisionId: `${row.sha256}:line-${entry.line + 1}`,
      text: body, title: lines[entry.line].trim(), reference }];
  });
}

export function describeSource(row) {
  const text = decodeOriginal(row.original);
  const { current_version_verified, ...metadata } = row.metadata;
  return { ...metadata, id: row.source_id, sha256: row.sha256, kind: row.kind, status: row.status,
    current_version_verified: row.status === "confirmed",
    publications: linesOf(text).flatMap((line, index) => /—\s*\d{2}\.\d{2}\.\d{4}\s+\d{1,2}:\d{2}/u.test(line) ? [{ line: index + 1, label: line.trim() }] : []),
    links: [...new Set(text.match(/https?:\/\/[^\s<>]+/gu) || [])] };
}

export async function currentCatalog(db) {
  const { rows } = await db.query("SELECT * FROM rpm_legislative_sources WHERE status IN ('received','confirmed') ORDER BY kind,source_id");
  return rows;
}

export function lawDocument(row) {
  const entries = indexSource(row);
  return { id: row.source_id, documentId: row.source_id, name: row.metadata.title, type: row.metadata.documentType || "law", kind: "IC",
    managedSource: true, source: row.metadata.url || row.metadata.path, revision: row.metadata.signed_date || row.sha256.slice(0, 12),
    sourceStatus: row.status, effectiveFrom: row.metadata.effective || null,
    fullText: decodeOriginal(row.original), structure: entries.map(entry => ({ ...entry, article: entry.number })),
    articles: entries.map(entry => ({ number: entry.number, chapter: `глава ${entry.chapter}`, title: entry.title, text: entry.text })) };
}

export function projectTrainingDocument(row) {
  const entries = indexSource(row);
  return { id: "ooc-" + row.sha256, name: "OOC · " + row.metadata.title, type: "project-rule",
    organization: row.metadata.category, source: row.metadata.url || row.metadata.path || row.metadata.title,
    revision: row.sha256.slice(0, 12), fullText: decodeOriginal(row.original),
    structure: entries.map(entry => ({ ...entry, point: entry.number, section: `${entry.section || "источник"}, строка ${entry.line + 1}` })) };
}

export function searchCatalog(rows, query, limit = 20) {
  const term = normalized(query.trim());
  if (term.length < 2) return [];
  const terms = term.match(/[\p{L}\p{N}]{3,}/gu) || [];
  return rows.flatMap(row => indexSource(row).flatMap(entry => {
    const haystack = normalized([entry.reference, row.metadata.category, entry.text].filter(Boolean).join(" "));
    const score = haystack.includes(term) ? 100 : terms.reduce((sum, token) => sum + Number(haystack.includes(token)), 0);
    const href = `/project-rules?revision=${row.sha256}#${entry.id}`;
    return score ? [{ ...entry, score, anchor: entry.id, documentId: row.source_id, document: row.metadata.title,
      sourceKind: row.kind, sourceStatus: row.status, revision: row.sha256, href }] : [];
  })).sort((a, b) => b.score - a.score).slice(0, limit);
}

export function compareSources(before, after, related = []) {
  const changes = [];
  const previous = indexSource(before);
  const next = indexSource(after);
  const identity = entry => [entry.chapter, entry.section, entry.number, entry.kind].join("|");
  const unmatched = [...next];
  const removed = previous.filter(entry => {
    const identical = unmatched.findIndex(candidate => identity(candidate) === identity(entry) && candidate.text === entry.text);
    if (identical < 0) return true;
    unmatched.splice(identical, 1);
    return false;
  });
  for (const entry of removed) {
    const index = unmatched.findIndex(candidate => identity(candidate) === identity(entry));
    changes.push({ type: index < 0 ? "removed" : "changed", before: entry, after: index < 0 ? null : unmatched.splice(index, 1)[0] });
  }
  changes.push(...unmatched.map(entry => ({ type: "added", before: null, after: entry })));
  for (const change of changes) {
    const oldLines = linesOf(change.before?.text || "");
    const newLines = linesOf(change.after?.text || "");
    const delta = [...oldLines.filter(line => !newLines.includes(line)), ...newLines.filter(line => !oldLines.includes(line))].join(" ");
    change.topics = Object.entries({ exceptions: /исключен|кроме|примечани/iu, powers: /полномочи|вправе|право|обязан|запрещ/iu,
      deadlines: /срок|минут|час|суток|дней|недел|месяц/iu }).filter(([, pattern]) => pattern.test(delta)).map(([key]) => key);
    change.related = related.filter(title => normalized(delta).includes(normalized(title)));
  }
  return changes;
}
