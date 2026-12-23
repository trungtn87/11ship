import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { RoleGrantParticipant } from '../auth/role-grant-participant';
import { WalletService } from '../../finance/wallet/wallet-service';
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, standardAccountOriginPolicy } from '../auth/account-origin';
import { CUSTOMER_ROLE, REGISTER_PURPOSE } from '../auth/auth-constants';
import { AUTH_CONFIG } from '../auth/auth-config.provider';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { CustomerProvisioningParticipant } from '../auth/customer-provisioning-participant';
import { PASSWORD_HASHER, PasswordHasher } from '../auth/password-hasher';
import { ProofRepository } from '../auth/proof-repository';
import { SessionRepository } from '../auth/session-repository';
import { digestToken, parseCanonicalToken } from '../auth/tokens';
import { UserRepository } from '../auth/user-repository';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { OTP_REGISTRATION_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { AuthConfig } from '../../platform/config/auth-config';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { parseIdempotencyKey } from '../../platform/idempotency/idempotency-key';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { isOrdinaryClientAccount } from '../auth/account-origin';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  CLIENT_REGISTER_AUDIT_ACTION,
  CLIENT_REGISTER_OPERATION_ID,
  CLIENT_REGISTER_SCOPE_TYPE,
  CLIENT_REGISTER_UNVERIFIED_AUDIT_ACTION,
  CLIENT_REGISTER_UNVERIFIED_OPERATION_ID,
  CLIENT_REGISTER_UNVERIFIED_SCOPE_TYPE,
  CLIENT_REGISTER_UNVERIFIED_TEST_AUDIT_ACTION,
  CLIENT_REGISTER_UNVERIFIED_TEST_OPERATION_ID,
  CLIENT_REGISTER_UNVERIFIED_TEST_SCOPE_TYPE,
  CLIENT_USER_REGISTERED_EVENT_SCHEMA_VERSION,
  CLIENT_USER_REGISTERED_EVENT_TYPE,
  isPasswordMobilePlatform,
} from './client-auth-constants';
import {
  assertConsentSupported,
  assertDeviceAllowed,
  CLIENT_AUTH_SETTINGS,
  ClientAuthSettings,
  webRequiresProof,
} from './client-auth-policy';
import { ClientRegisterInput, ClientUnverifiedRegisterInput } from './client-auth-validation';
import { IdentityCapture, requireIdentity, responseOf, storedResultOf } from './client-auth-result';
import { ClientIdentityReader } from './client-identity-reader';
import { BindingInfo, ClientDeviceBindingParticipant } from '../client-device/client-device-binding-participant';
import {
  ClientDeviceProofService,
  NativeAuthProof,
  NativeRequestEvidence,
} from '../client-device/client-device-proof-service';
import { ClientLoginLimiter } from './client-login-limiter';

export interface ClientRegisterOutcome {
  readonly binding?: BindingInfo;
  readonly status: number;
  readonly payload: JsonObject;
  readonly replayed: boolean;
}

