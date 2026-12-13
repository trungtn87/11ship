DO $$ BEGIN
  IF current_database() !~ '^ship11_restore_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'REFUSED: % is not a restore rehearsal database', current_database();
  END IF;
END $$;
UPDATE app.ops_config SET discord_enabled = false, webhook_ciphertext = NULL, webhook_iv = NULL, webhook_tag = NULL, webhook_key_id = NULL, webhook_updated_at = NULL, version = version + 1;
SELECT 'discord_enabled|' || discord_enabled || ' webhook_present|' || (webhook_ciphertext IS NOT NULL) FROM app.ops_config;
