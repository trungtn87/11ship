import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { ZALO_ORDERING_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError } from '../../platform/common/app-errors';
import { AuthConfig } from '../../platform/config/auth-config';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, isClientLoginOrigin, isOrdinaryClientAccount, standardAccountOriginPolicy } from '../auth/account-origin';
import { AUTH_CONFIG } from '../auth/auth-config.provider';
import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { CustomerProvisioningParticipant } from '../auth/customer-provisioning-participant';
import { PASSWORD_HASHER, PasswordHasher } from '../auth/password-hasher';
import { SessionRepository } from '../auth/session-repository';
import { UserRepository, UserRow } from '../auth/user-repository';
import { assertConsentSupported, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from '../client-auth/client-auth-policy';
import { ClientLoginLimiter, LoginAttempt, LoginAttemptOutcome } from '../client-auth/client-login-limiter';
import { ZaloLoginInput } from './zalo-auth-validation';
import { ZaloIdentityRepository } from './zalo-identity-repository';
import { ZALO_IDENTITY_PORT, ZaloIdentityPort } from './zalo-identity-port';

export const ZALO_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ZALO_MAX_ACTIVE_SESSIONS = 5;
export const ZALO_LOGIN_AUDIT_ACTION = 'zalo.auth.login.v1';
const DEFAULT_FULL_NAME = 'Khách Zalo';

export type ZaloAccountKind = 'EXISTING' | 'LINKED' | 'CREATED';

export interface ZaloLoginResult {
  readonly accessToken: string;
  readonly expiresAtMs: number;
  readonly account: ZaloAccountKind;
}

@Injectable()
export class ZaloAuthService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly settings: SystemSettingsReader,
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    private readonly provisioning: CustomerProvisioningParticipant,
    private readonly sessions: SessionRepository,
    private readonly identities: ZaloIdentityRepository,
    private readonly loginLimiter: ClientLoginLimiter,
    private readonly audit: AuditWriter,
    @Inject(ZALO_IDENTITY_PORT) private readonly port: ZaloIdentityPort,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly clientSettings: ClientAuthSettings,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy = standardAccountOriginPolicy(),
  ) {}

  async login(input: ZaloLoginInput, requestId: string, clientIp: string | undefined): Promise<ZaloLoginResult> {
    if (!(await this.settings.isEnabled(ZALO_ORDERING_ENABLED))) {
      throw new AppError('ZALO_ORDERING_DISABLED');
    }
    const idKey = this.config.zaloIdKey;
    if (idKey === undefined) {
      throw new AppError('ZALO_ORDERING_DISABLED');
    }
    await this.loginLimiter.reserveZaloLogin(clientIp);
    const zaloId = await this.port.resolveId({ accessToken: input.accessToken });
    const digest = idKey.hmacSha256Hex(JSON.stringify(['11ship.zalo-id.v1', zaloId]));

    const known = await this.transactions.withTransaction((context) => this.identities.findUserId(context, digest));
    if (known !== undefined) {
      return this.#finish(requestId, input, digest, { kind: 'known', userId: known });
    }
    const phoneNormalized = await this.port.resolvePhone({ accessToken: input.accessToken, phoneToken: input.phoneToken });
    const byPhone = await this.transactions.withTransaction((context) => this.users.findByPhone(context, 'APP_USER', phoneNormalized));
    if (byPhone === undefined) {
      await this.loginLimiter.reserveRegistration(clientIp);
      return this.#finish(requestId, input, digest, { kind: 'new', phoneNormalized });
    }
    if (input.linkPassword === undefined) {
      throw new AppError('ZALO_LINK_PASSWORD_REQUIRED');
    }
    const attempt = await this.#verifyLinkPassword(byPhone, input.linkPassword, clientIp);
    return this.#finish(requestId, input, digest, { kind: 'link', user: byPhone, attempt });
  }

  async #verifyLinkPassword(user: UserRow, password: string, clientIp: string | undefined): Promise<LoginAttempt> {
    await this.loginLimiter.reserve(user.phoneNormalized);
    const attempt = await this.loginLimiter.admit(user.phoneNormalized, clientIp);
    const settle = (outcome: LoginAttemptOutcome): Promise<boolean> => this.loginLimiter.settle(attempt, outcome);
    try {
      if (!isClientLoginOrigin(user.accountOrigin) || !this.originPolicy.allows(user)) {
        await this.hasher.verifyAgainstDummy(password);
        throw new AppError('INVALID_CREDENTIALS');
      }
      if (!(await this.hasher.verify(user.passwordHash, password))) {
        throw new AppError('INVALID_CREDENTIALS');
      }
    } catch (error) {
      const wrong = error instanceof AppError && error.code === 'INVALID_CREDENTIALS';
      const held = await settle(wrong ? 'FAILURE' : 'ABORTED');
      if (wrong && !held) {
        throw new AppError('LOGIN_RATE_LIMITED');
      }
      throw error;
    }
    if (!(await settle('SUCCESS'))) {
      throw new AppError('LOGIN_RATE_LIMITED');
    }
    return attempt;
  }

  async #finish(
    requestId: string,
    input: ZaloLoginInput,
    digest: string,
    plan:
      | { kind: 'known'; userId: string }
      | { kind: 'link'; user: UserRow; attempt: LoginAttempt }
      | { kind: 'new'; phoneNormalized: string },
  ): Promise<ZaloLoginResult> {
    const consent = plan.kind === 'new' ? this.#requireConsent(input) : undefined;
    const passwordHash = plan.kind === 'new' ? await this.hasher.hash(randomBytes(32).toString('base64url')) : undefined;
    return this.transactions.withTransaction(async (context) => {
      if (!(await this.settings.isEnabledIn(context, ZALO_ORDERING_ENABLED))) {
        throw new AppError('ZALO_ORDERING_DISABLED');
      }
      let userId: string;
      let account: ZaloAccountKind = 'EXISTING';
      if (plan.kind === 'new') {
        userId = randomUUID();
        const created = await this.users.insertZaloRegistered(context, { userId, phoneNormalized: plan.phoneNormalized, passwordHash: passwordHash ?? '' });
        if (!created) {
          throw new AppError('ZALO_LINK_CONFLICT');
        }
        const provisioned = await this.provisioning.provision(
          context,
          userId,
          { termsVersion: consent?.termsVersion ?? '', privacyVersion: consent?.privacyVersion ?? '', clientApp: 'FOOD' },
          { initialFullName: input.fullName ?? DEFAULT_FULL_NAME },
        );
        if (!provisioned.roleGranted || !provisioned.profileCreated || !provisioned.consentRecorded) {
          throw new AppError('ZALO_LINK_CONFLICT');
        }
        account = 'CREATED';
      } else if (plan.kind === 'link') {
        userId = plan.user.userId;
        const locked = await this.users.lockById(context, userId);
        if (locked === undefined || locked.passwordHash !== plan.user.passwordHash || !this.originPolicy.allows(locked)) {
          throw new AppError('INVALID_CREDENTIALS');
        }
        account = 'LINKED';
      } else {
        userId = plan.userId;
        const locked = await this.users.lockById(context, userId);
        if (locked === undefined || !isClientLoginOrigin(locked.accountOrigin) || !this.originPolicy.allows(locked)) {
          throw new AppError('INVALID_CREDENTIALS');
        }
      }
      await this.#assertCustomerEligible(context, userId);
      if (plan.kind === 'link') {
        await this.loginLimiter.assertUnlocked(context, plan.attempt);
      }
      if (plan.kind !== 'known') {
        const inserted = await this.identities.insertIfAbsent(context, digest, userId);
        if (!inserted && (await this.identities.findUserId(context, digest)) !== userId) {
          throw new AppError('ZALO_LINK_CONFLICT');
        }
      } else if ((await this.identities.findUserId(context, digest)) !== userId) {
        throw new AppError('ZALO_LINK_CONFLICT');
      }
      await this.identities.revokeDeviceSessions(context, userId, input.deviceId);
      await this.identities.revokeOldestBeyond(context, userId, ZALO_MAX_ACTIVE_SESSIONS - 1);
      const session = await this.sessions.create(context, {
        userId,
        device: { deviceId: input.deviceId, platform: 'ZALO', app: 'FOOD' },
        ttlSeconds: ZALO_SESSION_TTL_SECONDS,
        authMethod: 'ZALO_MINIAPP',
        activeRole: CUSTOMER_ROLE,
      });
      await this.audit.append(context, {
        requestId,
        actorType: 'USER',
        actorId: userId,
        action: ZALO_LOGIN_AUDIT_ACTION,
        resourceType: 'user',
        resourceId: userId,
        outcome: 'SUCCESS',
        metadata: { user_id: userId, session_id: session.sessionId, account },
      });
      return { accessToken: session.accessToken, expiresAtMs: session.expiresAtMs, account };
    });
  }

  #requireConsent(input: ZaloLoginInput): { termsVersion: string; privacyVersion: string } {
    if (input.consent === undefined) {
      throw new AppError('CONSENT_VERSION_UNSUPPORTED');
    }
    return assertConsentSupported(this.clientSettings, input.consent);
  }

  async #assertCustomerEligible(context: TransactionContext, userId: string): Promise<void> {
    const user = await this.users.findById(context, userId);
    if (user === undefined || user.status !== 'ACTIVE') {
      throw new AppError('ACCOUNT_DISABLED');
    }
    const eligibility = await this.customers.lockEligibility(context, userId);
    if (eligibility === undefined || !isOrdinaryClientAccount(eligibility)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (!(await this.users.hasRole(context, userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
  }
}
