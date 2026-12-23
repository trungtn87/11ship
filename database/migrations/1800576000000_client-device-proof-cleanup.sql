-- Up Migration
CREATE FUNCTION app.purge_expired_client_device_proofs(batch integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  retention CONSTANT interval := interval '1 hour';
  cutoff timestamptz := statement_timestamp() - retention;
  removed_challenges integer;
  removed_nonces integer;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 5000 THEN
    RAISE EXCEPTION 'PURGE_BATCH_OUT_OF_RANGE';
  END IF;
  DELETE FROM app.client_device_challenges
   WHERE challenge_id IN (
     SELECT challenge_id FROM app.client_device_challenges
      WHERE expires_at < cutoff ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS removed_challenges = ROW_COUNT;
  DELETE FROM app.client_device_request_nonces
   WHERE (key_id, nonce_digest) IN (
     SELECT key_id, nonce_digest FROM app.client_device_request_nonces
      WHERE expires_at < cutoff ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS removed_nonces = ROW_COUNT;
  RETURN GREATEST(removed_challenges, removed_nonces);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.purge_expired_client_device_proofs(integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT EXECUTE ON FUNCTION app.purge_expired_client_device_proofs(integer) TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DROP FUNCTION app.purge_expired_client_device_proofs(integer);
