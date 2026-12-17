-- Up Migration
CREATE TABLE app.company_profile_history (
  version integer PRIMARY KEY CHECK (version > 0),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL REFERENCES app.users (user_id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('PLANNED','REGISTRATION_SUBMITTED','REGISTERED','ACTIVE','SUSPENDED','DISSOLVED')),
  profile jsonb NOT NULL CHECK (jsonb_typeof(profile) = 'object'),
  completed text[] NOT NULL,
  CHECK ((status IN ('PLANNED','REGISTRATION_SUBMITTED')) = (NOT (profile ? 'registered_on'))),
  CHECK (NOT (profile ? 'registered_on') OR (profile->>'registered_on')::date <= (effective_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
);
CREATE INDEX company_profile_actor_idx ON app.company_profile_history (changed_by, version DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT SELECT, INSERT ON app.company_profile_history TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.company_profile_history) THEN
    RAISE EXCEPTION 'Company history must be preserved';
  END IF;
END;
$$;
DROP TABLE app.company_profile_history;
