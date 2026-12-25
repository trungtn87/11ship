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
LOCK TABLE app.zalo_identities IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.zalo_identities) THEN
    RAISE EXCEPTION 'ZALO_IDENTITIES_NOT_EMPTY';
  END IF;
END;
$$;
DROP TABLE app.zalo_identities;
