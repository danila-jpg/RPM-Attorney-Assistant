import test from "node:test";
import assert from "node:assert/strict";
import { checksum, compareSources, indexSource, lawDocument, readBundle, searchCatalog } from "../legislative-catalog.js";
import { resolveNorm } from "../documents.js";
import { legislativeReview } from "../legislative-review.js";

const sources = await readBundle();
const find = id => sources.find(row => row.source_id === id);

test("six verified originals, chapter-scoped citations, duplicate numbers and duplicate block", () => {
  assert.deepEqual(sources.map(row => row.kind), ["OOC", "OOC", "OOC", "OOC", "OOC", "IC"]);
  for (const row of sources) assert.equal(checksum(row.original), row.sha256);
  const law = find("state-organizations");
  assert.equal(law.metadata.signed_date, "2026-11-30");
  assert.equal(law.metadata.governor, "Лиам Уэйн");
  assert.equal(law.metadata.signature, "trpd");
  const articles = indexSource(law);
  assert.equal(articles.length, 50);
  assert.deepEqual(Object.values(Object.groupBy(articles, item => item.chapter)).map(group => group.length), [5, 16, 9, 7, 6, 7]);
  for (const article of articles) {
    assert.match(article.reference, /Закон о государственных организациях, глава [IVX]+, статья \d+/u);
    assert.equal(resolveNorm([lawDocument(law)], article.reference).status, "confirmed");
  }
  assert.notEqual(resolveNorm([lawDocument(law)], "Закон о государственных организациях, статья 1").status, "confirmed");
  for (const [source, number] of [["regions", "16"], ["regions", "19"], ["farming", "13"]]) {
    const points = indexSource(find(source)).filter(item => item.number === number);
    assert.ok(points.length >= 2);
    assert.equal(new Set(points.map(item => item.provisionId)).size, points.length);
  }
  assert.equal(indexSource(find("project-general")).filter(entry => entry.number && entry.line >= 135 && entry.line <= 149).length, 5);
  assert.ok(searchCatalog(sources, "фермерство").some(item => item.sourceKind === "OOC"));
});

test("revision diffs preserve duplicate identities and classify the changed text", () => {
  const before = find("farming");
  const duplicate = indexSource(before).filter(entry => entry.number === "13").at(-1);
  const lines = before.original.toString().split(/\r?\n/u);
  lines[duplicate.line] += " Исключение действует 3 дня по решению губернатора, который вправе его отменить.";
  lines.push("", "> 45. Новое положение.");
  const original = Buffer.from(lines.join("\n"));
  const changes = compareSources(before, { ...before, original, sha256: checksum(original) });
  const change = changes.find(item => item.before?.line === duplicate.line);
  assert.equal(change.type, "changed");
  assert.deepEqual(change.topics, ["exceptions", "powers", "deadlines"]);
  assert.ok(changes.some(item => item.type === "added" && item.after.number === "45"));
});

test("review rejects invented citations, separates OOC conflicts and marks uncertainty", async () => {
  const text = "Статья 1. Объявить комендантский час на 12 часов.";
  const source = { kind: "OOC", check: "project", applicable: true, reference: "Правила RPM, пункт 3.4", text: "Срок не может превышать один час." };
  const finding = { check: "project", article: "Статья 1", billQuote: text, sourceId: "1", quote: source.text, relation: "conflict", confidence: "high" };
  const client = { chat: { completions: { async create() {
    return { choices: [{ message: { content: JSON.stringify({ findings: [finding, { ...finding, quote: "Выдуманная норма" }],
      proposals: [{ text, authorityId: "1", authorityQuote: source.text }] }) } }] };
  } } } };
  const result = await legislativeReview({ client, model: "fixture", mode: "draft", text, server: "SOUTH", candidates: [source] });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, "Конфликт с правилами проекта");
  assert.deepEqual(result.proposals, []);
  assert.equal(result.coverage.find(item => item.id === "mechanics").status, "Проверка не выполнена");
  const uncertain = await legislativeReview({ client, model: "fixture", mode: "review", text, server: "SOUTH", candidates: [{ ...source, applicable: false }] });
  assert.equal(uncertain.findings[0].relation, "uncertain");
  assert.equal(uncertain.findings[0].confidence, "low");
});
