import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, standardAccountOriginPolicy } from '../auth/account-origin';
import { AUDIT_ACTIONS } from '../auth/auth-constants';
import { AuthPrincipal } from '../auth/auth-principal';
import { bearerTokenFrom } from '../auth/session-service';
import { SessionRepository } from '../auth/session-repository';
import { digestToken } from '../auth/tokens';
import { UserRepository } from '../auth/user-repository';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  CLIENT_CONTEXT_AUDIT_ACTION,
  CLIENT_CONTEXT_OPERATION_ID,
  CLIENT_CONTEXT_SCOPE_TYPE,
  CLIENT_LOGOUT_AUDIT_ACTION,
  isClientApp,
  isClientPlatform,
} from './client-auth-constants';
import { assertPlatformAllowed, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from './client-auth-policy';
import { sessionResponseOf } from './client-auth-result';
import { ClientContextInput } from './client-auth-validation';
import { contextAllowedForApp, isPublicContext, publicContextOf, PublicContext, storageRoleOf } from './client-context';
import { ClientIdentity, ClientIdentityReader } from './client-identity-reader';
import { ClientActor, ClientSessionAuthority } from './client-session-authority';
import { BindingInfo } from '../client-device/client-device-binding-participant';
import { isNativeSession } from '../client-device/client-device-constants';
import { ClientDeviceProofService, NativeRequestEvidence } from '../client-device/client-device-proof-service';
import { ClientDeviceRepository } from '../client-device/client-device-repository';

export interface ClientSessionOutcome {
  readonly binding?: BindingInfo;
  readonly status: number;
  readonly payload: JsonObject;
}

interface ContextCapture {
  identity: ClientIdentity | undefined;
  expiresAtMs: number | undefined;
}

@Injectable()
export class ClientSessionService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly identityReader: ClientIdentityReader,
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly audit: AuditWriter,
    private readonly deviceProof: ClientDeviceProofService,
    private readonly devices: ClientDeviceRepository,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy = standardAccountOriginPolicy(),
  ) {}

  async me(principal: AuthPrincipal): Promise<ClientSessionOutcome> {
    const view = await this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share', { allowLockedDriver: true });
      const identity = await this.identityReader.read(context, {
        userId: actor.userId,
        phoneNormalized: principal.phoneNormalized,
        app: actor.app,
        enabled: !actor.limited,
        storedActiveRole: actor.storedActiveRole,
        limited: actor.limited,
      });
      const bound = isNativeSession(actor.platform, actor.app) ? await this.devices.sessionBinding(context, actor.sessionId) : undefined;
      return { identity, expiresAtMs: actor.expiresAtMs, binding: bound === undefined ? undefined : { bindingId: bound.bindingId, generation: bound.generation } };
    });
    return {
      status: 200,
      payload: sessionResponseOf(view.identity, view.expiresAtMs),
      ...(view.binding === undefined ? {} : { binding: view.binding }),
    };
  }

  async selectContext(
    principal: AuthPrincipal,
    input: ClientContextInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<ClientSessionOutcome> {
    const capture: ContextCapture = { identity: undefined, expiresAtMs: undefined };

    const outcome = await this.executor.execute(
      {
        scopeType: CLIENT_CONTEXT_SCOPE_TYPE,
        scopeId: principal.sessionId,
        operationId: CLIENT_CONTEXT_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { context: input.context },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            await this.#authorizeContextReplay(context, guard, principal, capture);
            return true;
          },
        },
      },
      (context) => this.#switchContext(context, principal, input.context, requestId, capture),
    );

    if (capture.identity === undefined || capture.expiresAtMs === undefined) {
      throw new TechnicalError('internal', 'The context identity was not read');
    }
    return { status: outcome.status, payload: sessionResponseOf(capture.identity, capture.expiresAtMs) };
  }

  async #switchContext(
    context: TransactionContext,
    principal: AuthPrincipal,
    requested: PublicContext,
    requestId: string,
    capture: ContextCapture,
  ) {
    const actor = await this.authority.lock(context, principal, 'update');
    const selectable = await this.#requireSelectable(context, actor, requested);

    const storedPublic = actor.storedActiveRole === null ? undefined : publicContextOf(actor.storedActiveRole);
    const from = storedPublic !== undefined && selectable.includes(storedPublic) ? storedPublic : null;

    let revoked: string[] = [];
    if (requested === 'SHOP_OWNER') {
      revoked = await this.sessions.revokeOtherShopSessions(context, actor.userId, actor.sessionId);
    }
    await this.sessions.setActiveRole(context, actor.sessionId, storageRoleOf(requested));

    for (const revokedSessionId of revoked) {
      await this.audit.append(context, {
        requestId,
        actorType: 'USER',
        actorId: actor.userId,
        action: AUDIT_ACTIONS.sessionRevoke,
        resourceType: 'session',
        resourceId: revokedSessionId,
        outcome: 'SUCCESS',
        metadata: { reason: 'SHOP_REPLACED' },
      });
    }
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: actor.userId,
      action: CLIENT_CONTEXT_AUDIT_ACTION,
      resourceType: 'session',
      resourceId: actor.sessionId,
      outcome: 'SUCCESS',
      metadata: { user_id: actor.userId, session_id: actor.sessionId, from_context: from, to_context: requested },
    });

    capture.identity = await this.identityReader.read(context, {
      userId: actor.userId,
      phoneNormalized: principal.phoneNormalized,
      app: actor.app,
      enabled: true,
      storedActiveRole: storageRoleOf(requested),
    });
    capture.expiresAtMs = actor.expiresAtMs;

    return {
      status: 200,
      replayGuard: { user_id: actor.userId, session_id: actor.sessionId, context: requested },
      payload: { context: requested },
    };
  }

  async #authorizeContextReplay(
    context: TransactionContext,
    guard: JsonObject,
    principal: AuthPrincipal,
    capture: ContextCapture,
  ): Promise<void> {
    const { user_id: userId, session_id: sessionId, context: requested } = guard;
    if (
      !isCanonicalUuid(userId) ||
      !isCanonicalUuid(sessionId) ||
      userId !== principal.userId ||
      sessionId !== principal.sessionId ||
      !isPublicContext(requested)
    ) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    const actor = await this.authority.lock(context, principal, 'update');
    await this.#requireSelectable(context, actor, requested);

    capture.identity = await this.identityReader.read(context, {
      userId: actor.userId,
      phoneNormalized: principal.phoneNormalized,
      app: actor.app,
      enabled: true,
      storedActiveRole: actor.storedActiveRole,
    });
    capture.expiresAtMs = actor.expiresAtMs;
  }

  async #requireSelectable(context: TransactionContext, actor: ClientActor, requested: PublicContext): Promise<string[]> {
    if (!contextAllowedForApp(actor.app, requested)) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    const selectable = await this.identityReader.selectableContexts(context, actor.userId);
    if (!selectable.includes(requested)) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return selectable;
  }

  async logout(
    authorization: string | string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
  ): Promise<void> {
    const token = bearerTokenFrom(authorization);
    if (token === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    const digest = digestToken(token);

    const known = await this.transactions.withTransaction((context) => this.sessions.findByDigest(context, digest));
    if (known !== undefined && known.authMethod !== 'PASSWORD' && isNativeSession(known.platform, known.app)) {
      if (!this.originPolicy.allows({ accountOrigin: known.accountOrigin, phoneNormalized: known.phoneNormalized })) {
        throw new AppError('SESSION_INVALID');
      }
      assertPlatformAllowed(this.settings, 'ANDROID');
      if (evidence === undefined) {
        throw new AppError('DEVICE_PROOF_REQUIRED');
      }
      await this.deviceProof.verifyBearerRequest(
        evidence,
        token,
        { sessionId: known.sessionId, platform: known.platform, app: known.app },
        { allowDetached: true },
      );
    }

    await this.transactions.withTransaction(async (context) => {
      const found = await this.sessions.findByDigest(context, digest);
      if (found === undefined) {
        throw new AppError('SESSION_INVALID');
      }
      if (found.platform === 'ZALO') {
        throw new AppError('ZALO_SESSION_FORBIDDEN');
      }
      if (!this.originPolicy.allows({ accountOrigin: found.accountOrigin, phoneNormalized: found.phoneNormalized })) {
        throw new AppError('SESSION_INVALID');
      }
      if (found.revoked || found.expired) {
        return;
      }

      const user = await this.users.lockById(context, found.userId);
      const session = user === undefined ? undefined : await this.sessions.lockById(context, found.sessionId);
      if (user === undefined || session === undefined || session.userId !== found.userId) {
        throw new AppError('SESSION_INVALID');
      }
      if (session.revoked) {
        return;
      }
      if (session.expiresAtMs <= (await freshClockMs(context))) {
        return;
      }

      const view = await this.sessions.readClientView(context, found.sessionId);
      if (view === undefined || !isClientApp(view.app) || !isClientPlatform(view.platform)) {
        throw new AppError('SESSION_INVALID');
      }
      assertPlatformAllowed(this.settings, view.platform);

      if (await this.sessions.revokeById(context, found.sessionId)) {
        await this.audit.append(context, {
          requestId,
          actorType: 'USER',
          actorId: found.userId,
          action: CLIENT_LOGOUT_AUDIT_ACTION,
          resourceType: 'session',
          resourceId: found.sessionId,
          outcome: 'SUCCESS',
          metadata: { user_id: found.userId, session_id: found.sessionId, client_app: view.app },
        });
      }
    });
  }
}
