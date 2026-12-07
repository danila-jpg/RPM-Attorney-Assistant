import { canUseGeminiFallback, geminiFailure } from "./gemini-completion.js";

export async function probeGeminiModel(client, model) {
  const start = performance.now();
  const signal = AbortSignal.timeout(8_000);
  let status;
  try {
    const result = await client.chat.completions.create({
      model, max_tokens: 64, response_format: { type: "json_object" },
      messages: [{ role: "user", content: 'Reply with a JSON object {"ok":true}.' }]
    }, { signal, maxRetries: 0 });
    status = JSON.parse(result.choices?.[0]?.message?.content || "{}").ok === true ? 200 : 502;
  } catch (error) {
    status = signal.aborted ? 504 : error.status || (error instanceof SyntaxError ? 502 : geminiFailure(error).status);
  }
  return { model, status, elapsedMs: Math.round(performance.now() - start) };
}

export function createGeminiAvailability(client, readSettings) {
  let snapshot = { state: "unchecked", lastSuccessAt: null };
  let pending;
  let expires = 0;
  let generation = 0;
  let observed = 0;

  function update(state, confirmed = false) {
    observed++;
    snapshot = {
      state,
      lastSuccessAt: confirmed ? new Date().toISOString() : snapshot.lastSuccessAt
    };
    expires = Date.now() + (state === "ready" ? 300_000 : 60_000);
  }

  return {
    begin: () => generation,
    reset() {
      generation++;
      expires = 0;
      pending = null;
      snapshot = { ...snapshot, state: "unchecked" };
    },
    observe({ success, switched, status, observation }) {
      if (observation !== generation) return;
      if (success) {
        update(switched ? "fallback" : "ready", true);
      } else if (status) {
        update(status === 429 || (snapshot.lastSuccessAt && [502, 503, 504].includes(status))
          ? "unstable" : "offline");
      }
    },
    async check() {
      if (!client) return { ...snapshot, state: "offline" };
      if (Date.now() < expires) return snapshot;
      if (pending) return pending;
      const current = generation;
      const previous = observed;
      pending = (async () => {
        try {
          const { primary, fallback } = await readSettings();
          const [main, reserve] = await Promise.all([primary, fallback].filter(Boolean)
            .map(model => probeGeminiModel(client, model)));
          if (current === generation && previous === observed) {
            if (main.status === 200) update("ready", true);
            else if (canUseGeminiFallback(main.status) && reserve?.status === 200) update("fallback", true);
            else if (main.status === 429 || (canUseGeminiFallback(main.status) && reserve?.status === 429)) update("unstable");
            else update("offline");
          }
          return snapshot;
        } finally {
          if (current === generation) pending = null;
        }
      })();
      return pending;
    }
  };
}
