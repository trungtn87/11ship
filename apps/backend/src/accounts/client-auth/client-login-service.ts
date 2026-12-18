import { ClientLoginLimiter, LoginAttempt } from './client-login-limiter';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { StandaloneAuditRecorder } from '../../platform/audit/standalone-audit-recorder';
import {
  ACCOUNT_ORIGIN_POLICY,
  AccountOriginPolicy,
  isClientLoginOrigin,
  isOrdinaryClientAccount,
  standardAccountOriginPolicy,
} from '../auth/account-origin';
import { AUTH_CONFIG } from '../auth/auth-config.provider';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { PASSWORD_HASHER, PasswordHasher } from '../auth/password-hasher';
import { SessionRepository } from '../auth/session-repository';
import { UserRepository, UserRow } from '../auth/user-repository';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { AuthConfig } from '../../platform/config/auth-config';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { parseIdempotencyKey } from '../../platform/idempotency/idempotency-key';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  CLIENT_LOGIN_AUDIT_ACTION,
  CLIENT_LOGIN_OPERATION_ID,
  CLIENT_LOGIN_SCOPE_TYPE,
  isPasswordMobilePlatform,
} from './client-auth-constants';
import { assertDeviceAllowed, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from './client-auth-policy';
import { IdentityCapture, requireIdentity, responseOf, storedResultOf } from './client-auth-result';
import { ClientLoginInput } from './client-auth-validation';
import { defaultContextFor, PublicContext, storageRoleOf } from './client-context';
import { ClientIdentityReader } from './client-identity-reader';
import { BindingInfo, ClientDeviceBindingParticipant } from '../client-device/client-device-binding-participant';
import { ClientDeviceProofService, NativeAuthProof, NativeRequestEvidence } from '../client-device/client-device-proof-service';

export interface ClientLoginOutcome {
  readonly binding?: BindingInfo;
  readonly status: number;
  readonly payload: JsonObject;
  readonly replayed: boolean;
}

@Injectable()
export class ClientLoginService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly loginLimiter: ClientLoginLimiter,
    private readonly executor: IdempotencyExecutor,
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    private readonly sessions: SessionRepository,
    private readonly identityReader: ClientIdentityReader,
    private readonly audit: AuditWriter,
    private readonly recorder: StandaloneAuditRecorder,
    private readonly deviceProof: ClientDeviceProofService,
    private readonly deviceBinding: ClientDeviceBindingParticipant,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy = standardAccountOriginPolicy(),
  ) {}

  async login(
    input: ClientLoginInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
    clientIp?: string,
  ): Promise<ClientLoginOutcome> {
    assertDeviceAllowed(this.settings, input.device);
    parseIdempotencyKey(idempotencyKey);
    await this.loginLimiter.reserve(input.phoneNormalized);
    const attempt = await this.loginLimiter.admit(input.phoneNormalized, clientIp);
    let proof: NativeAuthProof | undefined;
    let user: UserRow;
    try {
      if (input.device.platform === 'ANDROID' && evidence?.headers['x-device-registration'] !== undefined) {
        if (evidence === undefined) {
          throw new AppError('DEVICE_PROOF_REQUIRED');
        }
        proof = await this.deviceProof.verifyAuthRequest(evidence, input.device.app, idempotencyKey);
      }
      user = await this.#verifiedUser(input);
    } catch (error) {
      const wrongPassword = error instanceof AppError && error.code === 'INVALID_CREDENTIALS';
      const held = await this.loginLimiter.settle(attempt, wrongPassword ? 'FAILURE' : 'ABORTED');
      if (wrongPassword && !held) {
        throw new AppError('LOGIN_RATE_LIMITED');
      }
      throw error;
    }
    if (!(await this.loginLimiter.settle(attempt, 'SUCCESS'))) {
      throw new AppError('LOGIN_RATE_LIMITED');
    }

    const capture: IdentityCapture = { identity: undefined };
    const denied: { disabledUserId: string | undefined } = { disabledUserId: undefined };

    let outcome: IdempotentOutcome;
    try {
      outcome = await this.executor.execute(
        {
          scopeType: CLIENT_LOGIN_SCOPE_TYPE,
          scopeId: user.userId,
          operationId: CLIENT_LOGIN_OPERATION_ID,
          idempotencyKey,
          logicalRequest: {
            phone_normalized: input.phoneNormalized,
            password: input.password,
            device: {
              device_id: input.device.deviceId,
              platform: input.device.platform,
              app: input.device.app,
            },
          },
          replay: {
            kind: 'sensitive',
            authorize: async (context, guard) => {
              await this.#authorizeReplay(context, guard, input, user.passwordHash, capture, proof, attempt);
              return true;
            },
          },
        },
        (context) => this.#loginNew(context, { input, user, requestId, proof, attempt }, capture, denied),
      );
    } catch (error) {
      if (denied.disabledUserId !== undefined && error instanceof AppError && error.code === 'ACCOUNT_DISABLED') {
        await this.recorder.recordBestEffort({
          requestId,
          actorType: 'USER',
          actorId: denied.disabledUserId,
          action: CLIENT_LOGIN_AUDIT_ACTION,
          resourceType: 'user',
          resourceId: denied.disabledUserId,
          outcome: 'DENIED',
          reasonCode: 'ACCOUNT_DISABLED',
        });
      }
      throw error;
    }

    const stored = storedResultOf(outcome.payload);
    return {
      status: outcome.status,
      payload: responseOf(requireIdentity(capture), stored),
      replayed: outcome.replayed,
      ...(capture.binding === undefined ? {} : { binding: capture.binding }),
    };
  }

  async #verifiedUser(input: ClientLoginInput): Promise<UserRow> {
    const user = await this.transactions.withTransaction((context) =>
      this.users.findByPhone(context, 'APP_USER', input.phoneNormalized),
    );
    if (user === undefined || !isClientLoginOrigin(user.accountOrigin)) {
      await this.hasher.verifyAgainstDummy(input.password);
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (!(await this.hasher.verify(user.passwordHash, input.password))) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (!this.originPolicy.allows(user)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    return user;
  }

  async #loginNew(
    context: TransactionContext,
    args: { input: ClientLoginInput; user: UserRow; requestId: string; proof: NativeAuthProof | undefined; attempt: LoginAttempt },
    capture: IdentityCapture,
    denied: { disabledUserId: string | undefined },
  ) {
    const { input, user, requestId, proof, attempt } = args;

    const locked = await this.users.lockById(context, user.userId);
    if (locked === undefined || locked.passwordHash !== user.passwordHash || !this.originPolicy.allows(locked)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    const eligibility = await this.customers.lockEligibility(context, user.userId);
    if (eligibility === undefined || !isOrdinaryClientAccount(eligibility)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    let limited = false;
    if (locked.status !== 'ACTIVE') {
      if (input.device.app !== 'SHIP' || !(await this.users.hasRole(context, locked.userId, 'DRIVER'))) {
        denied.disabledUserId = locked.userId;
        throw new AppError('ACCOUNT_DISABLED');
      }
      limited = true;
    }

    const selectable = limited ? [] : await this.identityReader.selectableContexts(context, locked.userId);
    const chosen: PublicContext | null = limited ? 'DRIVER' : defaultContextFor(input.device.app, selectable);

    if (proof !== undefined) {
      await this.sessions.revokePasswordSessionsForUser(context, locked.userId, input.device.app);
    }
    const plan =
      proof === undefined ? undefined : await this.deviceBinding.prepare(context, { userId: locked.userId, app: input.device.app, proof });

    if (proof === undefined && isPasswordMobilePlatform(input.device.platform)) {
      await this.sessions.revokeForUserApp(context, locked.userId, input.device.app);
    }

    await this.loginLimiter.assertUnlocked(context, attempt);
    const session = await this.sessions.create(context, {
      userId: locked.userId,
      device: { deviceId: input.device.deviceId, platform: input.device.platform, app: input.device.app },
      ttlSeconds: this.config.sessionTtlSeconds,
      ...(proof === undefined && isPasswordMobilePlatform(input.device.platform) ? { authMethod: 'PASSWORD' as const } : {}),
      ...(chosen === null ? {} : { activeRole: storageRoleOf(chosen) }),
    });

    if (plan !== undefined) {
      capture.binding = await this.deviceBinding.finish(context, plan, { userId: locked.userId, sessionId: session.sessionId });
    }

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: locked.userId,
      action: CLIENT_LOGIN_AUDIT_ACTION,
      resourceType: 'user',
      resourceId: locked.userId,
      outcome: 'SUCCESS',
      metadata: {
        user_id: locked.userId,
        session_id: session.sessionId,
        client_app: input.device.app,
        binding_id: plan?.bindingId ?? null,
      },
    });

    capture.identity = await this.identityReader.read(context, {
      userId: locked.userId,
      phoneNormalized: locked.phoneNormalized,
      app: input.device.app,
      enabled: !limited,
      storedActiveRole: chosen === null ? null : storageRoleOf(chosen),
      limited,
    });

    return {
      status: 200,
      replayGuard: { user_id: locked.userId, session_id: session.sessionId },
      payload: { access_token: session.accessToken, expires_at: new Date(session.expiresAtMs).toISOString() },
    };
  }

  async #authorizeReplay(
    context: TransactionContext,
    guard: JsonObject,
    input: ClientLoginInput,
    verifiedPasswordHash: string,
    capture: IdentityCapture,
    proof: NativeAuthProof | undefined,
    attempt: LoginAttempt,
  ): Promise<void> {
    const { user_id: userId, session_id: sessionId } = guard;
    if (!isCanonicalUuid(userId) || !isCanonicalUuid(sessionId)) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }

    const user = await this.users.lockById(context, userId);
    if (
      user === undefined ||
      !isClientLoginOrigin(user.accountOrigin) ||
      !this.originPolicy.allows({ accountOrigin: user.accountOrigin, phoneNormalized: user.phoneNormalized })
    ) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    const limited = user.status !== 'ACTIVE';
    if (limited && (input.device.app !== 'SHIP' || !(await this.users.hasRole(context, userId, 'DRIVER')))) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    if (user.passwordHash !== verifiedPasswordHash) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    const eligibility = await this.customers.lockEligibility(context, userId);
    if (eligibility === undefined || !isOrdinaryClientAccount(eligibility)) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    const session = await this.sessions.lockById(context, sessionId);
    if (session === undefined || session.userId !== userId || session.revoked) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    const nowMs = await freshClockMs(context);
    if (session.expiresAtMs <= nowMs) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    if (proof !== undefined) {
      capture.binding = await this.deviceBinding.assertReplayable(context, { sessionId, proof });
    } else if (isPasswordMobilePlatform(input.device.platform) && (await this.sessions.readClientView(context, sessionId))?.authMethod !== 'PASSWORD') {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }

    await this.loginLimiter.assertUnlocked(context, attempt);
    capture.identity = await this.identityReader.read(context, {
      userId,
      phoneNormalized: user.phoneNormalized,
      app: input.device.app,
      enabled: !limited,
      storedActiveRole: session.activeRole,
      limited,
    });
  }
}
