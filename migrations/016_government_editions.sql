BEGIN;

CREATE TABLE IF NOT EXISTS rpm_government_editions (
  id uuid PRIMARY KEY,
  document_id text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  source text NOT NULL,
  revision_date date NOT NULL,
  body text NOT NULL,
  digest text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','archived')),
  is_current boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS rpm_government_current_edition
  ON rpm_government_editions(document_id) WHERE is_current;

COMMIT;
