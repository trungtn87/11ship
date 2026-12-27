-- Up Migration
ALTER TABLE app.einvoice_jobs
  ADD COLUMN as_consumer boolean NOT NULL DEFAULT false,
  ADD COLUMN invoice_series varchar(16),
  ADD COLUMN invoice_date date,
  ADD COLUMN manual_note varchar(200),
  ADD COLUMN recorded_by uuid;
ALTER TABLE app.einvoice_jobs DROP CONSTRAINT einvoice_jobs_state_ck;
ALTER TABLE app.einvoice_jobs ADD CONSTRAINT einvoice_jobs_state_ck CHECK (state IN ('PENDING', 'SENDING', 'SUBMITTED', 'ISSUED', 'FAILED', 'MANUAL', 'RECORDED'));
ALTER TABLE app.einvoice_jobs ADD CONSTRAINT einvoice_jobs_recorded_ck CHECK (
  (state = 'RECORDED' AND invoice_series IS NOT NULL AND invoice_number IS NOT NULL AND invoice_date IS NOT NULL AND recorded_by IS NOT NULL)
  OR (state <> 'RECORDED' AND invoice_series IS NULL AND invoice_date IS NULL AND manual_note IS NULL AND recorded_by IS NULL));
CREATE UNIQUE INDEX einvoice_jobs_recorded_number_uq ON app.einvoice_jobs (environment, invoice_series, (ltrim(invoice_number, '0'))) WHERE state = 'RECORDED';

-- Down Migration
LOCK TABLE app.einvoice_jobs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.einvoice_jobs WHERE state = 'RECORDED' OR as_consumer) THEN
    RAISE EXCEPTION 'EINVOICE_ADMIN_ACTIONS_EXIST';
  END IF;
END $$;
DROP INDEX app.einvoice_jobs_recorded_number_uq;
ALTER TABLE app.einvoice_jobs DROP CONSTRAINT einvoice_jobs_recorded_ck;
ALTER TABLE app.einvoice_jobs DROP CONSTRAINT einvoice_jobs_state_ck;
ALTER TABLE app.einvoice_jobs ADD CONSTRAINT einvoice_jobs_state_ck CHECK (state IN ('PENDING', 'SENDING', 'SUBMITTED', 'ISSUED', 'FAILED', 'MANUAL'));
ALTER TABLE app.einvoice_jobs
  DROP COLUMN as_consumer,
  DROP COLUMN invoice_series,
  DROP COLUMN invoice_date,
  DROP COLUMN manual_note,
  DROP COLUMN recorded_by;
