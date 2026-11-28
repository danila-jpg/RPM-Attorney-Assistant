BEGIN;

INSERT INTO rpm_workspace_announcements (id, title)
VALUES ('7c14d063-15c7-458a-b81c-4a6b3a32b538', 'Обновление законодательства — АНК')
ON CONFLICT (id) DO NOTHING;

COMMIT;
