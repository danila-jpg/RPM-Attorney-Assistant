import { element, request } from "./workspace-common.js";

const modes = {
  analyze: "Резюме и следующие действия", legal_grounds: "Правовые основания",
  contradictions: "Противоречия и пробелы", evidence: "Анализ доказательств",
  witness_questions: "Вопросы по обстоятельствам", defense: "Стратегия защиты",
  hearing: "Подготовка к заседанию", draft: "Черновик документа"
};
const sections = {
  establishedFacts: "Подтверждённые факты", participantClaims: "Утверждения участников", assumptions: "Предположения",
  missingEvidence: "Недостающие материалы", unresolvedCircumstances: "Неясные обстоятельства",
  possibleViolations: "Возможные нарушения", evidenceAnalysis: "Оценка материалов", defenseArguments: "Аргументы защиты",
  risks: "Риски", recommendations: "Дальнейшие действия"
};

export function renderPracticeAi(container, cases) {
  container.hidden = !cases.length;
  container.replaceChildren();
  if (!cases.length) return;
  const heading = element("h2", "Юридический ИИ");
  const form = element("form");
  const result = element("div", null, { "aria-live": "polite" });
  const selector = element("select");
  selector.append(...cases.map(item => element("option", item.title || "Без названия", { value: item.id })));
  const mode = element("select");
  mode.append(...Object.entries(modes).map(([value, title]) => element("option", title, { value })));
  const accept = element("input", null, { type: "checkbox", required: "" });
  for (const [label, input] of [["Дело для анализа", selector], ["Задача для ИИ", mode],
    ["Разрешаю обработать описание и доказательства выбранного дела. Проверьте, что в них только нужные игровые сведения.", accept]]) {
    const wrapper = element("label", label);
    wrapper.append(input);
    form.append(wrapper);
  }
  const submit = element("button", "Запустить анализ", { type: "submit", class: "secondary" });
  form.append(submit);
  container.append(heading, form, result);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    submit.disabled = true;
    result.textContent = "Выполняется анализ…";
    try {
      const selected = selector.value;
      const item = await request("/api/workspace/practice/cases/" + encodeURIComponent(selected));
      const response = await fetch("/api/attorney-assist", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(90000),
        body: JSON.stringify({ mode: mode.value, format: "structured", caseData: {
          description: item.details.description || "", evidence: item.details.evidence || ""
        } })
      });
      window.rpmRedirectExpiredSession?.(response);
      const analysis = await response.json();
      if (!response.ok) throw new Error(analysis.error || "Анализ не выполнен.");
      result.replaceChildren(element("p", analysis.summary));
      for (const [key, title] of Object.entries(sections)) {
        if (!Array.isArray(analysis[key]) || !analysis[key].length) continue;
        const list = element("ul");
        list.append(...analysis[key].map(value => element("li", value)));
        result.append(element("h3", title), list);
      }
      if (analysis.citations?.length) {
        const list = element("ul");
        list.append(...analysis.citations.map(item => element("li", `${item.reference} · ${item.status}`)));
        result.append(element("h3", "Проверка ссылок"), list);
      }
      const report = [analysis.summary, ...Object.entries(sections).flatMap(([key, title]) =>
        analysis[key]?.length ? [title, ...analysis[key].map(value => "• " + value)] : []),
      ...(analysis.citations || []).map(item => `${item.reference} · ${item.status}`)].join("\n\n");
      const draft = element("button", "Открыть как черновик документа", { type: "button", class: "secondary" });
      draft.addEventListener("click", () => document.dispatchEvent(new CustomEvent("rpm-practice-document-draft", { detail: {
        client_id: item.client_id, case_id: item.id, title: "Отчёт по делу · " + item.title, body: report.slice(0,24000)
      } })));
      result.append(draft);
    } catch (error) {
      result.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
}
