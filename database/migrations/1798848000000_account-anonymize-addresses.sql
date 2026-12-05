-- Up Migration
-- Account deletion (Apple 5.1.1(v)): the delivery address book of the erased account is anonymized too. The previous function
-- (1798243200000_account-anonymize.sql) did not touch app.customer_addresses, so the recipient name, the contact phone, the
-- description, the coordinates, the note and the display name of the account's addresses stayed in the database.
-- This migration only REPLACES the function: the logic of the previous version is kept line by line, and one block is added
-- after the customer profile removal. app.customer_addresses has no trigger or append-only guard, and the runtime role needs no
-- new grant: the function runs as its owner (the migration role). No role, secret or timer is added. Applied migrations are never
-- edited; this is a new file.

CREATE OR REPLACE FUNCTION app.anonymize_app_user(p_user_id uuid, p_password_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_phone text;
  v_old_phone text;
  v_phones text[];
  v_keys uuid[];
  v_driver_id uuid;
  v_request_id uuid;
  v_expires_at timestamptz;
BEGIN
  PERFORM 1 FROM app.users WHERE user_id = p_user_id AND account_scope = 'APP_USER' AND anonymized_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- The gate: only an account with a valid, unused, unexpired erasure request may be anonymized, whoever calls (the request is consumed below).
  SELECT request_id, expires_at INTO v_request_id, v_expires_at
    FROM app.account_deletion_requests
   WHERE user_id = p_user_id AND consumed_at IS NULL AND expires_at > clock_timestamp()
   ORDER BY created_at DESC, request_id
   LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'ACCOUNT_ERASURE_NOT_REQUESTED: no valid, unused erasure request for this account' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM set_config('app.account_anonymize', 'on', true);
  -- Read by the complaint-picture delete guard: only the pictures this account uploaded may go, in this transaction.
  PERFORM set_config('app.account_anonymize_user', p_user_id::text, true);
  SELECT phone_normalized INTO v_old_phone FROM app.users WHERE user_id = p_user_id;
  -- The phone in both forms (+84… and 0…) for the text and JSON scrubs below.
  v_phones := ARRAY[v_old_phone, '0' || substring(v_old_phone FROM 4)];
  v_phone := app.anonymized_phone_number();


  -- Remove authentication and push tokens; detach their delivery history first.
  UPDATE app.notification_pushes SET token_id = NULL WHERE recipient_user_id = p_user_id AND token_id IS NOT NULL;
  DELETE FROM app.notification_push_tokens WHERE user_id = p_user_id;
  DELETE FROM app.customer_profiles WHERE user_id = p_user_id;

  -- The delivery address book of the account (M05 / shared address book). The personal fields are replaced,
  -- the coordinates and the notes are removed, and every address becomes an inactive, non-default row. The rows and their ids stay,
  -- so the order and delivery snapshots that kept an address keep their own copy. A customer row holds only user_id (no personal data).
  UPDATE app.customer_addresses a
     SET recipient_name = CASE WHEN a.recipient_name IS NULL THEN NULL ELSE 'Đã ẩn danh' END,
         display_name = CASE WHEN a.display_name IS NULL THEN NULL ELSE 'Đã ẩn danh' END,
         contact_phone = app.anonymized_phone_number(),
         address_description = 'Đã ẩn danh',
         latitude = NULL, longitude = NULL, delivery_note = NULL,
         is_active = false, is_default = false, is_pickup_default = false, is_delivery_default = false,
         version = a.version + 1, updated_at = now()
   WHERE a.customer_id IN (SELECT c.id FROM app.customers c WHERE c.user_id = p_user_id);

  -- Device bindings and keys: the same order and the same shared-key rules as app.purge_app_user.
  SELECT COALESCE(array_agg(key_id), ARRAY[]::uuid[]) INTO v_keys FROM app.client_device_key_links WHERE user_id = p_user_id;
  DELETE FROM app.client_session_bindings WHERE session_id IN (SELECT session_id FROM app.sessions WHERE user_id = p_user_id);
  DELETE FROM app.client_device_registration_grants WHERE join_binding_id IN (SELECT binding_id FROM app.client_device_bindings WHERE user_id = p_user_id);
  DELETE FROM app.client_device_key_links WHERE user_id = p_user_id;
  DELETE FROM app.client_device_bindings WHERE user_id = p_user_id;
  DELETE FROM app.client_device_request_nonces n
   WHERE n.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = n.key_id);
  DELETE FROM app.client_device_challenges c
   WHERE c.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = c.key_id);
  DELETE FROM app.client_device_registration_grants g
   WHERE g.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = g.key_id);
  DELETE FROM app.client_device_keys k
   WHERE k.key_id = ANY (v_keys)
     AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = k.key_id)
     AND NOT EXISTS (SELECT 1 FROM app.client_device_registration_grants g WHERE g.key_id = k.key_id OR g.authorizer_key_id = k.key_id);
  DELETE FROM app.sessions WHERE user_id = p_user_id;

  -- A sole owner's shop profile can contain their account name, phone and picture.
  UPDATE app.shops s
     SET name = 'Cửa hàng đã ẩn danh', contact_phone_normalized = app.anonymized_phone_number(),
         logo = NULL, version = version + 1, updated_at = now()
   WHERE EXISTS (SELECT 1 FROM app.shop_members m WHERE m.shop_id = s.shop_id AND m.user_id = p_user_id AND m.member_role = 'OWNER')
     AND NOT EXISTS (SELECT 1 FROM app.shop_members m WHERE m.shop_id = s.shop_id AND m.user_id <> p_user_id);

  SELECT driver_id INTO v_driver_id FROM app.drivers WHERE user_id = p_user_id;
  UPDATE app.drivers SET full_name = 'Đã ẩn danh', version = version + 1, updated_at = now()
   WHERE driver_id = v_driver_id;

  DELETE FROM app.complaint_attachments WHERE uploader_user_id = p_user_id;
  -- OTP records of the phone. An SMS job cannot carry a placeholder number (sms_jobs_phone_ck: +84 only), so the account's queued or sent
  -- jobs are deleted with their encrypted payloads. The verification and proof rows keep their history under a placeholder number.
  DELETE FROM app.sms_jobs WHERE phone_normalized = v_old_phone AND verification_id IS NOT NULL;
  UPDATE app.verification_proofs SET phone_normalized = app.anonymized_phone_number() WHERE phone_normalized = v_old_phone;
  UPDATE app.phone_verifications SET phone_normalized = app.anonymized_phone_number() WHERE phone_normalized = v_old_phone;

  UPDATE app.complaints SET body = 'Đã ẩn danh', version = version + 1, updated_at = now()
   WHERE submitter_user_id = p_user_id AND body <> 'Đã ẩn danh';
  IF v_driver_id IS NOT NULL THEN
    UPDATE app.complaints SET driver_name = 'Đã ẩn danh', version = version + 1, updated_at = now()
     WHERE driver_id = v_driver_id AND driver_name IS DISTINCT FROM 'Đã ẩn danh';
  END IF;
  UPDATE app.complaint_messages SET body = 'Đã ẩn danh'
   WHERE author_user_id = p_user_id AND body IS NOT NULL AND body <> 'Đã ẩn danh';
  -- The review text of the account is replaced too (Owner decision 2026-11-23); the stars and the shop's side stay. A NULL text stays NULL.
  UPDATE app.reviews SET reviewer_name = 'Đã ẩn danh',
         comment = CASE WHEN comment IS NULL THEN NULL ELSE 'Đã ẩn danh' END,
         version = version + 1
   WHERE reviewer_user_id = p_user_id
     AND (reviewer_name <> 'Đã ẩn danh' OR (comment IS NOT NULL AND comment <> 'Đã ẩn danh'));
  UPDATE app.complaint_reconsiderations SET reason = 'Đã ẩn danh'
   WHERE requested_by = p_user_id AND reason <> 'Đã ẩn danh';

  -- Only account-level payloads are scrubbed. Business snapshots remain available for reconciliation.
  UPDATE app.outbox_events SET payload = app.anonymize_json(payload, v_phones)
   WHERE resource_type = 'user' AND resource_id = p_user_id::text;
  UPDATE app.audit_logs SET metadata = app.anonymize_json(metadata, v_phones)
   WHERE resource_type = 'user' AND resource_id = p_user_id::text;

  -- The account itself: a DISABLED tombstone under the same id. The real number is released; the placeholder cannot be dialled.
  UPDATE app.users SET phone_normalized = v_phone, password_hash = p_password_hash, status = 'DISABLED', lock_reason = 'DELETE_REQUEST',
         locked_at = now(), delete_requested_at = NULL, anonymized_at = now(), version = version + 1, updated_at = now()
   WHERE user_id = p_user_id;
  -- The request is used up in this same transaction: a second call (or a replay) finds nothing and is refused.
  UPDATE app.account_deletion_requests SET consumed_at = clock_timestamp() WHERE request_id = v_request_id;
  RETURN true;
