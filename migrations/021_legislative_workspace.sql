BEGIN;
CREATE TABLE IF NOT EXISTS rpm_legislative_access (
  user_id bigint PRIMARY KEY REFERENCES rpm_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('governor','deputy','editor','observer')),
  granted_by bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rpm_legislative_drafts (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  baseline text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','changes','ready','approved','published','archived')),
  shared boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  explanation text NOT NULL DEFAULT '',
  effective date,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rpm_legislative_draft_history (
  draft_id uuid NOT NULL REFERENCES rpm_legislative_drafts(id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor bigint NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id,version)
);
CREATE TABLE IF NOT EXISTS rpm_legislative_comments (
  id uuid PRIMARY KEY,
  draft_id uuid NOT NULL REFERENCES rpm_legislative_drafts(id) ON DELETE CASCADE,
  author bigint NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rpm_legislative_drafts ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE rpm_legislative_draft_history ADD COLUMN IF NOT EXISTS analysis jsonb;
ALTER TABLE rpm_legislative_draft_history ADD COLUMN IF NOT EXISTS analyzed_at timestamptz;
CREATE TABLE IF NOT EXISTS rpm_legislative_saved_initiatives (
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  id text NOT NULL,
  proposal jsonb NOT NULL,
  PRIMARY KEY (user_id,id)
);
COMMIT;
