BEGIN;
ALTER TABLE rpm_news_discord_jobs ADD COLUMN IF NOT EXISTS edit_only boolean NOT NULL DEFAULT false;
ALTER TABLE rpm_news_discord_jobs ADD COLUMN IF NOT EXISTS embed_format smallint NOT NULL DEFAULT 0;
UPDATE rpm_news_discord_jobs j
SET status='pending', attempts=0, next_at=now(), error_code=NULL, edit_only=true, embed_format=1
FROM rpm_news n
WHERE n.id=j.news_id AND n.state='published' AND n.on_discord AND j.status='synced' AND j.embed_format=0
  AND (EXISTS (SELECT 1 FROM rpm_news_discord_parts p WHERE p.news_id=n.id)
       OR (n.origin='history' AND n.source_message_id IS NOT NULL));
ALTER TABLE rpm_news_discord_jobs ALTER COLUMN embed_format SET DEFAULT 1;
COMMIT;
