-- Up Migration
CREATE INDEX audit_logs_resource_action ON app.audit_logs (resource_id, action);

-- Down Migration
DROP INDEX app.audit_logs_resource_action;
