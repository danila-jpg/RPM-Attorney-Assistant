import { configureGemini, geminiFailure } from "./gemini-completion.js";
import { requestLimit } from "./request-limits.js";

const standard = "gemini-3.1-flash-lite";
const affordable = ["gemini-2.5-flash-lite", standard];

export function registerGeminiSettings(app, { pool, client, model, requireOwner }) {
  const allowed = [...new Set([model, ...affordable])];
  const endpoint = "/api/owner/ai-settings";
  const defaults = { primary: model, fallback: "" };
  const settings = row => ({
    primary: row?.primary_model ?? defaults.primary,
    fallback: row?.fallback_model ?? defaults.fallback
  });
  async function load() {
    return (await pool.query("SELECT * FROM rpm_gemini_settings WHERE singleton")).rows[0];
  }
  if (client) configureGemini(client, {
    async read() {
      try {
        return settings(await load());
      } catch (error) {
        console.error("Gemini settings read failed", error.code || error.name);
        return defaults;
      }
    },
    record({ success, switched, elapsed }) {
      void pool.query(`UPDATE rpm_gemini_settings SET successes=successes+$1, failures=failures+$2,
        switches=switches+$3, total_ms=total_ms+$4 WHERE singleton`,
        [Number(success), Number(!success), Number(switched), elapsed])
        .catch(error => console.error("Gemini metrics write failed", error.code || error.name));
    }
  });

  function jsonRequest(req, res, next) {
    if (!req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      return res.status(403).json({ error: "Недопустимый запрос." });
    }
    next();
  }
  function route(handler) {
    return async (req, res) => {
      res.set("Cache-Control", "no-store");
      try {
        await handler(req, res);
      } catch (error) {
        console.error("Owner Gemini settings failed", error.code || error.name);
        res.status(500).json({ error: "Не удалось обработать настройки ИИ." });
      }
    };
  }
  app.get(endpoint, requireOwner, route(async (_req, res) => {
    const row = await load();
    const successes = Number(row?.successes || 0);
    const failures = Number(row?.failures || 0);
    res.json({
      ...settings(row), allowed, configured: Boolean(client), lastCheck: row?.last_check ?? null,
      successes, failures, switches: Number(row?.switches || 0),
      averageMs: successes + failures ? Math.round(Number(row.total_ms) / (successes + failures)) : null
    });
  }));
  app.put(endpoint, requireOwner, jsonRequest, route(async (req, res) => {
    const { primary, fallback } = req.body ?? {};
    if (!allowed.includes(primary) || (fallback !== "" &&
        (!allowed.includes(fallback) || fallback === primary ||
          (primary === "gemini-2.5-flash-lite" && fallback === standard) ||
          (!affordable.includes(fallback))))) {
      return res.status(400).json({ error: "Выберите разные модели. Цена резервной модели должна быть подтверждена." });
    }
    await pool.query(`UPDATE rpm_gemini_settings SET primary_model=$1, fallback_model=$2, last_check=NULL
      WHERE singleton`, [primary, fallback]);
    res.json({ primary, fallback });
  }));
  app.post(endpoint + "/check", requireOwner, jsonRequest,
    requestLimit(pool, "owner:gemini-check", 4, 60_000), route(async (_req, res) => {
      if (!client) return res.status(503).json({ error: "Gemini не настроен на сервере." });
      const { primary, fallback } = settings(await load());
      const signal = AbortSignal.timeout(12_000);
      const models = await Promise.all([primary, fallback].filter(Boolean).map(async model => {
        const start = performance.now();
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
      }));
      const lastCheck = { at: new Date().toISOString(), models };
      await pool.query(`UPDATE rpm_gemini_settings SET last_check=$1 WHERE singleton
        AND COALESCE(primary_model,$4)=$2 AND COALESCE(fallback_model,'')=$3`,
        [JSON.stringify(lastCheck), primary, fallback, model]);
      res.json({ lastCheck });
    }));
}