@Injectable()
export class ClientRegistrationService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly proofs: ProofRepository,
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    private readonly sessions: SessionRepository,
    private readonly customer: CustomerProvisioningParticipant,
    private readonly identityReader: ClientIdentityReader,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly deviceProof: ClientDeviceProofService,
    private readonly deviceBinding: ClientDeviceBindingParticipant,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
    private readonly limiter: ClientLoginLimiter,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy = standardAccountOriginPolicy(),
    @Optional() private readonly systemSettings?: SystemSettingsReader,
    @Optional() private readonly drivers?: DriverRepository,
    @Optional() private readonly roleGrants?: RoleGrantParticipant,
    @Optional() private readonly wallets?: WalletService,
  ) {}

  async currentMode(): Promise<'DISABLED_TEST' | 'REQUIRED' | 'NOT_REQUIRED'> {
    if (this.settings.phoneVerificationMode === 'DISABLED_TEST') {
      return 'DISABLED_TEST';
    }
    if (this.systemSettings === undefined) {
      return 'REQUIRED';
    }
    return (await this.systemSettings.registrationOtpRequired()) ? 'REQUIRED' : 'NOT_REQUIRED';
  }

  async register(
    input: ClientRegisterInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
  ): Promise<ClientRegisterOutcome> {
    assertDeviceAllowed(this.settings, input.device);
    parseIdempotencyKey(idempotencyKey);
    const nativeProof: NativeAuthProof | undefined =
      input.device.platform === 'ANDROID' ? await this.#nativeProof(evidence, input.device.app, idempotencyKey) : undefined;

    const token = parseCanonicalToken(input.verificationToken);
    if (token === undefined) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }
    const tokenDigest = digestToken(token);
    const proofId = await this.transactions.withTransaction((context) => this.proofs.findIdByDigest(context, tokenDigest));
    if (proofId === undefined) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }

    const passwordHash = await this.hasher.hash(input.password);

    const capture: IdentityCapture = { identity: undefined };

    const outcome = await this.executor.execute(
      {
        scopeType: CLIENT_REGISTER_SCOPE_TYPE,
        scopeId: proofId,
        operationId: CLIENT_REGISTER_OPERATION_ID,
        idempotencyKey,
        logicalRequest: {
          phone_normalized: input.phoneNormalized,
          full_name: input.fullName,
          password: input.password,
          verification_token: token,
          device: {
            device_id: input.device.deviceId,
            platform: input.device.platform,
            app: input.device.app,
          },
          consent: {
            terms_version: input.consent.termsVersion,
            privacy_version: input.consent.privacyVersion,
          },
        },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            await this.#authorizeReplay(context, guard, input, capture, nativeProof);
            return true;
          },
        },
      },
      (context) => this.#registerNew(context, { input, proofId, passwordHash, requestId, nativeProof }, capture),
    );

    const stored = storedResultOf(outcome.payload);
    return {
      status: outcome.status,
      payload: responseOf(requireIdentity(capture), stored),
      replayed: outcome.replayed,
      ...(capture.binding === undefined ? {} : { binding: capture.binding }),
    };
  }

  async registerUnverifiedTest(
    input: ClientUnverifiedRegisterInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
  ): Promise<ClientRegisterOutcome> {
    if (this.settings.phoneVerificationMode !== 'DISABLED_TEST' || !this.originPolicy.unverifiedTestMode) {
      throw new AppError('AUTH_REGISTRATION_UNAVAILABLE');
    }
    return this.#registerWithoutProof(TEST_VARIANT, input, idempotencyKey, requestId, evidence);
  }

  async registerUnverified(
    input: ClientUnverifiedRegisterInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
    clientIp?: string,
  ): Promise<ClientRegisterOutcome> {
    if (this.settings.phoneVerificationMode === 'DISABLED_TEST' || this.systemSettings === undefined) {
      throw new AppError('AUTH_REGISTRATION_UNAVAILABLE');
    }
    if (input.device.platform === 'WEB' && webRequiresProof(this.settings)) {
      throw new AppError('PHONE_VERIFICATION_REQUIRED');
    }
    if (await this.systemSettings.registrationOtpRequired()) {
      throw new AppError('PHONE_VERIFICATION_REQUIRED');
    }
    await this.limiter.reserveRegistration(clientIp);
    return this.#registerWithoutProof(SETTING_VARIANT, input, idempotencyKey, requestId, evidence);
  }

  requiresWebProof(): boolean {
    return webRequiresProof(this.settings);
  }

  async #registerWithoutProof(
    variant: NoProofVariant,
    input: ClientUnverifiedRegisterInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    evidence?: NativeRequestEvidence,
  ): Promise<ClientRegisterOutcome> {
    assertDeviceAllowed(this.settings, input.device);
    parseIdempotencyKey(idempotencyKey);
    const proof: NativeAuthProof | undefined =
      input.device.platform === 'ANDROID' ? await this.#nativeProof(evidence, input.device.app, idempotencyKey) : undefined;

    const passwordHash = await this.hasher.hash(input.password);
    const capture: IdentityCapture = { identity: undefined };

    const outcome = await this.executor.execute(
      {
        scopeType: variant.scopeType,
        scopeId: noProofScopeId(variant.scopeNamespace, input.phoneNormalized),
        operationId: variant.operationId,
        idempotencyKey,
        logicalRequest: {
          mode: variant.mode,
          phone_normalized: input.phoneNormalized,
          full_name: input.fullName,
          password: input.password,
          device: {
            device_id: input.device.deviceId,
            platform: input.device.platform,
            app: input.device.app,
          },
          consent: {
            terms_version: input.consent.termsVersion,
            privacy_version: input.consent.privacyVersion,
          },
        },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            await this.#authorizeNoProofReplay(variant, context, guard, input, capture, proof);
            return true;
          },
        },
      },
      (context) => this.#registerNoProofNew(variant, context, { input, passwordHash, requestId, proof }, capture),
    );

    const stored = storedResultOf(outcome.payload);
    return {
      status: outcome.status,
      payload: responseOf(requireIdentity(capture), stored),
      replayed: outcome.replayed,
      ...(capture.binding === undefined ? {} : { binding: capture.binding }),
    };
  }

  async #phoneTakenError(context: TransactionContext, phoneNormalized: string): Promise<AppError> {
    const existing = await this.users.findByPhone(context, 'APP_USER', phoneNormalized);
    return existing?.status === 'DISABLED' && existing.lockReason === 'DELETE_REQUEST'
      ? new AppError('ACCOUNT_RECOVERY_AVAILABLE')
      : new AppError('PHONE_ALREADY_REGISTERED');
  }

  async #nativeProof(
    evidence: NativeRequestEvidence | undefined,
    app: 'FOOD' | 'SHIP',
    idempotencyKey: string | readonly string[] | undefined,
  ): Promise<NativeAuthProof | undefined> {
    if (evidence?.headers['x-device-registration'] === undefined) {
      return undefined;
    }
    return this.deviceProof.verifyAuthRequest(evidence, app, idempotencyKey);
  }

  async #registerNew(
    context: TransactionContext,
    args: { input: ClientRegisterInput; proofId: string; passwordHash: string; requestId: string; nativeProof: NativeAuthProof | undefined },
    capture: IdentityCapture,
  ) {
    const { input, proofId, passwordHash, requestId, nativeProof } = args;

    const proof = await this.proofs.lockForRegister(context, proofId);
    if (proof === undefined) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }
    const nowMs = await freshClockMs(context);
    if (proof.purpose !== REGISTER_PURPOSE) {
      throw new AppError('VERIFICATION_PURPOSE_MISMATCH');
    }
    if (proof.phoneNormalized !== input.phoneNormalized) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }
    if (proof.consumed) {
      throw new AppError('VERIFICATION_PROOF_USED');
    }
    if (proof.expiresAtMs <= nowMs) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }
    if (proof.invalidated) {
      throw new AppError('VERIFICATION_PROOF_INVALID');
    }

    const consent = assertConsentSupported(this.settings, input.consent);

    const userId = randomUUID();
    const created = await this.users.insertRegistered(context, {
      userId,
      phoneNormalized: input.phoneNormalized,
      passwordHash,
      proofId,
    });
    if (!created) {
      throw await this.#phoneTakenError(context, input.phoneNormalized);
    }
    await this.proofs.consume(context, proofId);

    const provisioned = await this.customer.provision(
      context,
      userId,
      { termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion, clientApp: input.device.app },
      { initialFullName: input.fullName },
    );
    if (!provisioned.roleGranted || !provisioned.profileCreated || !provisioned.consentRecorded) {
      throw new TechnicalError('internal', 'A new customer was not fully provisioned');
    }
    if (input.device.app === 'SHIP') {
      if (!this.drivers || !this.roleGrants || !this.wallets) throw new TechnicalError('internal', 'Shipper provisioning unavailable');
      const driverId = randomUUID();
      if (!(await this.drivers.insertPending(context, { driverId, userId, fullName: input.fullName, plateNumber: null }))) throw new TechnicalError('internal', 'Shipper already exists');
      await this.roleGrants.grant(context, userId, 'DRIVER');
      await this.wallets.ensureZeroWallet(context, driverId);
    }

    const plan =
      nativeProof === undefined ? undefined : await this.deviceBinding.prepare(context, { userId, app: input.device.app, proof: nativeProof });

    const session = await this.sessions.create(context, {
      userId,
      device: { deviceId: input.device.deviceId, platform: input.device.platform, app: input.device.app },
      ttlSeconds: this.config.sessionTtlSeconds,
      ...(nativeProof === undefined && isPasswordMobilePlatform(input.device.platform) ? { authMethod: 'PASSWORD' as const } : {}),
      activeRole: input.device.app === 'SHIP' ? 'DRIVER' : CUSTOMER_ROLE,
    });
    if (plan !== undefined) {
      capture.binding = await this.deviceBinding.finish(context, plan, { userId, sessionId: session.sessionId });
    }

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: CLIENT_REGISTER_AUDIT_ACTION,
      resourceType: 'user',
      resourceId: userId,
      resourceVersion: 1,
      outcome: 'SUCCESS',
      metadata: { session_id: session.sessionId, client_app: input.device.app },
    });
    await this.outbox.append(context, {
      eventType: CLIENT_USER_REGISTERED_EVENT_TYPE,
      eventSchemaVersion: CLIENT_USER_REGISTERED_EVENT_SCHEMA_VERSION,
      resourceType: 'user',
      resourceId: userId,
      resourceVersion: 1,
      payload: {
        user_id: userId,
        client_app: input.device.app,
        granted_role: CUSTOMER_ROLE,
        terms_version: consent.termsVersion,
        privacy_version: consent.privacyVersion,
      },
    });

    capture.identity = await this.identityReader.read(context, {
      userId,
      phoneNormalized: input.phoneNormalized,
      app: input.device.app,
      enabled: true,
      storedActiveRole: input.device.app === 'SHIP' ? 'DRIVER' : CUSTOMER_ROLE,
    });

    return {
      status: 201,
      replayGuard: { proof_id: proofId, user_id: userId, session_id: session.sessionId },
      payload: { access_token: session.accessToken, expires_at: new Date(session.expiresAtMs).toISOString() },
    };
  }

  async #authorizeReplay(
    context: TransactionContext,
    guard: JsonObject,
    input: ClientRegisterInput,
    capture: IdentityCapture,
    nativeProof: NativeAuthProof | undefined,
  ): Promise<void> {
    const { proof_id: proofId, user_id: userId, session_id: sessionId } = guard;
    if (!isCanonicalUuid(proofId) || !isCanonicalUuid(userId) || !isCanonicalUuid(sessionId)) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }

    const proof = await this.proofs.lockForReplay(context, proofId);
    if (proof === undefined || proof.invalidated) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    const user = await this.users.lockById(context, userId);
    if (
      user === undefined ||
      user.status !== 'ACTIVE' ||
      user.accountOrigin !== 'PHONE_VERIFIED' ||
      !this.originPolicy.allows({ accountOrigin: user.accountOrigin, phoneNormalized: user.phoneNormalized })
    ) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }
    const eligibility = await this.customers.lockEligibility(context, userId);
    if (
      eligibility === undefined ||
      eligibility.accountOrigin !== 'PHONE_VERIFIED' ||
      !eligibility.phoneVerified ||
      eligibility.hasAdminMembership
    ) {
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
    if (nativeProof !== undefined) {
      capture.binding = await this.deviceBinding.assertReplayable(context, { sessionId, proof: nativeProof });
    } else if (isPasswordMobilePlatform(input.device.platform) && (await this.sessions.readClientView(context, sessionId))?.authMethod !== 'PASSWORD') {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
    }

    capture.identity = await this.identityReader.read(context, {
      userId,
      phoneNormalized: user.phoneNormalized,
      app: input.device.app,
      enabled: true,
      storedActiveRole: session.activeRole,
    });
  }
  async #registerNoProofNew(
    variant: NoProofVariant,
    context: TransactionContext,
    args: { input: ClientUnverifiedRegisterInput; passwordHash: string; requestId: string; proof: NativeAuthProof | undefined },
    capture: IdentityCapture,
  ) {
    const { input, passwordHash, requestId, proof } = args;

    if (variant.mode === 'OTP_OFF' && this.systemSettings !== undefined && (await this.systemSettings.isEnabledIn(context, OTP_REGISTRATION_ENABLED))) {
      throw new AppError('PHONE_VERIFICATION_REQUIRED');
    }

    const consent = assertConsentSupported(this.settings, input.consent);

    const userId = randomUUID();
    const insert = variant.origin === 'PHONE_UNVERIFIED' ? this.users.insertPhoneUnverified : this.users.insertUnverifiedTest;
    const created = await insert.call(this.users, context, {
      userId,
      phoneNormalized: input.phoneNormalized,
      passwordHash,
    });
    if (!created) {
      throw await this.#phoneTakenError(context, input.phoneNormalized);
    }

    const provisioned = await this.customer.provision(
      context,
      userId,
      { termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion, clientApp: input.device.app },
      { initialFullName: input.fullName },
    );
    if (!provisioned.roleGranted || !provisioned.profileCreated || !provisioned.consentRecorded) {
      throw new TechnicalError('internal', 'A new customer was not fully provisioned');
    }
    if (input.device.app === 'SHIP') {
      if (!this.drivers || !this.roleGrants || !this.wallets) throw new TechnicalError('internal', 'Shipper provisioning unavailable');
      const driverId = randomUUID();
      if (!(await this.drivers.insertPending(context, { driverId, userId, fullName: input.fullName, plateNumber: null }))) throw new TechnicalError('internal', 'Shipper already exists');
      await this.roleGrants.grant(context, userId, 'DRIVER');
      await this.wallets.ensureZeroWallet(context, driverId);
    }

    const plan =
      proof === undefined
        ? undefined
        : await this.deviceBinding.prepare(context, { userId, app: input.device.app, proof });

    const session = await this.sessions.create(context, {
      userId,
      device: { deviceId: input.device.deviceId, platform: input.device.platform, app: input.device.app },
      ttlSeconds: this.config.sessionTtlSeconds,
      ...(proof === undefined && isPasswordMobilePlatform(input.device.platform) ? { authMethod: 'PASSWORD' as const } : {}),
      activeRole: input.device.app === 'SHIP' ? 'DRIVER' : CUSTOMER_ROLE,
    });
    if (plan !== undefined) {
      capture.binding = await this.deviceBinding.finish(context, plan, { userId, sessionId: session.sessionId });
    }

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: variant.auditAction,
      resourceType: 'user',
      resourceId: userId,
      resourceVersion: 1,
      outcome: 'SUCCESS',
      metadata: { session_id: session.sessionId, client_app: input.device.app },
    });
    await this.outbox.append(context, {
      eventType: CLIENT_USER_REGISTERED_EVENT_TYPE,
      eventSchemaVersion: CLIENT_USER_REGISTERED_EVENT_SCHEMA_VERSION,
      resourceType: 'user',
      resourceId: userId,
      resourceVersion: 1,
      payload: {
        user_id: userId,
        client_app: input.device.app,
        granted_role: CUSTOMER_ROLE,
        terms_version: consent.termsVersion,
        privacy_version: consent.privacyVersion,
      },
    });

    capture.identity = await this.identityReader.read(context, {
      userId,
      phoneNormalized: input.phoneNormalized,
      app: input.device.app,
      enabled: true,
      storedActiveRole: input.device.app === 'SHIP' ? 'DRIVER' : CUSTOMER_ROLE,
    });

    return {
      status: 201,
      replayGuard: { user_id: userId, session_id: session.sessionId },
      payload: { access_token: session.accessToken, expires_at: new Date(session.expiresAtMs).toISOString() },
    };
  }

  async #authorizeNoProofReplay(
    variant: NoProofVariant,
    context: TransactionContext,
    guard: JsonObject,
    input: ClientUnverifiedRegisterInput,
    capture: IdentityCapture,
    proof: NativeAuthProof | undefined,
  ): Promise<void> {
    const { user_id: userId, session_id: sessionId } = guard;
    if (!isCanonicalUuid(userId) || !isCanonicalUuid(sessionId)) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }

    const user = await this.users.lockById(context, userId);
    if (
      user === undefined ||
      user.status !== 'ACTIVE' ||
      user.accountOrigin !== variant.origin ||
      !this.originPolicy.allows({ accountOrigin: user.accountOrigin, phoneNormalized: user.phoneNormalized })
    ) {
      throw new AppError('AUTH_RESULT_NOT_REPLAYABLE');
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

    capture.identity = await this.identityReader.read(context, {
      userId,
      phoneNormalized: user.phoneNormalized,
      app: input.device.app,
      enabled: true,
      storedActiveRole: session.activeRole,
    });
  }
}

