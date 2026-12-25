import { BusinessPushConfig, parseBusinessPushConfig } from './business-push-config';
import { BusinessDiscordConfig, parseBusinessDiscordConfig } from './business-discord-config';
import { AccountDeletionConfig, parseAccountDeletion } from './account-deletion-config';
import { M14RoutingConfig, parseM14Routing } from './m14-routing-config';
import { parseFeeSwitch, SHIPPER_FEE_ENABLED_ENV, SHOP_FEE_ENABLED_ENV } from './fee-switch-config';
import { parseShipperFree, ShipperFreeConfig } from './shipper-free-config';
import { parseShopFeeFree, ShopFeeFreeConfig } from './shop-fee-free-config';
import { OpsConfig, parseOpsConfig } from './ops-config';
import { parsePushConfig, PushConfig } from './push-config';
import { ACCOUNT_RECOVERY_MODE_ENV, AccountRecoveryMode, parseAccountRecoveryMode } from './account-recovery-config';
import { AdminActivationConfig, loadAdminActivationConfig } from './admin-activation-config';
import { AdminAuthConfig, loadAdminAuthConfig } from './admin-auth-config';
import { AdminUserAccountMutationsConfig, parseAdminUserAccountMutations } from './admin-user-account-mutations-config';
import { AdminWebHostingConfig, parseAdminWebHosting } from './admin-web-hosting-config';
import { Keyring, parseKeyringConfig } from '../crypto/keyring';
import { DatabaseTls, resolveDatabaseTls } from '../database/tls-config';
import { parseSmsGateway, SMS_GATEWAY_ENABLED_ENV, SmsGatewayConfig } from './sms-gateway-config';
import { loadTestInboxConfig, TestInboxConfig } from '../../integrations/test-sms/test-sms-config';
import { ClientDeviceConfig, parseClientDevice } from './client-device-config';
import { ClientWebConfig, parseClientWeb } from './client-web-config';
import {
  CLIENT_AUTH_PHONE_VERIFICATION_MODE_ENV,
  CLIENT_AUTH_PRIVACY_VERSION_ENV,
  CLIENT_AUTH_TERMS_VERSION_ENV,
  ClientAuthConfig,
  ClientPhoneVerificationMode,
  parseClientAuth,
  parseClientPhoneVerificationMode,
} from './client-auth-config';
import {
  AuthConfig,
  DEFAULT_AUTH_OTP_MAX_ATTEMPTS,
  DEFAULT_AUTH_OTP_RESEND_SECONDS,
  DEFAULT_AUTH_OTP_TTL_SECONDS,
  DEFAULT_AUTH_PROOF_TTL_SECONDS,
  DEFAULT_AUTH_SESSION_TTL_SECONDS,
  MAX_AUTH_OTP_MAX_ATTEMPTS,
  MAX_AUTH_OTP_RESEND_SECONDS,
  MAX_AUTH_OTP_TTL_SECONDS,
  MAX_AUTH_PROOF_TTL_SECONDS,
  MAX_AUTH_SESSION_TTL_SECONDS,
  MIN_AUTH_OTP_MAX_ATTEMPTS,
  MIN_AUTH_OTP_RESEND_SECONDS,
  MIN_AUTH_OTP_TTL_SECONDS,
  MIN_AUTH_PROOF_TTL_SECONDS,
  MIN_AUTH_SESSION_TTL_SECONDS,
  parseOtpHmacSecret,
} from './auth-config';
import {
  DEFAULT_ADVISORY_WAIT_MS,
  DEFAULT_BUSINESS_LOCK_TIMEOUT_MS,
  DEFAULT_DEDUPE_TTL_SECONDS,
  DEFAULT_REPLAY_TTL_SECONDS,
  IdempotencyConfig,
  MAX_ADVISORY_WAIT_MS,
  MAX_BUSINESS_LOCK_TIMEOUT_MS,
  MAX_TTL_SECONDS,
  MIN_ADVISORY_WAIT_MS,
  MIN_BUSINESS_LOCK_TIMEOUT_MS,
  MIN_TTL_SECONDS,
} from '../idempotency/idempotency-config';
import {
  DEFAULT_OUTBOX_BACKOFF_BASE_MS,
  DEFAULT_OUTBOX_BACKOFF_CAP_MS,
  DEFAULT_OUTBOX_BATCH_SIZE,
  DEFAULT_OUTBOX_LEASE_MS,
  DEFAULT_OUTBOX_MAX_ATTEMPTS,
  DEFAULT_OUTBOX_PUBLISH_CONCURRENCY,
  DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS,
  isValidBackoffRelation,
  isValidLeaseRelation,
  MAX_OUTBOX_BATCH_SIZE,
  MAX_OUTBOX_DURATION_MS,
  MAX_OUTBOX_MAX_ATTEMPTS,
  MAX_OUTBOX_PUBLISH_CONCURRENCY,
  MIN_OUTBOX_BATCH_SIZE,
  MIN_OUTBOX_DURATION_MS,
  MIN_OUTBOX_MAX_ATTEMPTS,
  MIN_OUTBOX_PUBLISH_CONCURRENCY,
  OutboxConfig,
} from './outbox-config';

