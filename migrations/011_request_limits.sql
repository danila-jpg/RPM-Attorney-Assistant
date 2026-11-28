BEGIN;

CREATE TABLE IF NOT EXISTS rpm_request_limits (
  bucket TEXT NOT NULL,
  principal TEXT NOT NULL,
  hits INTEGER NOT NULL CHECK (hits >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (bucket, principal)
);

CREATE INDEX IF NOT EXISTS rpm_request_limits_expiry_idx ON rpm_request_limits(expires_at);

COMMIT;