END $$;

-- Down Migration
-- Disposable databases only. Restores the previous function body (the same text as 1798243200000_account-anonymize.sql). The address
-- rows already anonymized stay anonymized, because their personal data is gone by design; this migration never restores it.
-- It refuses while an anonymized account exists, like the migration it reverts.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.users WHERE anonymized_at IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot roll back address anonymization: anonymized accounts exist';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.anonymize_app_user(p_user_id uuid, p_password_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE
  v_phone text;
  v_old_phone text;
  v_phones text[];
  v_keys uuid[];
  v_driver_id uuid;
  v_request_id uuid;
  v_expires_at timestamptz;
BEGIN
  PERFORM 1 FROM app.users WHERE user_id = p_user_id AND account_scope = 'APP_USER' AND anonymized_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- The gate: only an account with a valid, unused, unexpired erasure request may be anonymized, whoever calls (the request is consumed below).
  SELECT request_id, expires_at INTO v_request_id, v_expires_at
    FROM app.account_deletion_requests
   WHERE user_id = p_user_id AND consumed_at IS NULL AND expires_at > clock_timestamp()
   ORDER BY created_at DESC, request_id
   LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'ACCOUNT_ERASURE_NOT_REQUESTED: no valid, unused erasure request for this account' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM set_config('app.account_anonymize', 'on', true);
  -- Read by the complaint-picture delete guard: only the pictures this account uploaded may go, in this transaction.
  PERFORM set_config('app.account_anonymize_user', p_user_id::text, true);
  SELECT phone_normalized INTO v_old_phone FROM app.users WHERE user_id = p_user_id;
  -- The phone in both forms (+84… and 0…) for the text and JSON scrubs below.
  v_phones := ARRAY[v_old_phone, '0' || substring(v_old_phone FROM 4)];
  v_phone := app.anonymized_phone_number();


  -- Remove authentication and push tokens; detach their delivery history first.
  UPDATE app.notification_pushes SET token_id = NULL WHERE recipient_user_id = p_user_id AND token_id IS NOT NULL;
  DELETE FROM app.notification_push_tokens WHERE user_id = p_user_id;
  DELETE FROM app.customer_profiles WHERE user_id = p_user_id;

  -- Device bindings and keys: the same order and the same shared-key rules as app.purge_app_user.
  SELECT COALESCE(array_agg(key_id), ARRAY[]::uuid[]) INTO v_keys FROM app.client_device_key_links WHERE user_id = p_user_id;
  DELETE FROM app.client_session_bindings WHERE session_id IN (SELECT session_id FROM app.sessions WHERE user_id = p_user_id);
  DELETE FROM app.client_device_registration_grants WHERE join_binding_id IN (SELECT binding_id FROM app.client_device_bindings WHERE user_id = p_user_id);
  DELETE FROM app.client_device_key_links WHERE user_id = p_user_id;
  DELETE FROM app.client_device_bindings WHERE user_id = p_user_id;
  DELETE FROM app.client_device_request_nonces n
   WHERE n.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = n.key_id);
  DELETE FROM app.client_device_challenges c
   WHERE c.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = c.key_id);
  DELETE FROM app.client_device_registration_grants g
   WHERE g.key_id = ANY (v_keys) AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = g.key_id);
  DELETE FROM app.client_device_keys k
   WHERE k.key_id = ANY (v_keys)
     AND NOT EXISTS (SELECT 1 FROM app.client_device_key_links l WHERE l.key_id = k.key_id)
     AND NOT EXISTS (SELECT 1 FROM app.client_device_registration_grants g WHERE g.key_id = k.key_id OR g.authorizer_key_id = k.key_id);
  DELETE FROM app.sessions WHERE user_id = p_user_id;

  -- A sole owner's shop profile can contain their account name, phone and picture.
  UPDATE app.shops s
     SET name = 'Cửa hàng đã ẩn danh', contact_phone_normalized = app.anonymized_phone_number(),
         logo = NULL, version = version + 1, updated_at = now()
   WHERE EXISTS (SELECT 1 FROM app.shop_members m WHERE m.shop_id = s.shop_id AND m.user_id = p_user_id AND m.member_role = 'OWNER')
     AND NOT EXISTS (SELECT 1 FROM app.shop_members m WHERE m.shop_id = s.shop_id AND m.user_id <> p_user_id);

  SELECT driver_id INTO v_driver_id FROM app.drivers WHERE user_id = p_user_id;
  UPDATE app.drivers SET full_name = 'Đã ẩn danh', version = version + 1, updated_at = now()
   WHERE driver_id = v_driver_id;

  DELETE FROM app.complaint_attachments WHERE uploader_user_id = p_user_id;
  -- OTP records of the phone. An SMS job cannot carry a placeholder number (sms_jobs_phone_ck: +84 only), so the account's queued or sent
  -- jobs are deleted with their encrypted payloads. The verification and proof rows keep their history under a placeholder number.
  DELETE FROM app.sms_jobs WHERE phone_normalized = v_old_phone AND verification_id IS NOT NULL;
  UPDATE app.verification_proofs SET phone_normalized = app.anonymized_phone_number() WHERE phone_normalized = v_old_phone;
  UPDATE app.phone_verifications SET phone_normalized = app.anonymized_phone_number() WHERE phone_normalized = v_old_phone;

  UPDATE app.complaints SET body = 'Đã ẩn danh', version = version + 1, updated_at = now()
   WHERE submitter_user_id = p_user_id AND body <> 'Đã ẩn danh';
  IF v_driver_id IS NOT NULL THEN
    UPDATE app.complaints SET driver_name = 'Đã ẩn danh', version = version + 1, updated_at = now()
     WHERE driver_id = v_driver_id AND driver_name IS DISTINCT FROM 'Đã ẩn danh';
  END IF;
  UPDATE app.complaint_messages SET body = 'Đã ẩn danh'
   WHERE author_user_id = p_user_id AND body IS NOT NULL AND body <> 'Đã ẩn danh';
  -- The review text of the account is replaced too (Owner decision 2026-11-23); the stars and the shop's side stay. A NULL text stays NULL.
  UPDATE app.reviews SET reviewer_name = 'Đã ẩn danh',
         comment = CASE WHEN comment IS NULL THEN NULL ELSE 'Đã ẩn danh' END,
         version = version + 1
   WHERE reviewer_user_id = p_user_id
     AND (reviewer_name <> 'Đã ẩn danh' OR (comment IS NOT NULL AND comment <> 'Đã ẩn danh'));
  UPDATE app.complaint_reconsiderations SET reason = 'Đã ẩn danh'
   WHERE requested_by = p_user_id AND reason <> 'Đã ẩn danh';

  -- Only account-level payloads are scrubbed. Business snapshots remain available for reconciliation.
  UPDATE app.outbox_events SET payload = app.anonymize_json(payload, v_phones)
   WHERE resource_type = 'user' AND resource_id = p_user_id::text;
  UPDATE app.audit_logs SET metadata = app.anonymize_json(metadata, v_phones)
   WHERE resource_type = 'user' AND resource_id = p_user_id::text;

  -- The account itself: a DISABLED tombstone under the same id. The real number is released; the placeholder cannot be dialled.
  UPDATE app.users SET phone_normalized = v_phone, password_hash = p_password_hash, status = 'DISABLED', lock_reason = 'DELETE_REQUEST',
         locked_at = now(), delete_requested_at = NULL, anonymized_at = now(), version = version + 1, updated_at = now()
   WHERE user_id = p_user_id;
  -- The request is used up in this same transaction: a second call (or a replay) finds nothing and is refused.
  UPDATE app.account_deletion_requests SET consumed_at = clock_timestamp() WHERE request_id = v_request_id;
  RETURN true;
END $$;
