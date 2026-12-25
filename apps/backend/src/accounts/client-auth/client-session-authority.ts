import { Inject, Injectable } from '@nestjs/common';
import { isOrdinaryClientAccount } from '../auth/account-origin';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { actorOf, AuthPrincipal } from '../auth/auth-principal';
import { SessionAuthorizationParticipant } from '../auth/session-authorization-participant';
import { SessionRepository } from '../auth/session-repository';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ClientApp, ClientPlatform, isClientApp, isClientPlatform } from './client-auth-constants';
import { assertPlatformAllowed, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from './client-auth-policy';

export interface ClientActor {
  readonly userId: string;
  readonly sessionId: string;
  readonly app: ClientApp;
  readonly storedActiveRole: string | null;
  readonly expiresAtMs: number;
  readonly platform: ClientPlatform | 'ZALO';
  readonly limited: boolean;
}

export type ClientActorLock = 'update' | 'share';

@Injectable()
export class ClientSessionAuthority {
  constructor(
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly sessions: SessionRepository,
    private readonly customers: CustomerProfileRepository,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
  ) {}

  async lock(
    context: TransactionContext,
    principal: AuthPrincipal,
    mode: ClientActorLock,
    options: { readonly allowLockedDriver?: boolean } = {},
  ): Promise<ClientActor> {
    const actor = actorOf(principal);
    let limited = false;
    if (mode === 'update') {
      if (options.allowLockedDriver === true) {
        limited = (await this.sessionAuth.lockAuthorizedDriverWalletActor(context, actor)).limited;
      } else {
        await this.sessionAuth.lockAuthorizedActor(context, actor);
      }
    } else {
      limited = (await this.sessionAuth.lockAuthorizedActorShared(context, actor, options)).limited;
    }
    const view = await this.sessions.readClientView(context, actor.sessionId);
    if (view === undefined || !isClientApp(view.app)) {
      throw new AppError('SESSION_INVALID');
    }
    const platform = view.platform === 'ZALO' ? 'ZALO' : isClientPlatform(view.platform) ? view.platform : undefined;
    if (platform === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    if (platform !== 'ZALO') {
      assertPlatformAllowed(this.settings, platform);
    }
    await this.#requireOrdinary(context, actor.userId);
    return {
      userId: actor.userId,
      sessionId: actor.sessionId,
      app: view.app,
      storedActiveRole: view.activeRole,
      expiresAtMs: view.expiresAtMs,
      platform,
      limited,
    };
  }

  async assertNewWorkAllowed(context: TransactionContext, actor: Pick<ClientActor, 'userId'>): Promise<void> {
    await this.sessionAuth.assertNewWorkAllowed(context, actor.userId);
  }

  async #requireOrdinary(context: TransactionContext, userId: string): Promise<void> {
    const eligibility = await this.customers.readEligibility(context, userId);
    if (eligibility === undefined || !isOrdinaryClientAccount(eligibility)) {
      throw new AppError('SESSION_INVALID');
    }
  }
}