export const APP_ENVIRONMENTS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

export const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface DatabaseConfig {
  url: string;
  poolMax: number;
  connectTimeoutMs: number;
  queryTimeoutMs: number;
  statementTimeoutMs: number;
  tls?: DatabaseTls;
}

export interface TransactionConfig {
  timeoutMs: number;
  idleInTransactionTimeoutMs: number;
}

export interface AppConfig {
  walletUiEnabled?: boolean;
  appEnv: AppEnvironment;
  nodeEnv: NodeEnvironment | undefined;
  host: string;
  port: number;
  database: DatabaseConfig;
  transaction: TransactionConfig;
  idempotency: IdempotencyConfig;
  outbox: OutboxConfig;
  crypto: Keyring | undefined;
  auth: AuthConfig | undefined;
  adminAuth?: AdminAuthConfig;
  adminActivation?: AdminActivationConfig;
  adminWebHosting?: AdminWebHostingConfig;
  adminUserAccountMutations?: AdminUserAccountMutationsConfig;
  testInbox?: TestInboxConfig;
  clientAuth?: ClientAuthConfig;
  clientPhoneVerificationMode?: Exclude<ClientPhoneVerificationMode, 'REQUIRED'>;
  accountRecoveryMode?: 'DISABLED_TEST' | 'SMS_OTP';
  smsGateway?: SmsGatewayConfig;
  m14Routing?: M14RoutingConfig;
  shipperFeeEnabled?: boolean;
  shopFeeEnabled?: boolean;
  shipperFree?: ShipperFreeConfig;
  shopFeeFree?: ShopFeeFreeConfig;
  accountDeletion?: AccountDeletionConfig;
  push?: PushConfig;
  businessPush?: BusinessPushConfig;
  businessDiscord?: BusinessDiscordConfig;
  ops?: OpsConfig;
  clientAndroid?: ClientDeviceConfig;
  clientWeb?: ClientWebConfig;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

export type ConfigResult =
  | { ok: true; config: AppConfig }
  | { ok: false; invalid: readonly string[] };

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;
const DEFAULT_POOL_MAX = 10;
const DEFAULT_CONNECT_TIMEOUT_MS = 1000;
const DEFAULT_QUERY_TIMEOUT_MS = 1000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 800;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 5000;
const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 2000;

function pickEnum<T extends string>(raw: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.find((candidate) => candidate === raw);
}

function readInteger(
  env: EnvSource,
  name: string,
  fallback: number,
  min: number,
  max: number,
  invalid: string[],
): number {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    invalid.push(name);
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    invalid.push(name);
    return fallback;
  }
  return value;
}

function isValidDatabaseUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
      url.hostname !== '' &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

function isValidHost(raw: string): boolean {
  return raw.length > 0 && raw.length <= 255 && !/\s/.test(raw);
}

export function loadConfig(env: EnvSource): ConfigResult {
  const invalid: string[] = [];

  const walletFlag = env.WALLET_UI_ENABLED?.trim();
  if (walletFlag && walletFlag !== 'true' && walletFlag !== 'false') {
    invalid.push('WALLET_UI_ENABLED');
  }

  const appEnv = pickEnum(env.APP_ENV, APP_ENVIRONMENTS);
  if (appEnv === undefined) {
    invalid.push('APP_ENV');
  }

  let nodeEnv: NodeEnvironment | undefined;
  if (env.NODE_ENV !== undefined) {
    nodeEnv = pickEnum(env.NODE_ENV, NODE_ENVIRONMENTS);
    if (nodeEnv === undefined) {
      invalid.push('NODE_ENV');
    }
  }

  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined || !isValidDatabaseUrl(databaseUrl)) {
    invalid.push('DATABASE_URL');
  }

  const host = env.HOST === undefined ? DEFAULT_HOST : env.HOST;
  if (!isValidHost(host)) {
    invalid.push('HOST');
  }

  const port = readInteger(env, 'PORT', DEFAULT_PORT, 1, 65535, invalid);
  const poolMax = readInteger(env, 'DB_POOL_MAX', DEFAULT_POOL_MAX, 1, 50, invalid);
  const connectTimeoutMs = readInteger(
    env,
    'DB_CONNECT_TIMEOUT_MS',
    DEFAULT_CONNECT_TIMEOUT_MS,
    100,
    30000,
    invalid,
  );
  const queryTimeoutMs = readInteger(
    env,
    'DB_QUERY_TIMEOUT_MS',
    DEFAULT_QUERY_TIMEOUT_MS,
    100,
    30000,
    invalid,
  );

  const statementTimeoutMs = readInteger(
    env,
    'DB_STATEMENT_TIMEOUT_MS',
    DEFAULT_STATEMENT_TIMEOUT_MS,
    100,
    30000,
    invalid,
  );
  const transactionTimeoutMs = readInteger(
    env,
    'DB_TRANSACTION_TIMEOUT_MS',
    DEFAULT_TRANSACTION_TIMEOUT_MS,
    100,
    30000,
    invalid,
  );
  const idleInTransactionTimeoutMs = readInteger(
    env,
    'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
    DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    100,
    30000,
    invalid,
  );

  const flag = (name: string): void => {
    if (!invalid.includes(name)) {
      invalid.push(name);
    }
  };
  const individuallyValid = (...names: string[]): boolean =>
    names.every((name) => !invalid.includes(name));
  if (
    individuallyValid('DB_QUERY_TIMEOUT_MS', 'DB_STATEMENT_TIMEOUT_MS') &&
    queryTimeoutMs <= statementTimeoutMs
  ) {
    flag('DB_STATEMENT_TIMEOUT_MS');
    flag('DB_QUERY_TIMEOUT_MS');
  }
  if (
    individuallyValid('DB_TRANSACTION_TIMEOUT_MS', 'DB_STATEMENT_TIMEOUT_MS') &&
    transactionTimeoutMs <= statementTimeoutMs
  ) {
    flag('DB_STATEMENT_TIMEOUT_MS');
    flag('DB_TRANSACTION_TIMEOUT_MS');
  }

  const advisoryWaitMs = readInteger(
    env,
    'IDEMPOTENCY_ADVISORY_WAIT_MS',
    DEFAULT_ADVISORY_WAIT_MS,
    MIN_ADVISORY_WAIT_MS,
    MAX_ADVISORY_WAIT_MS,
    invalid,
  );
  const businessLockTimeoutMs = readInteger(
    env,
    'IDEMPOTENCY_BUSINESS_LOCK_TIMEOUT_MS',
    DEFAULT_BUSINESS_LOCK_TIMEOUT_MS,
    MIN_BUSINESS_LOCK_TIMEOUT_MS,
    MAX_BUSINESS_LOCK_TIMEOUT_MS,
    invalid,
  );
  const replayTtlSeconds = readInteger(
    env,
    'IDEMPOTENCY_REPLAY_TTL_SECONDS',
    DEFAULT_REPLAY_TTL_SECONDS,
    MIN_TTL_SECONDS,
    MAX_TTL_SECONDS,
    invalid,
  );
  const dedupeTtlSeconds = readInteger(
    env,
    'IDEMPOTENCY_DEDUPE_TTL_SECONDS',
    DEFAULT_DEDUPE_TTL_SECONDS,
    MIN_TTL_SECONDS,
    MAX_TTL_SECONDS,
    invalid,
  );
  const advisoryAgainstStatement =
    individuallyValid('IDEMPOTENCY_ADVISORY_WAIT_MS', 'DB_STATEMENT_TIMEOUT_MS') &&
    advisoryWaitMs >= statementTimeoutMs;
  const businessAgainstStatement =
    individuallyValid('IDEMPOTENCY_BUSINESS_LOCK_TIMEOUT_MS', 'DB_STATEMENT_TIMEOUT_MS') &&
    businessLockTimeoutMs >= statementTimeoutMs;
  if (advisoryAgainstStatement) {
    flag('IDEMPOTENCY_ADVISORY_WAIT_MS');
    flag('DB_STATEMENT_TIMEOUT_MS');
  }
  if (businessAgainstStatement) {
    flag('IDEMPOTENCY_BUSINESS_LOCK_TIMEOUT_MS');
    flag('DB_STATEMENT_TIMEOUT_MS');
  }
  if (
    individuallyValid('IDEMPOTENCY_REPLAY_TTL_SECONDS', 'IDEMPOTENCY_DEDUPE_TTL_SECONDS') &&
    replayTtlSeconds > dedupeTtlSeconds
  ) {
    flag('IDEMPOTENCY_REPLAY_TTL_SECONDS');
    flag('IDEMPOTENCY_DEDUPE_TTL_SECONDS');
  }

  const outboxMaxAttempts = readInteger(
    env,
    'OUTBOX_MAX_ATTEMPTS',
    DEFAULT_OUTBOX_MAX_ATTEMPTS,
    MIN_OUTBOX_MAX_ATTEMPTS,
    MAX_OUTBOX_MAX_ATTEMPTS,
    invalid,
  );
  const outboxBatchSize = readInteger(
    env,
    'OUTBOX_BATCH_SIZE',
    DEFAULT_OUTBOX_BATCH_SIZE,
    MIN_OUTBOX_BATCH_SIZE,
    MAX_OUTBOX_BATCH_SIZE,
    invalid,
  );
  const outboxPublishConcurrency = readInteger(
    env,
    'OUTBOX_PUBLISH_CONCURRENCY',
    DEFAULT_OUTBOX_PUBLISH_CONCURRENCY,
    MIN_OUTBOX_PUBLISH_CONCURRENCY,
    MAX_OUTBOX_PUBLISH_CONCURRENCY,
    invalid,
  );
  const outboxPublishTimeoutMs = readInteger(
    env,
    'OUTBOX_PUBLISH_TIMEOUT_MS',
    DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS,
    MIN_OUTBOX_DURATION_MS,
    MAX_OUTBOX_DURATION_MS,
    invalid,
  );
  const outboxLeaseMs = readInteger(
    env,
    'OUTBOX_LEASE_MS',
    DEFAULT_OUTBOX_LEASE_MS,
    MIN_OUTBOX_DURATION_MS,
    MAX_OUTBOX_DURATION_MS,
    invalid,
  );
  const outboxBackoffBaseMs = readInteger(
    env,
    'OUTBOX_BACKOFF_BASE_MS',
    DEFAULT_OUTBOX_BACKOFF_BASE_MS,
    MIN_OUTBOX_DURATION_MS,
    MAX_OUTBOX_DURATION_MS,
    invalid,
  );
  const outboxBackoffCapMs = readInteger(
    env,
    'OUTBOX_BACKOFF_CAP_MS',
    DEFAULT_OUTBOX_BACKOFF_CAP_MS,
    MIN_OUTBOX_DURATION_MS,
    MAX_OUTBOX_DURATION_MS,
    invalid,
  );
  const leaseRelationBroken =
    individuallyValid('OUTBOX_LEASE_MS', 'OUTBOX_PUBLISH_TIMEOUT_MS') &&
    !isValidLeaseRelation(outboxLeaseMs, outboxPublishTimeoutMs);
  const backoffRelationBroken =
    individuallyValid('OUTBOX_BACKOFF_BASE_MS', 'OUTBOX_BACKOFF_CAP_MS') &&
    !isValidBackoffRelation(outboxBackoffBaseMs, outboxBackoffCapMs);
  if (leaseRelationBroken) {
    flag('OUTBOX_LEASE_MS');
    flag('OUTBOX_PUBLISH_TIMEOUT_MS');
  }
  if (backoffRelationBroken) {
    flag('OUTBOX_BACKOFF_BASE_MS');
    flag('OUTBOX_BACKOFF_CAP_MS');
  }

  let databaseTls: DatabaseTls | undefined;
  if (appEnv !== undefined) {
    const tlsResult = resolveDatabaseTls({
      env,
      required: appEnv === 'staging' || appEnv === 'production',
      databaseUrl:
        databaseUrl !== undefined && !invalid.includes('DATABASE_URL') ? databaseUrl : undefined,
    });
    if (tlsResult.ok) {
      databaseTls = tlsResult.tls;
    } else {
      tlsResult.invalid.forEach(flag);
    }
  }

  let crypto: Keyring | undefined;
  const rawKeyring = env.CRYPTO_KEYRING;
  const rawActiveKeyId = env.CRYPTO_ACTIVE_KEY_ID;
  if (rawKeyring !== undefined || rawActiveKeyId !== undefined) {
    if (rawKeyring === undefined) {
      flag('CRYPTO_KEYRING');
    }
    if (rawActiveKeyId === undefined) {
      flag('CRYPTO_ACTIVE_KEY_ID');
    }
    if (rawKeyring !== undefined && rawActiveKeyId !== undefined) {
      const parsed = parseKeyringConfig(rawKeyring, rawActiveKeyId);
      if (parsed.ok) {
        crypto = parsed.keyring;
      } else {
        parsed.invalid.forEach(flag);
      }
    }
  }

  const authOtpTtlSeconds = readInteger(
    env,
    'AUTH_OTP_TTL_SECONDS',
    DEFAULT_AUTH_OTP_TTL_SECONDS,
    MIN_AUTH_OTP_TTL_SECONDS,
    MAX_AUTH_OTP_TTL_SECONDS,
    invalid,
  );
  const authOtpResendSeconds = readInteger(
    env,
    'AUTH_OTP_RESEND_SECONDS',
    DEFAULT_AUTH_OTP_RESEND_SECONDS,
    MIN_AUTH_OTP_RESEND_SECONDS,
    MAX_AUTH_OTP_RESEND_SECONDS,
    invalid,
  );
  const authOtpMaxAttempts = readInteger(
    env,
    'AUTH_OTP_MAX_ATTEMPTS',
    DEFAULT_AUTH_OTP_MAX_ATTEMPTS,
    MIN_AUTH_OTP_MAX_ATTEMPTS,
    MAX_AUTH_OTP_MAX_ATTEMPTS,
    invalid,
  );
  const authProofTtlSeconds = readInteger(
    env,
    'AUTH_PROOF_TTL_SECONDS',
    DEFAULT_AUTH_PROOF_TTL_SECONDS,
    MIN_AUTH_PROOF_TTL_SECONDS,
    MAX_AUTH_PROOF_TTL_SECONDS,
    invalid,
  );
  const authSessionTtlSeconds = readInteger(
    env,
    'AUTH_SESSION_TTL_SECONDS',
    DEFAULT_AUTH_SESSION_TTL_SECONDS,
    MIN_AUTH_SESSION_TTL_SECONDS,
    MAX_AUTH_SESSION_TTL_SECONDS,
    invalid,
  );
  let auth: AuthConfig | undefined;
  const rawOtpHmacSecret = env.AUTH_OTP_HMAC_SECRET;
  if (rawOtpHmacSecret !== undefined) {
    const otpHmacKey = parseOtpHmacSecret(rawOtpHmacSecret);
    if (otpHmacKey === undefined) {
      flag('AUTH_OTP_HMAC_SECRET');
    } else {
      const rawZaloIdSecret = env.ZALO_ID_HMAC_SECRET;
      const zaloIdKey = rawZaloIdSecret === undefined ? undefined : parseOtpHmacSecret(rawZaloIdSecret);
      if (rawZaloIdSecret !== undefined && zaloIdKey === undefined) {
        flag('ZALO_ID_HMAC_SECRET');
      }
      auth = {
        ...(zaloIdKey === undefined ? {} : { zaloIdKey }),
        otpTtlSeconds: authOtpTtlSeconds,
        otpResendSeconds: authOtpResendSeconds,
        otpMaxAttempts: authOtpMaxAttempts,
        proofTtlSeconds: authProofTtlSeconds,
        sessionTtlSeconds: authSessionTtlSeconds,
        otpHmacKey,
      };
    }
  }

  const adminAuthResult = loadAdminAuthConfig(env);
  let adminAuth: AdminAuthConfig | undefined;
  if (adminAuthResult.ok) {
    adminAuth = adminAuthResult.config;
  } else {
    adminAuthResult.invalid.forEach(flag);
  }

  const adminActivationResult = loadAdminActivationConfig(env, appEnv, !adminAuthResult.ok || adminAuth !== undefined, host);
  let adminActivation: AdminActivationConfig | undefined;
  if (adminActivationResult.ok) {
    adminActivation = adminActivationResult.config;
  } else {
    adminActivationResult.invalid.forEach(flag);
  }

  const adminWebHosting = parseAdminWebHosting({
    appEnv,
    enabledRaw: env.ADMIN_WEB_STAGING_ENABLED,
    adminAuthEnabled: adminAuth !== undefined,
  });
  if (!adminWebHosting.ok) {
    adminWebHosting.invalid.forEach(flag);
  }

  const userMutations = parseAdminUserAccountMutations({
    appEnv,
    host,
    enabledRaw: env.ADMIN_USER_ACCOUNT_MUTATIONS_ENABLED,
    adminAuthEnabled: adminAuth !== undefined,
  });
  if (!userMutations.ok) {
    userMutations.invalid.forEach(flag);
  }

  const testInboxResult = loadTestInboxConfig({
    env,
    appEnv,
    host,
    databaseUrl,
    activationEnabled: adminActivation !== undefined && adminActivation.phoneVerificationMode === 'REQUIRED',
  });
  let testInbox: TestInboxConfig | undefined;
  if (testInboxResult.ok) {
    testInbox = testInboxResult.config;
  } else {
    testInboxResult.invalid.forEach(flag);
  }

  const clientAuthResult = parseClientAuth({
    appEnv,
    termsRaw: env[CLIENT_AUTH_TERMS_VERSION_ENV],
    privacyRaw: env[CLIENT_AUTH_PRIVACY_VERSION_ENV],
  });
  let clientAuth: ClientAuthConfig | undefined;
  if (clientAuthResult.ok) {
    clientAuth = clientAuthResult.config;
  } else {
    clientAuthResult.invalid.forEach(flag);
  }

  const phoneVerificationResult = parseClientPhoneVerificationMode({
    appEnv,
    host,
    modeRaw: env[CLIENT_AUTH_PHONE_VERIFICATION_MODE_ENV],
  });
  let clientPhoneVerificationMode: ClientPhoneVerificationMode = 'REQUIRED';
  if (phoneVerificationResult.ok) {
    clientPhoneVerificationMode = phoneVerificationResult.mode;
  } else {
    phoneVerificationResult.invalid.forEach(flag);
  }

  const smsGatewayResult = parseSmsGateway({ env });
  let smsGateway: SmsGatewayConfig | undefined;
  if (smsGatewayResult.ok) {
    smsGateway = smsGatewayResult.config;
    if (smsGateway !== undefined && (crypto === undefined || auth === undefined)) {
      flag(SMS_GATEWAY_ENABLED_ENV);
    }
  } else {
    smsGatewayResult.invalid.forEach(flag);
  }

  const accountDeletionResult = parseAccountDeletion({ env });
  if (!accountDeletionResult.ok) {
    accountDeletionResult.invalid.forEach(flag);
  }

  const shipperFeeEnabled = parseFeeSwitch(env, SHIPPER_FEE_ENABLED_ENV);
  const shopFeeEnabled = parseFeeSwitch(env, SHOP_FEE_ENABLED_ENV);
  const shipperFreeResult = parseShipperFree(env);
  let shipperFree: ShipperFreeConfig | undefined;
  if (shipperFreeResult.ok) {
    shipperFree = shipperFreeResult.config;
  } else {
    shipperFreeResult.invalid.forEach(flag);
  }
  const shopFeeFreeResult = parseShopFeeFree(env);
  let shopFeeFree: ShopFeeFreeConfig | undefined;
  if (shopFeeFreeResult.ok) {
    shopFeeFree = shopFeeFreeResult.config;
  } else {
    shopFeeFreeResult.invalid.forEach(flag);
  }
  const m14RoutingResult = parseM14Routing({ env, appEnv: appEnv ?? '' });
  let m14Routing: M14RoutingConfig | undefined;
  if (m14RoutingResult.ok) {
    m14Routing = m14RoutingResult.config;
  } else {
    m14RoutingResult.invalid.forEach(flag);
  }

  const businessPushResult = parseBusinessPushConfig(env);
  if (!businessPushResult.ok) businessPushResult.invalid.forEach(flag);

  const businessDiscordResult = parseBusinessDiscordConfig(env);
  if (!businessDiscordResult.ok) businessDiscordResult.invalid.forEach(flag);

  const pushResult = parsePushConfig({ env, appEnv: appEnv ?? '' });
  let push: PushConfig | undefined;
  if (pushResult.ok) {
    push = pushResult.config;
  } else {
    pushResult.invalid.forEach(flag);
  }

  const opsResult = parseOpsConfig({ env, appEnv: appEnv ?? '' });
  let ops: OpsConfig | undefined;
  if (opsResult.ok) {
    ops = opsResult.config;
  } else {
    opsResult.invalid.forEach(flag);
  }

  if (adminActivation !== undefined && adminActivation.otpMode === 'SMS' && smsGateway === undefined) {
    flag('ADMIN_ACTIVATION_OTP_MODE');
  }

  const recoveryResult = parseAccountRecoveryMode({
    appEnv,
    host,
    modeRaw: env[ACCOUNT_RECOVERY_MODE_ENV],
    smsGatewayEnabled: smsGateway !== undefined,
  });
  let accountRecoveryMode: AccountRecoveryMode = 'UNAVAILABLE';
  if (recoveryResult.ok) {
    accountRecoveryMode = recoveryResult.mode;
  } else {
    recoveryResult.invalid.forEach(flag);
  }

  const clientDeviceResult = parseClientDevice({ appEnv, host, env });
  let clientAndroid: ClientDeviceConfig | undefined;
  if (clientDeviceResult.ok) {
    clientAndroid = clientDeviceResult.config;
  } else {
    clientDeviceResult.invalid.forEach(flag);
  }

  const clientWebResult = parseClientWeb(env);
  let clientWeb: ClientWebConfig | undefined;
  if (clientWebResult.ok) {
    clientWeb = clientWebResult.config;
  } else {
    clientWebResult.invalid.forEach(flag);
  }

  if (invalid.length > 0 || appEnv === undefined || databaseUrl === undefined) {
    return { ok: false, invalid };
  }

  return {
    ok: true,
    config: {
      walletUiEnabled: walletFlag === 'true',
      appEnv,
      nodeEnv,
      host,
      port,
      database: {
        url: databaseUrl,
        poolMax,
        connectTimeoutMs,
        queryTimeoutMs,
        statementTimeoutMs,
        ...(databaseTls === undefined ? {} : { tls: databaseTls }),
      },
      transaction: { timeoutMs: transactionTimeoutMs, idleInTransactionTimeoutMs },
      idempotency: { advisoryWaitMs, businessLockTimeoutMs, replayTtlSeconds, dedupeTtlSeconds },
      outbox: {
        maxAttempts: outboxMaxAttempts,
        batchSize: outboxBatchSize,
        publishConcurrency: outboxPublishConcurrency,
        publishTimeoutMs: outboxPublishTimeoutMs,
        leaseMs: outboxLeaseMs,
        backoffBaseMs: outboxBackoffBaseMs,
        backoffCapMs: outboxBackoffCapMs,
      },
      crypto,
      auth,
      ...(adminAuth === undefined ? {} : { adminAuth }),
      ...(adminActivation === undefined ? {} : { adminActivation }),
      ...(adminWebHosting.ok && adminWebHosting.config !== undefined
        ? { adminWebHosting: adminWebHosting.config }
        : {}),
      ...(userMutations.ok && userMutations.config !== undefined ? { adminUserAccountMutations: userMutations.config } : {}),
      ...(testInbox === undefined ? {} : { testInbox }),
      ...(clientAuth === undefined ? {} : { clientAuth }),
      ...(clientPhoneVerificationMode === 'DISABLED_TEST' ? { clientPhoneVerificationMode } : {}),
      ...(accountRecoveryMode === 'DISABLED_TEST' || accountRecoveryMode === 'SMS_OTP' ? { accountRecoveryMode } : {}),
      ...(smsGateway === undefined ? {} : { smsGateway }),
      ...(m14Routing === undefined ? {} : { m14Routing }),
      shipperFeeEnabled,
      shopFeeEnabled,
      ...(shipperFree === undefined ? {} : { shipperFree }),
      ...(shopFeeFree === undefined ? {} : { shopFeeFree }),
      ...(accountDeletionResult.ok ? { accountDeletion: accountDeletionResult.config } : {}),
      ...(businessPushResult.ok && businessPushResult.config ? { businessPush: businessPushResult.config } : {}),
      ...(businessDiscordResult.ok && businessDiscordResult.config ? { businessDiscord: businessDiscordResult.config } : {}),
      ...(push === undefined ? {} : { push }),
      ...(ops === undefined ? {} : { ops }),
      ...(clientAndroid === undefined ? {} : { clientAndroid }),
      ...(clientWeb === undefined ? {} : { clientWeb }),
    },
  };
}

export function formatInvalidConfigMessage(invalid: readonly string[]): string {
  return `Invalid or missing configuration. Check environment variable(s): ${invalid.join(', ')}`;
}
