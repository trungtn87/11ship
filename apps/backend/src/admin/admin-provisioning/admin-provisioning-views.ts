import { InvitationPermission } from '../admin-invitations/admin-invitation-repository';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { InvitationDetail } from './admin-invitation-reader';
import { OperationRow } from './admin-operation-repository';
import { OPERATION_ATTEMPT_LIMIT } from './admin-provisioning-constants';

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function maskPhone(phoneNormalized: string): string {
  const match = /^\+84([0-9]{9})$/.exec(phoneNormalized);
  if (match === null) {
    return '•• ••• •••';
  }
  const local = `0${match[1] as string}`;
  return `${local.slice(0, 2)}•• ••• ${local.slice(-3)}`;
}

export function activationLink(origin: string, token: string): string {
  return `${origin}/activate#t=${token}`;
}

export function permissionsView(permissions: readonly InvitationPermission[]): JsonObject[] {
  return permissions.map((permission) => ({
    app: permission.app,
    can_view: permission.canView,
    can_review_profile: permission.canReviewProfile,
    can_lock: permission.canLock,
    can_manage_catalog: permission.canManageCatalog === true,
    can_manage_shops: permission.canManageShops === true,
    can_cancel_orders: permission.canCancelOrders === true,
  }));
}

export function permissionsAudit(permissions: readonly InvitationPermission[]): string[] {
  return permissions.map(
    (permission) =>
      `${permission.app}:${permission.canView ? 'V' : '-'}${permission.canReviewProfile ? 'R' : '-'}${permission.canLock ? 'L' : '-'}${permission.canManageCatalog === true ? 'C' : ''}${permission.canManageShops === true ? 'S' : ''}${permission.canCancelOrders === true ? 'O' : ''}`,
  );
}

export function createdInvitationView(detail: InvitationDetail, permissions: readonly InvitationPermission[]): JsonObject {
  return {
    invitation_id: detail.invitationId,
    status: detail.status,
    version: detail.version,
    full_name: detail.fullName,
    phone_masked: maskPhone(detail.phoneNormalized),
    note: detail.note,
    permissions: permissionsView(permissions),
    created_at: iso(detail.createdAtMs),
    expires_at: iso(detail.expiresAtMs),
  };
}

export function invitationView(
  detail: InvitationDetail,
  permissions: readonly InvitationPermission[],
  nowMs: number,
): JsonObject {
  return {
    ...createdInvitationView(detail, permissions),
    terminal_at: detail.terminalAtMs === null ? null : iso(detail.terminalAtMs),
    successor_id: detail.successorId,
    expired: detail.status === 'PENDING' && nowMs >= detail.expiresAtMs,
  };
}

export function invitationListItemView(detail: InvitationDetail & { expired: boolean }): JsonObject {
  return {
    invitation_id: detail.invitationId,
    status: detail.status,
    version: detail.version,
    full_name: detail.fullName,
    phone_masked: maskPhone(detail.phoneNormalized),
    note: detail.note,
    created_at: iso(detail.createdAtMs),
    expires_at: iso(detail.expiresAtMs),
    terminal_at: detail.terminalAtMs === null ? null : iso(detail.terminalAtMs),
    successor_id: detail.successorId,
    expired: detail.expired,
  };
}

export function operationView(operation: OperationRow, nowMs: number, bindingOk: boolean): JsonObject {
  const expired = nowMs >= operation.expiresAtMs;
  return {
    operation_id: operation.operationId,
    action: operation.action,
    status: operation.status,
    expires_at: iso(operation.expiresAtMs),
    expired,
    verifiable:
      operation.status === 'PENDING' && !expired && bindingOk && operation.attemptCount < OPERATION_ATTEMPT_LIMIT,
    usable: operation.status === 'VERIFIED' && !expired && bindingOk,
    attempts_remaining: operation.status === 'PENDING' ? OPERATION_ATTEMPT_LIMIT - operation.attemptCount : null,
    verified_at: operation.verifiedAtMs === null ? null : iso(operation.verifiedAtMs),
    consumed_at: operation.consumedAtMs === null ? null : iso(operation.consumedAtMs),
    invalidated_reason: operation.invalidatedReason,
  };
}
