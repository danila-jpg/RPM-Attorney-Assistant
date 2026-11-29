BEGIN;

CREATE TABLE IF NOT EXISTS rpm_government_training_settings (
  role text PRIMARY KEY CHECK (role IN ('secretary','chair','lawyer','employee','manager')),
  passing_score integer NOT NULL CHECK (passing_score BETWEEN 0 AND 100)
);

INSERT INTO rpm_government_training_settings(role,passing_score)
VALUES ('secretary',70),('chair',70),('lawyer',70),('employee',70),('manager',70)
ON CONFLICT (role) DO NOTHING;

ALTER TABLE rpm_training_attempts
  ADD COLUMN IF NOT EXISTS government_role text REFERENCES rpm_government_training_settings(role),
  ADD COLUMN IF NOT EXISTS passing_score integer CHECK (passing_score BETWEEN 0 AND 100);

CREATE INDEX IF NOT EXISTS rpm_government_training_results_idx
  ON rpm_training_attempts(government_role,completed_at DESC) WHERE completed_at IS NOT NULL;

COMMIT;
