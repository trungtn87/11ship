-- Up Migration
ALTER TABLE app.ops_notifications DROP CONSTRAINT ops_notifications_kind_ck;
ALTER TABLE app.ops_notifications ADD CONSTRAINT ops_notifications_kind_ck
  CHECK (kind IN ('OPEN', 'REMINDER', 'ESCALATION', 'RECOVERY', 'SNOOZE_END', 'TEST', 'DEPLOY', 'MAINTENANCE', 'BACKUP_OK', 'MENU_REVIEW', 'EINVOICE_ALERT'));

-- Down Migration
LOCK TABLE app.ops_notifications IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.ops_notifications WHERE kind = 'EINVOICE_ALERT') THEN
    RAISE EXCEPTION 'EINVOICE_ALERT_NOTICES_EXIST';
  END IF;
END $$;
ALTER TABLE app.ops_notifications DROP CONSTRAINT ops_notifications_kind_ck;
ALTER TABLE app.ops_notifications ADD CONSTRAINT ops_notifications_kind_ck
  CHECK (kind IN ('OPEN', 'REMINDER', 'ESCALATION', 'RECOVERY', 'SNOOZE_END', 'TEST', 'DEPLOY', 'MAINTENANCE', 'BACKUP_OK', 'MENU_REVIEW'));
