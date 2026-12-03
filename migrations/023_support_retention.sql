BEGIN;
ALTER TABLE IF EXISTS rpm_support_tickets ADD COLUMN IF NOT EXISTS customer_deleted_at timestamptz;
COMMIT;
