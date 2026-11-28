BEGIN;

ALTER TABLE rpm_crm_clients
  ADD COLUMN IF NOT EXISTS position text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rp_passport text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS first_contact_on date,
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'individual'
    CHECK (category IN ('individual','public_servant','business','organization','regular','other')),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new','active','waiting','completed')),
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX IF NOT EXISTS rpm_crm_clients_owner_id_idx ON rpm_crm_clients(user_id, id);

ALTER TABLE rpm_cases ADD COLUMN IF NOT EXISTS crm_client_id uuid;
ALTER TABLE rpm_cases ADD COLUMN IF NOT EXISTS crm_details jsonb NOT NULL DEFAULT '{}';
ALTER TABLE rpm_cases ADD COLUMN IF NOT EXISTS crm_opened_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'rpm_cases'::regclass AND conname = 'rpm_cases_crm_client_fk') THEN
    ALTER TABLE rpm_cases ADD CONSTRAINT rpm_cases_crm_client_fk
      FOREIGN KEY (user_id, crm_client_id) REFERENCES rpm_crm_clients(user_id, id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS rpm_cases_crm_client_idx
  ON rpm_cases(user_id, crm_client_id) WHERE crm_client_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rpm_crm_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  client_id uuid NOT NULL,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, client_id) REFERENCES rpm_crm_clients(user_id, id)
);

CREATE INDEX IF NOT EXISTS rpm_crm_activity_client_idx
  ON rpm_crm_activity(user_id, client_id, id DESC);
ALTER TABLE rpm_crm_activity ADD COLUMN IF NOT EXISTS detail text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS rpm_crm_services (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  client_id uuid NOT NULL,
  case_id text,
  kind text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  provided_on date NOT NULL,
  due_on date NOT NULL CHECK (due_on >= provided_on),
  cancelled_at timestamptz,
  UNIQUE (user_id,id),
  FOREIGN KEY (user_id,client_id) REFERENCES rpm_crm_clients(user_id,id)
);
CREATE INDEX IF NOT EXISTS rpm_crm_services_client_idx ON rpm_crm_services(user_id,client_id,provided_on DESC);

CREATE TABLE IF NOT EXISTS rpm_crm_payments (
  user_id bigint NOT NULL,
  service_id uuid NOT NULL,
  id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  paid_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,id),
  FOREIGN KEY (user_id,service_id) REFERENCES rpm_crm_services(user_id,id)
);
CREATE INDEX IF NOT EXISTS rpm_crm_payments_service_idx ON rpm_crm_payments(user_id,service_id,paid_at);

ALTER TABLE rpm_workspace_events
  ADD COLUMN IF NOT EXISTS crm_client_id uuid,
  ADD COLUMN IF NOT EXISTS crm_kind text,
  ADD COLUMN IF NOT EXISTS crm_description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS crm_priority text NOT NULL DEFAULT 'normal'
    CHECK (crm_priority IN ('low','normal','high','urgent')),
  ADD COLUMN IF NOT EXISTS crm_status text NOT NULL DEFAULT 'open'
    CHECK (crm_status IN ('open','doing','done','cancelled'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='rpm_workspace_events'::regclass
      AND conname='rpm_workspace_events_crm_client_fk') THEN
    ALTER TABLE rpm_workspace_events ADD CONSTRAINT rpm_workspace_events_crm_client_fk
      FOREIGN KEY (user_id,crm_client_id) REFERENCES rpm_crm_clients(user_id,id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS rpm_crm_tasks_idx ON rpm_workspace_events(user_id,starts_at)
  WHERE crm_kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS rpm_crm_documents (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  client_id uuid,
  case_id text,
  kind text NOT NULL CHECK (kind IN ('complaint','claim','agreement','petition','other')),
  title text NOT NULL,
  body text NOT NULL,
  discord_url text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,client_id) REFERENCES rpm_crm_clients(user_id,id)
);
CREATE INDEX IF NOT EXISTS rpm_crm_documents_owner_idx ON rpm_crm_documents(user_id,updated_at DESC);

COMMIT;
