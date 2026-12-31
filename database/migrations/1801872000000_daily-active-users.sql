-- Up Migration
CREATE TABLE app.daily_active_users (
  day date NOT NULL,
  user_id uuid NOT NULL,
  role varchar(32) NOT NULL CHECK (role ~ '^[A-Z0-9_]{1,32}$'),
  app varchar(32) NOT NULL CHECK (app ~ '^[A-Z0-9_]{1,32}$'),
  PRIMARY KEY (day, user_id, role, app)
);

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.daily_active_users) THEN
    RAISE EXCEPTION 'Cannot remove daily active users with recorded history';
  END IF;
END $$;
DROP TABLE app.daily_active_users;
