
export const OPERATION_TTL_SECONDS = 120;
export const OPERATION_ATTEMPT_LIMIT = 5;

export const INVITATION_REPLAY_SECONDS = 900;
export const INVITATION_DEDUPE_SECONDS = 86_400;
export const PROVISIONING_SCOPE_TYPE = 'admin_user';
export const PROVISIONING_OPERATION_IDS = Object.freeze({
  createOperation: 'admin.operation.create.v1',
  create: 'admin.invitation.create.v1',
  reissue: 'admin.invitation.reissue.v1',
  revoke: 'admin.invitation.revoke.v1',
});

export const OPERATION_ACTIONS = ['CREATE_INVITATION', 'REISSUE_INVITATION', 'REVOKE_INVITATION'] as const;
export type OperationAction = (typeof OPERATION_ACTIONS)[number];

export const PHONE_LOCK_DOMAIN = '11ship.admin-provisioning.phone.v1';
export const PHONE_LOCK_LIMITER_KIND = 'PROVISIONING_PHONE';

export const FULL_NAME_MAX_CODE_POINTS = 120;
export const NOTE_MAX_LENGTH = 1000;
export const REASON_MAX_LENGTH = 500;
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 50;

export const ACTOR_TYPE_SYSTEM = 'SYSTEM';
export const RESOURCE_INVITATION = 'admin_invitation';
export const RESOURCE_OPERATION = 'admin_sensitive_operation';

export const PROVISIONING_AUDIT_ACTIONS = Object.freeze({
  operationCreated: 'admin_invitation.operation_created.v1',
  operationVerified: 'admin_invitation.operation_verified.v1',
  operationVerifyDenied: 'admin_invitation.operation_verify_denied.v1',
  created: 'admin_invitation.created.v1',
  reissued: 'admin_invitation.reissued.v1',
  revoked: 'admin_invitation.revoked.v1',
  expired: 'admin_invitation.expired.v1',
});
