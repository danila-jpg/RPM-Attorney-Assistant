BEGIN;

CREATE TABLE IF NOT EXISTS rpm_lectures (
  user_id bigint NOT NULL REFERENCES rpm_users(id),
  id uuid NOT NULL,
  title text NOT NULL,
  topic text NOT NULL,
  body text NOT NULL,
  ai_draft boolean NOT NULL DEFAULT false,
  favorite boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,id)
);

CREATE TABLE IF NOT EXISTS rpm_lecture_versions (
  user_id bigint NOT NULL,
  lecture_id uuid NOT NULL,
  revision integer NOT NULL,
  title text NOT NULL,
  topic text NOT NULL,
  body text NOT NULL,
  ai_draft boolean NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,lecture_id,revision),
  FOREIGN KEY (user_id,lecture_id) REFERENCES rpm_lectures(user_id,id)
);

COMMIT;
