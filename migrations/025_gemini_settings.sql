BEGIN;

CREATE TABLE IF NOT EXISTS rpm_gemini_settings (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  primary_model TEXT,
  fallback_model TEXT,
  successes BIGINT NOT NULL DEFAULT 0,
  failures BIGINT NOT NULL DEFAULT 0,
  total_ms BIGINT NOT NULL DEFAULT 0,
  switches BIGINT NOT NULL DEFAULT 0,
  last_check JSONB
);

INSERT INTO rpm_gemini_settings (singleton) VALUES (TRUE)
ON CONFLICT DO NOTHING;

COMMIT;
