import { setTimeout as delay } from "node:timers/promises";
import { APIConnectionTimeoutError, APIError } from "openai";

const transientStatuses = [502, 503, 504];
const routing = new WeakMap();

export function canUseGeminiFallback(status) {
  return transientStatuses.includes(status) || [404, 429].includes(status);
}

export function configureGemini(client, configuration) {
  routing.set(client, { ...configuration, unavailableFallbacks: new Map() });
}

export function geminiFailure(error) {
  const providerStatus = error instanceof APIError ? error.status : undefined;
  const timeout = error instanceof APIConnectionTimeoutError || error.name === "TimeoutError";
  const status = timeout || providerStatus === 504 ? 504 :
    providerStatus === 429 ? 429 :
    providerStatus === 503 ? 503 :
    error instanceof APIError ? 502 : 500;
  const messages = {
    429: "Gemini достиг лимита запросов. Попробуйте позже.",
    502: "Не удалось получить ответ от Gemini.",
    503: "Gemini временно недоступен. Попробуйте позже.",
    504: "Время ожидания ответа Gemini истекло.",
    500: "Не удалось обработать запрос."
  };
  return { status, message: messages[status], diagnostic: {
    name: error.name, providerStatus, requestId: error instanceof APIError ? error.request_id : undefined
  } };
}

export async function completeGemini(client, payload, { retryConnection = false, ...options } = {}) {
  const signal = options.signal ?? AbortSignal.timeout(35_000);
  const config = routing.get(client);
  const observation = config?.begin?.();
  const { primary, fallback } = config ? await config.read() : { primary: payload.model };
  const started = performance.now();
  let model = primary;
  let switched = false;
  let primaryFailure;
  let success = false;
  let status;
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const result = await client.chat.completions.create(
          model === payload.model ? payload : { ...payload, model },
          { ...options, signal, maxRetries: 0 }
        );
        success = Boolean(result.choices?.[0]?.message?.content?.trim());
        if (!success) status = 502;
        return result;
      } catch (error) {
        if (signal.aborted) signal.throwIfAborted();
        const connectionFailed = retryConnection && ["APIConnectionError", "APIConnectionTimeoutError"]
          .includes(error.constructor?.name);
        if (switched && error.status === 404) {
          config.unavailableFallbacks.set(model, Date.now() + 300_000);
          throw primaryFailure;
        }
        if (fallback && !switched && fallback !== primary &&
            Date.now() >= (config.unavailableFallbacks.get(fallback) || 0) &&
            (canUseGeminiFallback(error.status) || connectionFailed)) {
          primaryFailure = error;
          model = fallback;
          switched = true;
          continue;
        }
        if (attempt === 2 || (!transientStatuses.includes(error.status) && !connectionFailed)) throw error;
        const retryAfter = Number(error.headers?.get?.("retry-after")) * 1000 || 0;
        const backoff = Math.max(400 * 2 ** attempt, retryAfter);
        if (backoff > 4000) throw error;
        await delay(backoff, undefined, { signal });
      }
    }
  } catch (error) {
    if (error.name !== "AbortError") {
      status = error.status || (error.name === "APIConnectionError" ? 502 : geminiFailure(error).status);
    }
    throw error;
  } finally {
    config?.record({ success, switched, status, observation, elapsed: Math.round(performance.now() - started) });
  }
}
