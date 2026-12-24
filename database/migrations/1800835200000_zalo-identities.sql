-- Up Migration
CREATE TABLE app.zalo_identities (
  zalo_id_digest varchar(64) NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT zalo_identities_pkey PRIMARY KEY (zalo_id_digest),
  CONSTRAINT zalo_identities_user_uq UNIQUE (user_id),
  CONSTRAINT zalo_identities_user_fk FOREIGN KEY (user_id) REFERENCES app.users (user_id) ON DELETE CASCADE,
  CONSTRAINT zalo_identities_digest_ck CHECK (zalo_id_digest ~ '^[0-9a-f]{64}$')
);

-- Down Migration
DROP TABLE app.zalo_identities;
