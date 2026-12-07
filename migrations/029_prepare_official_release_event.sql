BEGIN;
INSERT INTO rpm_release_events(id,version,release_at,greeting,animation_seconds,announcement_id,recipient_count)
SELECT 'e8f801f3-6eb5-483c-a71b-e11230dbc3e0','0.12.0',a.published_at,
  'Сегодня начинается новая глава истории нашего проекта.',5,a.id,
  (SELECT count(*)::int FROM rpm_workspace_announcement_recipients r WHERE r.announcement_id=a.id)
FROM rpm_workspace_announcements a
WHERE a.id='f79251f9-16ac-468e-a398-6aaa6c760d0a' AND NOT a.draft AND a.published_at<=now()
ON CONFLICT (id) DO NOTHING;
COMMIT;
