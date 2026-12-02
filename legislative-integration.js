import { fileURLToPath } from "node:url";
import { currentCatalog, searchCatalog } from "./legislative-catalog.js";
import { legislativeModelAction, judicialCrossReference } from "./legislative-assistant.js";
import { registerLegislativeWorkspace } from "./legislative-workspace.js";
import { documentDisplayText, resolveNorm } from "./documents.js";

export function integrateLegislativeWorkspace(app, { pool, client, model, requireOwner, loadLaws, getDocuments, getSearchCorpus, rank, sendEditor, limiter }) {
  const normalize = value => String(value || "").trim().toLowerCase().replace(/^rpm\s+/u, "");
  const active = row => row.status === "confirmed" && normalize(row.metadata.server) === "south" &&
    Boolean(row.metadata.effective && row.metadata.effective <= new Date().toISOString().slice(0, 10));
  const access = registerLegislativeWorkspace(app, { pool, requireOwner, limiter, async modelAction(input) {
    const [catalog, laws] = await Promise.all([currentCatalog(pool), loadLaws()]);
    const documents = getDocuments(laws).filter(doc => ["law", "charter", "policy"].includes(doc.type));
    const getSources = fragment => {
      const selected = documents;
      const ooc = catalog.filter(row => row.kind === "OOC");
      const query = fragment.replace(/^[ \t]*(?:Статья|Глава|Раздел)\s+(?:\d+(?:\.\d+)*|[IVXLCDM]+)\s*[.:-]?\s*/gimu, "");
      const corpus = getSearchCorpus(selected);
      const records = query.trim() ? rank(corpus, query, { limit: 16, matchNumbers: false }) : corpus.slice(0, 16);
      const rules = searchCatalog(ooc, query.trim() || ooc.map(row => row.metadata.title).join(" "), 8)
        .map(row => {
          const source = ooc.find(item => item.sha256 === row.revision);
          return { ...row, kind: "OOC", check: normalize(source.metadata.category) === "игровые механики" ? "mechanics" : "project",
            applicable: active(source) };
        });
      return [...records.map(record => {
        const row = catalog.find(item => item.source_id === record.documentId);
        const href = row ? `/project-rules?revision=${row.sha256}#${record.anchor || ""}` :
          `/charters?doc=${encodeURIComponent(record.documentId)}${record.anchor ? "#" + encodeURIComponent(record.anchor) : ""}`;
        const check = record.documentId === "constitution" ? "constitution" : record.documentId === "state-organizations" ? "organizations" :
          record.type === "charter" ? "charters" : /кодекс/iu.test(record.document) ? "codes" : "laws";
        return { ...record, kind: "IC", check, href, applicable: row ? active(row) : false };
      }), ...rules];
    };
    const run = options => legislativeModelAction({ client, model, ...input, ...options, getSources });
    let result;
    if (input.mode === "legislative_initiatives" && input.ids.length) {
      result = { findings: [], initiatives: [], impacts: [], sources: [], limits: [], changes: [], documents: [] };
      for (const id of [...new Set(input.ids)]) {
        const doc = documents.find(item => item.id === id);
        const row = catalog.find(item => item.source_id === id);
        const text = doc ? documentDisplayText(doc) : row?.kind === "OOC" ? row.original.toString("utf8") : "";
        if (!text.trim()) { result.limits.push("Исходный текст выбранного источника недоступен."); continue; }
        const subject = { title: doc?.name || row.metadata.title, kind: row?.kind || "IC", revision: row?.metadata.effective || row?.metadata.approved || doc?.revision || null,
          status: row ? row.status : "library", applicable: row ? active(row) : false,
          href: row?.kind === "OOC" ? `/project-rules?revision=${row.sha256}` : `/charters?doc=${encodeURIComponent(id)}` };
        const partial = await run({ text, ids: [], subject,
          onProgress: progress => input.onProgress?.({ ...subject, ...progress }) });
        for (const field of ["initiatives", "sources", "limits"]) result[field].push(...partial[field]);
        result.documents.push({ ...subject, ...partial.progress });
      }
      result.sources = [...new Map(result.sources.map(source => [source.reference,source])).values()];
      result.initiatives = [...new Map(result.initiatives.map(item =>
        [JSON.stringify([item.article,item.original,item.solution]),item])).values()];
    } else result = await run({});
    if (input.mode === "legislative_analysis") {
      const local = judicialCrossReference(input.text);
      if (local && !result.findings.some(item => item.start === local.start && item.replacement === local.replacement)) result.findings.unshift(local);
      for (const match of input.text.matchAll(/(?:^|\n)(?:Ссылка\s*[:—-]\s*)?([^\n,]{3,100},\s*глава\s+[IVXLCDM\d]+,\s*статья\s+\d+(?:\.\d+)*)/gimu)) {
        const original = match[1].trim();
        const knownLaw = documents.some(doc => original.toLowerCase().startsWith(doc.name.toLowerCase() + ","));
        if (knownLaw && resolveNorm(documents, original).status === "confirmed") continue;
        result.findings.push({ original, start: match.index + match[0].indexOf(original), article: "", severity: "high",
          category: "Некорректная ссылка", confidence: "high", explanation: "Ссылка не разрешается однозначно в действующем каталоге.",
          replacement: null, technical: false, citations: [] });
      }
    }
    return result;
  } });
  app.get("/legislative-studio", access, sendEditor);
  app.get("/api/legislative-workspace/judicial-review", async (_req,res) => {
    res.set("Cache-Control","no-store").sendFile(fileURLToPath(new URL("./legislative-sources/pending/judicial-diff.json", import.meta.url)));
  });
  return access;
}
