import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  AdminInvitationRepository,
  InvitationApp,
  InvitationPermission,
  InvitationRow,
  NewInvitationRow,
  TerminalInvitationStatus,
} from './admin-invitation-repository';

export const INVITATION_APPS: readonly InvitationApp[] = ['CUSTOMER', 'SHOP', 'DRIVER'];
export const MIN_INVITATION_TTL_SECONDS = 3600;
export const MAX_INVITATION_TTL_SECONDS = 168 * 3600;

export interface CreateInvitationInput extends NewInvitationRow {
  readonly permissions: readonly InvitationPermission[];
}

export type InvitationTransition =
  | { readonly to: 'ACCEPTED'; readonly acceptedUserId: string }
  | { readonly to: 'SUPERSEDED'; readonly successorId: string }
  | { readonly to: Exclude<TerminalInvitationStatus, 'ACCEPTED' | 'SUPERSEDED'> };

const TERMINAL_STATUSES: readonly string[] = ['ACCEPTED', 'REVOKED', 'SUPERSEDED', 'EXPIRED', 'PHONE_CONFLICT'];

function invalid(reason: string): never {
  throw new TechnicalError('internal', `Invalid invitation write: ${reason}`);
}

function assertPermissions(permissions: readonly InvitationPermission[]): void {
  const seen = new Set<InvitationApp>();
  for (const permission of permissions) {
    if (!INVITATION_APPS.includes(permission.app)) {
      invalid('unknown app');
    }
    if (seen.has(permission.app)) {
      invalid('duplicate app');
    }
    seen.add(permission.app);
    if ((permission.canReviewProfile || permission.canLock) && !permission.canView) {
      invalid('REVIEW and LOCK require VIEW');
    }
    if (permission.app === 'CUSTOMER' && permission.canReviewProfile) {
      invalid('CUSTOMER has no REVIEW');
    }
    if (permission.canManageCatalog === true && (!permission.canView || permission.app !== 'SHOP')) {
      invalid('CATALOG needs SHOP and VIEW');
    }
    if (permission.canManageShops === true && (!permission.canView || permission.app !== 'SHOP')) {
      invalid('SHOP MANAGEMENT needs SHOP and VIEW');
    }
    if (permission.canCancelOrders === true && (!permission.canView || permission.app !== 'DRIVER')) {
      invalid('ORDER CANCEL needs DRIVER and VIEW');
    }
  }
  if (!permissions.some((permission) => permission.canView)) {
    invalid('at least one VIEW permission is required');
  }
}

@Injectable()
export class AdminInvitationParticipant {
  constructor(private readonly invitations: AdminInvitationRepository) {}

  async create(context: TransactionContext, input: CreateInvitationInput): Promise<void> {
    assertPermissions(input.permissions);
    if (
      !Number.isSafeInteger(input.ttlSeconds) ||
      input.ttlSeconds < MIN_INVITATION_TTL_SECONDS ||
      input.ttlSeconds > MAX_INVITATION_TTL_SECONDS
    ) {
      invalid('ttl outside 1..168 hours');
    }
    const { permissions, ...row } = input;
    await this.invitations.insert(context, row);
    for (const permission of permissions) {
      await this.invitations.insertPermission(context, row.invitationId, permission);
    }
    await this.invitations.seal(context, row.invitationId);
  }

  lock(context: TransactionContext, invitationId: string): Promise<InvitationRow | undefined> {
    return this.invitations.lock(context, invitationId);
  }

  lockPendingByPhone(context: TransactionContext, phoneNormalized: string): Promise<InvitationRow | undefined> {
    return this.invitations.lockPendingByPhone(context, phoneNormalized);
  }

  async transition(
    context: TransactionContext,
    invitationId: string,
    expectedVersion: number,
    change: InvitationTransition,
  ): Promise<number | undefined> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      invalid('version');
    }
    if (!TERMINAL_STATUSES.includes(change.to)) {
      invalid('a transition always ends in a terminal status');
    }
    const acceptedUserId = change.to === 'ACCEPTED' ? change.acceptedUserId : null;
    const successorId = change.to === 'SUPERSEDED' ? change.successorId : null;
    if (change.to === 'ACCEPTED' && acceptedUserId === '') {
      invalid('ACCEPTED needs the accepted user');
    }
    if (change.to === 'SUPERSEDED' && (successorId === '' || successorId === invitationId)) {
      invalid('SUPERSEDED needs a different successor');
    }
    return this.invitations.transition(context, invitationId, expectedVersion, change.to, acceptedUserId, successorId);
  }
}
