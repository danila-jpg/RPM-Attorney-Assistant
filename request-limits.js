import { createHmac } from "node:crypto";

const cleanupDue = new WeakMap();

function prune(pool) {
  const now = Date.now();
  if ((cleanupDue.get(pool) || 0) > now) return;
  cleanupDue.set(pool, now + 60_000);
  void pool.query("DELETE FROM rpm_request_limits WHERE expires_at <= statement_timestamp()")
    .catch(error => console.error("Rate limit cleanup:", error.code || error.name));
}

export function requestLimit(pool, bucket, limit, durationMs, {
  identify = req => req.userId ? "account:" + req.userId : "ip:" + req.ip,
  refundOnSuccess = false
} = {}) {
  return async (req, res, next) => {
    prune(pool);
    const principal = createHmac("sha256", process.env.SESSION_SECRET).update(String(identify(req))).digest("hex");
    let window;
    try {
      const { rows } = await pool.query(`
        INSERT INTO rpm_request_limits (bucket, principal, hits, expires_at)
        VALUES ($1, $2, 1, statement_timestamp() + $3::integer * interval '1 millisecond')
        ON CONFLICT (bucket, principal) DO UPDATE SET
          hits = CASE WHEN rpm_request_limits.expires_at <= statement_timestamp() THEN 1
            ELSE LEAST(rpm_request_limits.hits + 1, $4::integer + 1) END,
          expires_at = CASE WHEN rpm_request_limits.expires_at <= statement_timestamp()
            THEN excluded.expires_at ELSE rpm_request_limits.expires_at END
        RETURNING hits, expires_at::text AS generation,
          GREATEST(1, CEIL(EXTRACT(EPOCH FROM expires_at - statement_timestamp())))::integer AS retry_after
      `, [bucket, principal, durationMs, limit]);
      [window] = rows;
    } catch (error) {
      console.error("Rate limit storage:", error.code || error.name);
      return res.set("Retry-After", "5").status(503).json({ error: "Проверка лимита временно недоступна. Повторите позже." });
    }
    if (window.hits > limit) {
      return res.set("Retry-After", String(window.retry_after))
        .status(429).json({ error: "Слишком много запросов. Попробуйте позже." });
    }
    if (refundOnSuccess) res.once("finish", () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      void pool.query(`
        UPDATE rpm_request_limits SET hits = GREATEST(hits - 1, 0)
        WHERE bucket = $1 AND principal = $2 AND expires_at = $3::timestamptz
      `, [bucket, principal, window.generation])
        .catch(error => console.error("Rate limit refund:", error.code || error.name));
    });
    next();
  };
}
