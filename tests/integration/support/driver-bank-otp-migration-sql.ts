export const DRIVER_BANK_OTP_MIGRATION_NAME = '1799107200000_driver-bank-otp';

export const DRIVER_BANK_OTP_UP_SQL = `
ALTER TABLE app.phone_verifications ADD COLUMN IF NOT EXISTS binding_digest varchar(64);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'phone_verifications_binding_ck') THEN
    ALTER TABLE app.phone_verifications ADD CONSTRAINT phone_verifications_binding_ck CHECK (binding_digest IS NULL OR binding_digest ~ '^[0-9a-f]{64}$');
  END IF;
END $$;
ALTER TABLE app.verification_proofs ADD COLUMN IF NOT EXISTS binding_digest varchar(64);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'verification_proofs_binding_ck') THEN
    ALTER TABLE app.verification_proofs ADD CONSTRAINT verification_proofs_binding_ck CHECK (binding_digest IS NULL OR binding_digest ~ '^[0-9a-f]{64}$');
  END IF;
END $$;
`;

export const DRIVER_BANK_OTP_DOWN_SQL = `
ALTER TABLE app.verification_proofs DROP CONSTRAINT IF EXISTS verification_proofs_binding_ck, DROP COLUMN IF EXISTS binding_digest;
ALTER TABLE app.phone_verifications DROP CONSTRAINT IF EXISTS phone_verifications_binding_ck, DROP COLUMN IF EXISTS binding_digest;
`;
