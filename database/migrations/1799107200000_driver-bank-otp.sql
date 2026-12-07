-- Up Migration
-- Driver bank OTP (Owner decision 2026-12-07). A DRIVER_BANK challenge and the proof it becomes carry the digest of the exact bank
-- content (bank code, account number, account holder) they were issued for, so changing the account after the code means a new code.
-- NULL for every other purpose: existing challenges and proofs are unchanged.
ALTER TABLE app.phone_verifications
  ADD COLUMN binding_digest varchar(64),
  ADD CONSTRAINT phone_verifications_binding_ck CHECK (binding_digest IS NULL OR binding_digest ~ '^[0-9a-f]{64}$');

ALTER TABLE app.verification_proofs
  ADD COLUMN binding_digest varchar(64),
  ADD CONSTRAINT verification_proofs_binding_ck CHECK (binding_digest IS NULL OR binding_digest ~ '^[0-9a-f]{64}$');

-- Down Migration
LOCK TABLE app.phone_verifications IN ACCESS EXCLUSIVE MODE;
LOCK TABLE app.verification_proofs IN ACCESS EXCLUSIVE MODE;
ALTER TABLE app.verification_proofs DROP CONSTRAINT IF EXISTS verification_proofs_binding_ck, DROP COLUMN IF EXISTS binding_digest;
ALTER TABLE app.phone_verifications DROP CONSTRAINT IF EXISTS phone_verifications_binding_ck, DROP COLUMN IF EXISTS binding_digest;
