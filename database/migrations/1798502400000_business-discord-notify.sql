-- Up Migration
-- Business finance Discord notice (one-way, Owner 2026-11-29). One job row per finance message that deserves a channel notice: a new request
-- (CREATED) or a message written by a SHIPPER or SHOP. Admin-written messages and system state changes never get a job. The job is written in the
-- same transaction as the message, so a message is either announced once or never; nothing is backfilled for messages that existed before this migration.
-- Adds one table and one trigger only: existing tables, rows and the immutable message ledger are unchanged; the old backend ignores these objects.
CREATE TABLE app.business_discord_jobs (
  -- ON DELETE CASCADE: a notice job is a queue entry that exists only for its message and request. Cleanup that removes a message or request
  -- (test fixtures disable user triggers, so these internal foreign-key checks are what would otherwise block it) must not be blocked by this table.
  sequence_no bigint PRIMARY KEY REFERENCES app.business_finance_messages(sequence_no) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES app.business_finance_requests(request_id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','SENT','FAILED','SKIPPED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX business_discord_jobs_due_idx ON app.business_discord_jobs(next_at, sequence_no) WHERE state = 'PENDING';

CREATE FUNCTION app.business_discord_message_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.sender_role IN ('SHIPPER','SHOP') OR (NEW.sender_role = 'SYSTEM_EVENT' AND NEW.event_kind = 'CREATED') THEN
    -- A failure of this notice queue must never roll back the financial write that produced the message: the error is only warned, and that one notice is lost.
    BEGIN
      INSERT INTO app.business_discord_jobs(sequence_no,request_id) VALUES(NEW.sequence_no,NEW.request_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'business_discord_enqueue_failed sequence=%', NEW.sequence_no;
    END;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.business_discord_message_job() FROM PUBLIC;
CREATE TRIGGER business_discord_message_job AFTER INSERT ON app.business_finance_messages FOR EACH ROW EXECUTE FUNCTION app.business_discord_message_job();

-- Down Migration
-- Only for disposable or experimental databases. The jobs are derived notice state, not financial evidence: the finance requests and messages are untouched.
-- Same lock order as the business Down (requests first), so a rollback waits behind a concurrent finance writer before anything is dropped.
LOCK TABLE app.business_finance_requests, app.business_finance_messages IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER business_discord_message_job ON app.business_finance_messages;
DROP FUNCTION app.business_discord_message_job();
DROP TABLE app.business_discord_jobs;
