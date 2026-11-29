BEGIN;
CREATE TABLE IF NOT EXISTS rpm_roleplay_library (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  shared boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  data jsonb NOT NULL,
  history jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rpm_roleplay_library_user_idx ON rpm_roleplay_library(user_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS rpm_roleplay_preferences (
  user_id bigint PRIMARY KEY REFERENCES rpm_users(id),
  variant text NOT NULL CHECK (variant IN ('male','female'))
);
COMMIT;
