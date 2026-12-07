BEGIN;
ALTER TABLE rpm_release_events ADD COLUMN IF NOT EXISTS announcement_id uuid REFERENCES rpm_workspace_announcements(id);
UPDATE rpm_release_events e SET announcement_id=e.id
WHERE announcement_id IS NULL AND EXISTS (SELECT 1 FROM rpm_workspace_announcements a WHERE a.id=e.id);
COMMIT;
