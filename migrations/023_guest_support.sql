BEGIN;
ALTER TABLE IF EXISTS rpm_support_tickets ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE IF EXISTS rpm_support_tickets
  ADD COLUMN IF NOT EXISTS guest_nickname text,
  ADD COLUMN IF NOT EXISTS guest_contact text,
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS guest_token_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS guest_attachment bytea,
  ADD COLUMN IF NOT EXISTS guest_attachment_type text;
COMMIT;
