-- Up Migration
CREATE TABLE app.compliance_rules (
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 1),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  changed_by uuid NOT NULL REFERENCES app.users(user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (code, version)
);

CREATE TABLE app.compliance_tasks (
  task_key text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  profile_version integer NOT NULL REFERENCES app.company_profile_history(version),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  changed_by uuid REFERENCES app.users(user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_key, revision)
);
CREATE INDEX compliance_tasks_latest ON app.compliance_tasks (task_key, revision DESC);

CREATE TABLE app.compliance_reminders (
  task_key text NOT NULL,
  revision integer NOT NULL,
  deadline date NOT NULL,
  milestone integer NOT NULL CHECK (milestone BETWEEN -1 AND 365),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_key, deadline, milestone),
  FOREIGN KEY (task_key, revision) REFERENCES app.compliance_tasks(task_key, revision)
);
CREATE TABLE app.compliance_receipts (
  actor_id uuid NOT NULL REFERENCES app.users(user_id),
  task_key text NOT NULL,
  deadline date NOT NULL,
  milestone integer NOT NULL,
  read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_id, task_key, deadline, milestone),
  FOREIGN KEY (task_key, deadline, milestone) REFERENCES app.compliance_reminders(task_key, deadline, milestone)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT SELECT, INSERT ON app.compliance_rules, app.compliance_tasks, app.compliance_reminders, app.compliance_receipts TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.compliance_tasks) OR EXISTS (SELECT 1 FROM app.compliance_rules) THEN
    RAISE EXCEPTION 'Preserve compliance history';
  END IF;
END;
$$;
DROP TABLE app.compliance_receipts, app.compliance_reminders, app.compliance_tasks, app.compliance_rules;
