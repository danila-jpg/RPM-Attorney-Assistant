import { setTimeout as delay } from "node:timers/promises";

export async function completeGemini(client, payload, options = {}) {
  const signal = options.signal ?? AbortSignal.timeout(35_000);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await client.chat.completions.create(payload, { ...options, signal, maxRetries: 0 });
    } catch (error) {
      if (attempt === 2 || signal.aborted || ![502, 503, 504].includes(error.status)) throw error;
      const backoff = Math.max(400 * 2 ** attempt, Number(error.headers?.get?.("retry-after")) * 1000 || 0);
      if (backoff > 4000) throw error;
      await delay(backoff, undefined, { signal });
    }
  }
}
