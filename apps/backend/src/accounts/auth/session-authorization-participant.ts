import { Inject, Injectable, Optional } from '@nestjs/common';
import { ClientDeviceRepository } from '../client-device/client-device-repository';
import { AppError } from '../../platform/common/app-errors';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  ACCOUNT_ORIGIN_POLICY,
  AccountOriginPolicy,
  PhoneVerificationStatus,
  phoneVerificationStatusOf,
  standardAccountOriginPolicy,
} from './account-origin';
import { LockedSession, SessionRepository } from './session-repository';
import { UserRepository, UserRow } from './user-repository';

export interface SessionActor {
  readonly userId: string;
  readonly sessionId: string;
}

const SHOP_ROLE = 'SHOP';
const DRIVER_ROLE = 'DRIVER';

export interface LockedAccessOptions {
  readonly allowLockedDriver?: boolean;
}

export interface AuthorizedSessionState {
  readonly activeRole: string | null;
  readonly phoneVerificationStatus: PhoneVerificationStatus;
  readonly limited: boolean;
}

@Injectable()
export class SessionAuthorizationParticipant {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy = standardAccountOriginPolicy(),
    @Optional() private readonly bindings?: ClientDeviceRepository,
  ) {}

  async lockAuthorizedActor(context: TransactionContext, actor: SessionActor): Promise<void> {
    assertActorShape(actor);
    const user = await this.users.lockById(context, actor.userId);
    const session = user === undefined ? undefined : await this.sessions.lockById(context, actor.sessionId);
    await this.#decide(context, actor, user, session);
  }

  async lockAuthorizedDriverWalletActor(context: TransactionContext, actor: SessionActor): Promise<{ readonly limited: boolean }> {
    assertActorShape(actor);
    const user = await this.users.lockById(context, actor.userId);
    const session = user === undefined ? undefined : await this.sessions.lockById(context, actor.sessionId);
    const limited = await this.#decide(context, actor, user, session, { allowLockedDriver: true });
    if (session === undefined || session.activeRole !== DRIVER_ROLE || !(await this.users.hasRole(context, actor.userId, DRIVER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return { limited };
  }

  async lockAuthorizedActorShared(
    context: TransactionContext,
    actor: SessionActor,
    options: LockedAccessOptions = {},
  ): Promise<AuthorizedSessionState> {
    assertActorShape(actor);
    const user = await this.users.lockByIdForShare(context, actor.userId);
    const session = user === undefined ? undefined : await this.sessions.lockByIdForShare(context, actor.sessionId);
    const limited = await this.#decide(context, actor, user, session, options);
    if (session === undefined || user === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return {
      activeRole: session.activeRole,
      phoneVerificationStatus: phoneVerificationStatusOf(user.accountOrigin),
      limited,
    };
  }

  async lockAuthorizedShopActor(context: TransactionContext, actor: SessionActor): Promise<void> {
    assertActorShape(actor);
    const user = await this.users.lockById(context, actor.userId);
    const session = user === undefined ? undefined : await this.sessions.lockById(context, actor.sessionId);
    await this.#decide(context, actor, user, session);
    if (session === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    await this.#requireShopContext(context, actor.userId, session.activeRole);
  }

  async lockAuthorizedShopActorShared(context: TransactionContext, actor: SessionActor): Promise<void> {
    const { activeRole } = await this.lockAuthorizedActorShared(context, actor);
    await this.#requireShopContext(context, actor.userId, activeRole);
  }

  async #requireShopContext(
    context: TransactionContext,
    userId: string,
    activeRole: string | null,
  ): Promise<void> {
    if (activeRole !== SHOP_ROLE || !(await this.users.hasRole(context, userId, SHOP_ROLE))) {
      throw new AppError('SHOP_ROLE_REQUIRED');
    }
  }

  async assertNewWorkAllowed(context: TransactionContext, userId: string): Promise<void> {
    if (await this.users.isDeleteRequested(context, userId)) {
      throw new AppError('ACCOUNT_DELETE_PENDING');
    }
  }

  async #decide(
    context: TransactionContext,
    actor: SessionActor,
    user: UserRow | undefined,
    session: LockedSession | undefined,
    options: LockedAccessOptions = {},
  ): Promise<boolean> {
    if (user === undefined || session === undefined || session.userId !== actor.userId) {
      throw new AppError('SESSION_INVALID');
    }
    if (!this.policy.allows(user)) {
      throw new AppError('SESSION_INVALID');
    }
    if (session.revoked) {
      throw new AppError('SESSION_REVOKED');
    }
    const nowMs = await freshClockMs(context);
    if (session.expiresAtMs <= nowMs) {
      throw new AppError('SESSION_EXPIRED');
    }
    let limited = false;
    if (user.status !== 'ACTIVE') {
      if (
        options.allowLockedDriver !== true ||
        session.activeRole !== DRIVER_ROLE ||
        !(await this.users.hasRole(context, user.userId, DRIVER_ROLE))
      ) {
        throw new AppError('ACCOUNT_DISABLED');
      }
      limited = true;
    }
    if (this.bindings !== undefined && (await this.bindings.nativeSessionState(context, actor.sessionId)) === 'UNBOUND') {
      throw new AppError('SESSION_REVOKED');
    }
    return limited;
  }
}

function assertActorShape(actor: SessionActor): void {
  if (!isCanonicalUuid(actor.userId) || !isCanonicalUuid(actor.sessionId)) {
    throw new AppError('SESSION_INVALID');
  }
}
