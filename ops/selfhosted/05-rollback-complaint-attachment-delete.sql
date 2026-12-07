\set ON_ERROR_STOP on
DO $$
BEGIN
  IF current_database() <> 'ship11_staging' THEN
    RAISE EXCEPTION 'rollback refused: connected to %, expected ship11_staging', current_database();
  END IF;
END
$$;
BEGIN;
REVOKE DELETE ON app.complaint_attachments FROM ship11_app;
COMMIT;