interface NoProofVariant {
  readonly mode: 'DISABLED_TEST' | 'OTP_OFF';
  readonly origin: 'TEST_UNVERIFIED' | 'PHONE_UNVERIFIED';
  readonly scopeType: string;
  readonly operationId: string;
  readonly auditAction: string;
  readonly scopeNamespace: string;
}

const TEST_VARIANT: NoProofVariant = {
  mode: 'DISABLED_TEST',
  origin: 'TEST_UNVERIFIED',
  scopeType: CLIENT_REGISTER_UNVERIFIED_TEST_SCOPE_TYPE,
  operationId: CLIENT_REGISTER_UNVERIFIED_TEST_OPERATION_ID,
  auditAction: CLIENT_REGISTER_UNVERIFIED_TEST_AUDIT_ACTION,
  scopeNamespace: 'client.auth.register.unverified_test.phone.v1',
};

const SETTING_VARIANT: NoProofVariant = {
  mode: 'OTP_OFF',
  origin: 'PHONE_UNVERIFIED',
  scopeType: CLIENT_REGISTER_UNVERIFIED_SCOPE_TYPE,
  operationId: CLIENT_REGISTER_UNVERIFIED_OPERATION_ID,
  auditAction: CLIENT_REGISTER_UNVERIFIED_AUDIT_ACTION,
  scopeNamespace: 'client.auth.register.unverified.phone.v1',
};

function noProofScopeId(namespace: string, phoneNormalized: string): string {
  return createHash('sha256').update(`${namespace}\u0000${phoneNormalized}`, 'utf8').digest('hex');
}

export function unverifiedTestScopeId(phoneNormalized: string): string {
  return createHash('sha256')
    .update(`client.auth.register.unverified_test.phone.v1\u0000${phoneNormalized}`, 'utf8')
    .digest('hex');
}
