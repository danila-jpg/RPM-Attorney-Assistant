import { setTimeout as delay } from "node:timers/promises";
import { APIConnectionTimeoutError, APIError } from "openai";

const transientStatuses = [502, 503, 504];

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

export async function completeGemini(client, payload, options = {}) {
  const signal = options.signal ?? AbortSignal.timeout(35_000);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await client.chat.completions.create(payload, { ...options, signal, maxRetries: 0 });
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      if (attempt === 2 || !transientStatuses.includes(error.status)) throw error;
      const backoff = Math.max(400 * 2 ** attempt, Number(error.headers?.get?.("retry-after")) * 1000 || 0);
      if (backoff > 4000) throw error;
      await delay(backoff, undefined, { signal });
    }
  }
}
