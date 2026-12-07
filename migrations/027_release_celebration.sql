BEGIN;
CREATE TABLE IF NOT EXISTS rpm_release_events (
  id uuid PRIMARY KEY,
  version text NOT NULL,
  release_at timestamptz NOT NULL,
  greeting text NOT NULL,
  animation_seconds smallint NOT NULL CHECK (animation_seconds IN (0, 4, 5, 6)),
  enabled boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  recipient_count integer
);
CREATE TABLE IF NOT EXISTS rpm_release_views (
  event_id uuid REFERENCES rpm_release_events(id),
  user_id bigint REFERENCES rpm_users(id) ON DELETE CASCADE,
  shown_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);
CREATE TABLE IF NOT EXISTS rpm_release_rewards (
  event_id uuid REFERENCES rpm_release_events(id),
  user_id bigint REFERENCES rpm_users(id) ON DELETE CASCADE,
  reward_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  eligible_since timestamptz NOT NULL,
  PRIMARY KEY (event_id, user_id)
);
COMMIT;
