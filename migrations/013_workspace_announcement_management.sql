BEGIN;

ALTER TABLE rpm_workspace_announcements
  ADD COLUMN IF NOT EXISTS body text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

COMMIT;
