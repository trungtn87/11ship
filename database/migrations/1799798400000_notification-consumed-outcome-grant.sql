-- Up Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT UPDATE (outcome) ON app.notification_consumed_events TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    REVOKE UPDATE (outcome) ON app.notification_consumed_events FROM ship11_app;
  END IF;
END;
$$;
