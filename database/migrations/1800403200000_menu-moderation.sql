-- Up Migration
ALTER TABLE app.menu_items
  ADD COLUMN moderation_state text NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN moderation_reason text,
  ADD COLUMN content_approved boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT menu_items_moderation_state_ck CHECK (moderation_state IN ('APPROVED', 'PENDING_REVIEW', 'REJECTED')),
  ADD CONSTRAINT menu_items_moderation_reason_ck CHECK (moderation_reason IS NULL OR char_length(moderation_reason) BETWEEN 1 AND 500),
  ADD CONSTRAINT menu_items_visible_approved_ck CHECK (status <> 'VISIBLE' OR content_approved);

CREATE TABLE app.menu_item_revisions (
  revision_id uuid NOT NULL,
  item_id uuid NOT NULL,
  revision_no integer NOT NULL,
  name text NOT NULL,
  description text,
  image_id uuid,
  price_vnd integer NOT NULL,
  category_id uuid,
  intended_visible boolean NOT NULL,
  review_state text NOT NULL,
  suspect_reason text,
  reviewer_type text,
  reviewer_id uuid,
  reviewed_at timestamptz,
  reject_reason text,
  created_at timestamptz NOT NULL,

  CONSTRAINT menu_item_revisions_pkey PRIMARY KEY (revision_id),
  CONSTRAINT menu_item_revisions_item_fk FOREIGN KEY (item_id) REFERENCES app.menu_items (item_id) ON DELETE CASCADE,
  CONSTRAINT menu_item_revisions_reviewer_fk FOREIGN KEY (reviewer_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT menu_item_revisions_no_uq UNIQUE (item_id, revision_no),
  CONSTRAINT menu_item_revisions_no_ck CHECK (revision_no >= 1),
  CONSTRAINT menu_item_revisions_state_ck CHECK (review_state IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
  CONSTRAINT menu_item_revisions_reviewer_type_ck CHECK (reviewer_type IS NULL OR reviewer_type IN ('SYSTEM', 'ADMIN')),
  CONSTRAINT menu_item_revisions_reviewer_ck CHECK ((reviewer_type = 'ADMIN') = (reviewer_id IS NOT NULL)),
  CONSTRAINT menu_item_revisions_decided_ck CHECK (review_state NOT IN ('APPROVED', 'REJECTED') OR (reviewer_type IS NOT NULL AND reviewed_at IS NOT NULL)),
  CONSTRAINT menu_item_revisions_reject_ck CHECK ((review_state = 'REJECTED') = (reject_reason IS NOT NULL)),
  CONSTRAINT menu_item_revisions_reason_len_ck CHECK (reject_reason IS NULL OR char_length(reject_reason) BETWEEN 1 AND 500)
);
CREATE UNIQUE INDEX menu_item_revisions_one_pending_uq ON app.menu_item_revisions (item_id) WHERE review_state = 'PENDING_REVIEW';
CREATE INDEX menu_item_revisions_pending_idx ON app.menu_item_revisions (created_at, revision_id) WHERE review_state = 'PENDING_REVIEW';
CREATE INDEX menu_item_revisions_item_idx ON app.menu_item_revisions (item_id, revision_no DESC);
CREATE INDEX menu_item_revisions_image_idx ON app.menu_item_revisions (image_id) WHERE review_state = 'PENDING_REVIEW' AND image_id IS NOT NULL;

CREATE TABLE app.menu_moderation_terms (
  term_id uuid NOT NULL,
  kind text NOT NULL,
  term text NOT NULL,
  folded_term text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT menu_moderation_terms_pkey PRIMARY KEY (term_id),
  CONSTRAINT menu_moderation_terms_actor_fk FOREIGN KEY (created_by) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT menu_moderation_terms_kind_ck CHECK (kind IN ('BANNED', 'WATCH')),
  CONSTRAINT menu_moderation_terms_len_ck CHECK (char_length(term) BETWEEN 1 AND 60 AND char_length(folded_term) BETWEEN 1 AND 60),
  CONSTRAINT menu_moderation_terms_uq UNIQUE (kind, folded_term)
);

ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled'));

ALTER TABLE app.ops_notifications DROP CONSTRAINT ops_notifications_kind_ck;
ALTER TABLE app.ops_notifications ADD CONSTRAINT ops_notifications_kind_ck
  CHECK (kind IN ('OPEN', 'REMINDER', 'ESCALATION', 'RECOVERY', 'SNOOZE_END', 'TEST', 'DEPLOY', 'MAINTENANCE', 'BACKUP_OK', 'MENU_REVIEW'));

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.menu_item_revisions)
    OR EXISTS (SELECT 1 FROM app.menu_moderation_terms)
    OR EXISTS (SELECT 1 FROM app.menu_items WHERE moderation_state <> 'APPROVED' OR NOT content_approved)
    OR EXISTS (SELECT 1 FROM app.system_settings WHERE setting_key = 'menu_moderation_enabled')
    OR EXISTS (SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'menu_moderation_enabled')
    OR EXISTS (SELECT 1 FROM app.ops_notifications WHERE kind = 'MENU_REVIEW') THEN
    RAISE EXCEPTION 'Cannot roll back menu moderation while its data exists';
  END IF;
END $$;
ALTER TABLE app.ops_notifications DROP CONSTRAINT ops_notifications_kind_ck;
ALTER TABLE app.ops_notifications ADD CONSTRAINT ops_notifications_kind_ck
  CHECK (kind IN ('OPEN', 'REMINDER', 'ESCALATION', 'RECOVERY', 'SNOOZE_END', 'TEST', 'DEPLOY', 'MAINTENANCE', 'BACKUP_OK'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled'));
ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled'));
DROP TABLE app.menu_moderation_terms;
DROP TABLE app.menu_item_revisions;
ALTER TABLE app.menu_items
  DROP CONSTRAINT menu_items_visible_approved_ck,
  DROP CONSTRAINT menu_items_moderation_reason_ck,
  DROP CONSTRAINT menu_items_moderation_state_ck,
  DROP COLUMN content_approved,
  DROP COLUMN moderation_reason,
  DROP COLUMN moderation_state;
