-- Up Migration
-- Notification kinds are varchar. ANNOUNCEMENT uses the existing REMINDERS category and NONE target.
CREATE TABLE app.notification_broadcasts (
  broadcast_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL REFERENCES app.users (user_id),
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  audience text NOT NULL CHECK (audience IN ('ALL', 'SHIPPER', 'SHOP_OWNER', 'CUSTOMER')),
  title varchar(120) NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_user_id uuid,
  recipient_count integer NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  completed_at timestamptz,
  UNIQUE (actor_user_id, idempotency_key)
);

-- Down Migration
LOCK TABLE app.notification_broadcasts IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.notification_broadcasts) THEN
    RAISE EXCEPTION 'Down refused: broadcast history protects already sent notifications';
  END IF;
END $$;
DROP TABLE app.notification_broadcasts;
