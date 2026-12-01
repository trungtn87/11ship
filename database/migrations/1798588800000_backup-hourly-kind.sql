-- Up Migration
-- M12 hourly copies (ops/vinahost/11ship-backup-hourly.timer): the backup job records kind HOURLY in app.backup_records. The CHECK lists the kinds; this only widens it.
-- Adds no column, grant, trigger or data. Existing rows are untouched. The old backend and the old job keep working (they never write HOURLY).
ALTER TABLE app.backup_records DROP CONSTRAINT backup_records_kind_ck;
ALTER TABLE app.backup_records ADD CONSTRAINT backup_records_kind_ck
  CHECK (kind IN ('HOURLY', 'DAILY', 'WEEKLY', 'PRE_MIGRATION', 'PRE_RESTORE', 'MANUAL'));

-- Down Migration
-- Only for disposable or experimental databases. Refused, data untouched, when any HOURLY record exists: the history of backup records is kept.
LOCK TABLE app.backup_records IN ACCESS EXCLUSIVE MODE;
DO $latch$
BEGIN
  IF EXISTS (SELECT 1 FROM app.backup_records WHERE kind = 'HOURLY') THEN
    RAISE EXCEPTION 'Down refused: hourly backup records exist; the history is kept';
  END IF;
END
$latch$;
ALTER TABLE app.backup_records DROP CONSTRAINT backup_records_kind_ck;
ALTER TABLE app.backup_records ADD CONSTRAINT backup_records_kind_ck
  CHECK (kind IN ('DAILY', 'WEEKLY', 'PRE_MIGRATION', 'PRE_RESTORE', 'MANUAL'));
