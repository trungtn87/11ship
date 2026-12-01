-- Up Migration
-- Runtime may request a bounded purge, but cannot choose the cutoff or delete a row directly.
CREATE FUNCTION app.purge_stale_shipper_locations() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  retention CONSTANT interval := interval '7 days';
  cutoff timestamptz := statement_timestamp() - retention;
  victims uuid[];
  removed integer;
BEGIN
  -- Lock the driver rows before rechecking assignments. Creating an assignment
  -- needs a key-share lock on its driver through the foreign key.
  SELECT ARRAY(
    SELECT d.driver_id
      FROM app.shipper_latest_locations l
      JOIN app.drivers d ON d.driver_id = l.driver_id
     WHERE l.recorded_at < cutoff
       AND NOT EXISTS (
         SELECT 1 FROM app.delivery_assignments a WHERE a.driver_id = l.driver_id AND a.status = 'ACTIVE'
       )
     ORDER BY l.recorded_at, l.driver_id
     LIMIT 200
     FOR UPDATE OF d SKIP LOCKED
  ) INTO victims;

  -- A new READ COMMITTED snapshot sees assignments committed before the locks.
  -- Recheck the timestamp too, since an existing position can be refreshed.
  WITH removable AS (
    SELECT l.driver_id FROM app.shipper_latest_locations l
     WHERE l.driver_id = ANY(victims)
       AND l.recorded_at < cutoff
       AND NOT EXISTS (
         SELECT 1 FROM app.delivery_assignments a WHERE a.driver_id = l.driver_id AND a.status = 'ACTIVE'
       )
     FOR UPDATE OF l SKIP LOCKED
  )
  DELETE FROM app.shipper_latest_locations l USING removable r WHERE l.driver_id = r.driver_id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.purge_stale_shipper_locations() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT EXECUTE ON FUNCTION app.purge_stale_shipper_locations() TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DROP FUNCTION app.purge_stale_shipper_locations();
