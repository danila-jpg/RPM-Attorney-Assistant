BEGIN;
CREATE TABLE IF NOT EXISTS rpm_legislative_sources (
  source_id text NOT NULL,
  sha256 text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('IC','OOC')),
  metadata jsonb NOT NULL,
  original bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('received','pending','confirmed','archived','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, sha256)
);
CREATE UNIQUE INDEX IF NOT EXISTS rpm_legislative_current ON rpm_legislative_sources (source_id)
  WHERE status IN ('received','confirmed');
CREATE TABLE IF NOT EXISTS rpm_legislative_favorites (
  user_id bigint NOT NULL REFERENCES rpm_users(id) ON DELETE CASCADE,
  sha256 text NOT NULL REFERENCES rpm_legislative_sources(sha256),
  anchor text NOT NULL,
  PRIMARY KEY (user_id, sha256, anchor)
);
CREATE TABLE IF NOT EXISTS rpm_legislative_history (
  id bigserial PRIMARY KEY,
  sha256 text NOT NULL REFERENCES rpm_legislative_sources(sha256),
  actor bigint NOT NULL,
  action text NOT NULL,
  metadata jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rpm_legislative_bills (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id) ON DELETE CASCADE,
  bill text NOT NULL,
  server text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('review','draft')),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rpm_legislative_bills_user ON rpm_legislative_bills(user_id,created_at DESC);
COMMIT;
