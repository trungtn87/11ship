-- Up Migration
CREATE TABLE app.company_documents (
  document_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  category text NOT NULL CHECK (category IN ('GENERAL','PAYROLL','HR','TAX','INCOMING','OUTGOING','RECEIPT','PAYMENT')),
  task_key text,
  revision integer,
  grants text[] NOT NULL,
  assigned_to uuid REFERENCES app.users(user_id),
  metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata) = 'object'),
  due_vnd bigint,
  paid_vnd bigint,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  uploaded_by uuid NOT NULL REFERENCES app.users(user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (document_id, version),
  FOREIGN KEY (task_key, revision) REFERENCES app.compliance_tasks(task_key, revision) MATCH FULL,
  CHECK ((category = 'PAYMENT' AND due_vnd IS NOT NULL AND due_vnd > 0 AND paid_vnd IS NOT NULL AND paid_vnd BETWEEN 0 AND due_vnd)
      OR (category <> 'PAYMENT' AND due_vnd IS NULL AND paid_vnd IS NULL))
);
CREATE INDEX company_documents_tasks ON app.company_documents (task_key, revision);
CREATE INDEX company_documents_assignee ON app.company_documents (assigned_to) WHERE assigned_to IS NOT NULL;
CREATE UNIQUE INDEX company_documents_payment ON app.company_documents (task_key) WHERE category = 'PAYMENT' AND version = 1;

CREATE TABLE app.company_document_decisions (
  document_id uuid NOT NULL,
  version integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('APPROVED','REJECTED','SUPPLEMENT')),
  reason text NOT NULL,
  actor_id uuid NOT NULL REFERENCES app.users(user_id),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (document_id, version),
  FOREIGN KEY (document_id, version) REFERENCES app.company_documents(document_id, version),
  CHECK (decision = 'APPROVED' OR length(reason) > 0)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT SELECT, INSERT ON app.company_documents, app.company_document_decisions TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.company_documents) THEN
    RAISE EXCEPTION 'Preserve company documents and approvals';
  END IF;
END;
$$;
DROP TABLE app.company_document_decisions, app.company_documents;
