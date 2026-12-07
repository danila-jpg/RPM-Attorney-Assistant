BEGIN;

CREATE TABLE IF NOT EXISTS rpm_public_release_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  discord_url text NOT NULL,
  maintenance_service text NOT NULL DEFAULT '',
  maintenance_until timestamptz,
  CHECK (maintenance_service IN ('', 'all', 'web', 'database', 'gemini', 'laws', 'auth', 'support'))
);

COMMIT;
