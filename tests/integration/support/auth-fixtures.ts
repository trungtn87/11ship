import { purgeBusinessFinanceOfPhone } from './business-finance-fixtures';
import { purgeShopDisplayCodes } from './shop-display-fixtures';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { FakeOtpProvider } from '../../../apps/backend/src/accounts/auth/fake-otp-provider';
import { ClientDeviceTrust } from '../../../apps/backend/src/accounts/client-device/client-device-trust';
import { unverifiedTestScopeId } from '../../../apps/backend/src/accounts/client-auth/client-registration-service';
import { AppConfig } from '../../../apps/backend/src/platform/config/app-config';
import { AuthConfig, OtpHmacKey } from '../../../apps/backend/src/platform/config/auth-config';
import { fixtureKeyring } from '../../../apps/backend/src/platform/crypto/test-keys.fixture';
import { loadIntegrationConfig, RunningApp, startApp } from './test-helpers';
import { testPool } from './transaction-fixtures';

export const PASSWORD = 'Correct-Horse-Battery-9';
export const OTHER_PASSWORD = 'Another-Passw0rd-Entirely';
export const DEVICE = Object.freeze({ device_id: 'device-test-0001', platform: 'WEB', app: 'FOOD' });
export const SHIP_DEVICE = Object.freeze({ device_id: 'device-test-0002', platform: 'WEB', app: 'SHIP' });
export const CONSENT = Object.freeze({ terms_version: 'terms-20261114-v3', privacy_version: 'privacy-20261114-v3' });

export const TEST_OTP_KEY_BYTES = Buffer.alloc(32, 7);

export function authTestConfig(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    otpTtlSeconds: 300,
    otpResendSeconds: 60,
    otpMaxAttempts: 3,
    proofTtlSeconds: 600,
    sessionTtlSeconds: 604_800,
    otpHmacKey: new OtpHmacKey(TEST_OTP_KEY_BYTES),
    zaloIdKey: new OtpHmacKey(Buffer.alloc(32, 9)),
    ...overrides,
  };
}

export function randomPhone(): { local: string; normalized: string; international: string } {
  const second = [0, 1, 2, 3, 4, 6, 7, 8, 9][randomInt(0, 9)] as number;
  const subscriber = `9${second}${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
  return { local: `0${subscriber}`, normalized: `+84${subscriber}`, international: `84${subscriber}` };
}

export interface ApiResponse {
  readonly status: number;
  readonly requestId: string;
  readonly text: string;
  readonly headers: Headers;
  readonly body: {
    data?: Record<string, unknown>;
    error?: { code: string; message: string; request_id: string; details: unknown };
  };
}

export interface ApiOptions {
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly headers?: Record<string, string>;
  readonly bearer?: string;
}

export async function api(
  baseUrl: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: ApiOptions = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
    headers['content-type'] = 'application/json';
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
  if (options.bearer !== undefined) {
    headers['authorization'] = `Bearer ${options.bearer}`;
  }
  const response = await fetch(`${baseUrl}/v1${path}`, {
    method,
    headers,
    ...(payload === undefined ? {} : { body: payload }),
  });
  const text = await response.text();
  let body: ApiResponse['body'] = {};
  try {
    body = JSON.parse(text) as ApiResponse['body'];
  } catch {
  }
  return { status: response.status, requestId: response.headers.get('x-request-id') ?? '', text, headers: response.headers, body };
}

export function errorCode(response: ApiResponse): string | undefined {
  return response.body.error?.code;
}

export function dataOf(response: ApiResponse): Record<string, unknown> {
  if (response.body.data === undefined) {
    throw new Error(`expected a data envelope, got status ${response.status}: ${response.text}`);
  }
  return response.body.data;
}

export interface AuthApp {
  readonly running: RunningApp;
  readonly config: AppConfig;
  readonly provider: FakeOtpProvider;
  readonly pool: Pool;
  call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, options?: ApiOptions): Promise<ApiResponse>;
  track(normalizedPhone: string): void;
  close(): Promise<void>;
}

export async function startAuthApp(
  authOverrides: Partial<AuthConfig> = {},
  extra: {
    activeKeyId?: string;
    relaxTimeouts?: boolean;
    configOverride?: Partial<AppConfig>;
    deviceTrust?: ClientDeviceTrust;
    overrides?: ReadonlyArray<{ readonly provide: unknown; readonly useValue: unknown }>;
  } = {},
): Promise<AuthApp> {
  const loaded = loadIntegrationConfig();
  const base: AppConfig = extra.relaxTimeouts
    ? {
        ...loaded,
        database: { ...loaded.database, queryTimeoutMs: 20_000, statementTimeoutMs: 15_000 },
        transaction: { timeoutMs: 25_000, idleInTransactionTimeoutMs: 10_000 },
        idempotency: { ...loaded.idempotency, advisoryWaitMs: 5_000, businessLockTimeoutMs: 10_000 },
      }
    : loaded;
  const config: AppConfig = {
    ...base,
    crypto: fixtureKeyring(extra.activeKeyId ?? 'k1'),
    auth: authTestConfig(authOverrides),
    clientAuth: { termsVersion: CONSENT.terms_version, privacyVersion: CONSENT.privacy_version },
    shipperFeeEnabled: true,
    shopFeeEnabled: true,
    ...(extra.configOverride ?? {}),
  };
  const provider = new FakeOtpProvider();
  const running = await startApp(config, {
    ...(extra.overrides === undefined ? {} : { overrides: extra.overrides }),
    auth: { otpProvider: provider, ...(extra.deviceTrust === undefined ? {} : { deviceTrust: extra.deviceTrust }) },
  });
  const pool = testPool(loaded.database, { poolMax: 6 });
  const tracked = new Set<string>();

  return {
    running,
    config,
    provider,
    pool,
    call: (method, path, options) => api(running.baseUrl, method, path, options),
    track: (phone) => {
      tracked.add(phone);
    },
    async close(): Promise<void> {
      try {
        for (const phone of tracked) {
          await purgePhone(pool, phone);
        }
        await purgeTestServiceAreas(pool);
      } finally {
        await pool.end();
        await running.app.close();
      }
    },
  };
}

async function purgePromotionsOfPhone(pool: Pool, normalizedPhone: string): Promise<void> {
  const owned = `SELECT driver_id FROM app.drivers WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)`;
  const found = await pool.query(
    `SELECT 1 FROM app.shipper_promo_refunds WHERE driver_id IN (${owned})
     UNION ALL SELECT 1 FROM app.shipper_promo_buckets WHERE driver_id IN (${owned})
     UNION ALL SELECT 1 FROM app.driver_promo_usages WHERE driver_id IN (${owned}) LIMIT 1`,
    [normalizedPhone],
  );
  if ((found.rowCount ?? 0) === 0) {
    return;
  }
  const tables = ['driver_promo_usages', 'shipper_promo_refunds', 'shipper_promo_buckets'];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const table of tables) {
      await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
    }
    await client.query(`DELETE FROM app.driver_promo_usages WHERE driver_id IN (${owned})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.shipper_promo_refunds WHERE driver_id IN (${owned})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.shipper_promo_buckets WHERE driver_id IN (${owned})`, [normalizedPhone]);
    for (const table of tables) {
      await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function purgeWalletsOfPhone(pool: Pool, normalizedPhone: string): Promise<void> {
  const owned = `SELECT driver_id FROM app.drivers WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)`;
  const found = await pool.query(`SELECT 1 FROM app.driver_wallets WHERE driver_id IN (${owned}) LIMIT 1`, [normalizedPhone]);
  if ((found.rowCount ?? 0) === 0) {
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const topupTables = ['wallet_ledger_entries', 'wallet_topups', 'wallet_bank_transactions', 'wallet_topup_requests'];
    const ownedWallets = `SELECT wallet_id FROM app.driver_wallets WHERE driver_id IN (${owned})`;
    const withdrawalTables = ['wallet_withdrawal_events', 'wallet_withdrawals', 'wallet_ledger_entries', 'wallet_bank_transactions', 'wallet_withdrawal_evidence_voids'];
    for (const table of withdrawalTables) {
      await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
    }
    await client.query('ALTER TABLE app.wallet_holds DISABLE TRIGGER wallet_holds_no_delete');
    const ownedWithdrawals = `SELECT withdrawal_id FROM app.wallet_withdrawals WHERE wallet_id IN (${ownedWallets})`;
    await client.query(`DELETE FROM app.wallet_withdrawal_evidence_voids WHERE withdrawal_id IN (${ownedWithdrawals})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.wallet_ledger_entries WHERE withdrawal_id IN (${ownedWithdrawals})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.wallet_withdrawal_events WHERE withdrawal_id IN (${ownedWithdrawals})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.wallet_bank_transactions WHERE withdrawal_id IN (${ownedWithdrawals})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.wallet_holds WHERE withdrawal_id IN (${ownedWithdrawals})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.wallet_withdrawals WHERE wallet_id IN (${ownedWallets})`, [normalizedPhone]);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    await client.query('ALTER TABLE app.wallet_holds ENABLE TRIGGER wallet_holds_no_delete');
    for (const table of withdrawalTables) {
      await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
    }
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    for (const table of topupTables) {
      await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
    }
    await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${ownedWallets})`, [normalizedPhone]);
    await client.query(
      `WITH gone AS (DELETE FROM app.wallet_topups WHERE wallet_id IN (${ownedWallets}) RETURNING bank_record_id)
       DELETE FROM app.wallet_bank_transactions WHERE bank_record_id IN (SELECT bank_record_id FROM gone)`,
      [normalizedPhone],
    );
    await client.query(`DELETE FROM app.wallet_topup_requests WHERE wallet_id IN (${ownedWallets})`, [normalizedPhone]);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const table of topupTables) {
      await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
    }
    const m07Tables = ['delivery_incidents', 'delivery_events', 'delivery_assignments', 'deliveries'];
    for (const table of m07Tables) {
      await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
    }
    const ownedDeliveries = `SELECT delivery_id FROM app.delivery_assignments WHERE driver_id IN (${owned})`;
    await client.query(`DELETE FROM app.delivery_incidents WHERE delivery_id IN (${ownedDeliveries})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.delivery_events WHERE delivery_id IN (${ownedDeliveries})`, [normalizedPhone]);
    await client.query('ALTER TABLE app.wallet_holds DISABLE TRIGGER wallet_holds_no_delete');
    await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (SELECT wallet_id FROM app.driver_wallets WHERE driver_id IN (${owned}))`, [normalizedPhone]);
    await client.query('ALTER TABLE app.wallet_holds ENABLE TRIGGER wallet_holds_no_delete');
    await client.query(`CREATE TEMP TABLE m07_purge ON COMMIT DROP AS SELECT delivery_id FROM app.delivery_assignments WHERE driver_id IN (${owned})`, [normalizedPhone]);
    await client.query(`DELETE FROM app.delivery_assignments WHERE driver_id IN (${owned})`, [normalizedPhone]);
    await client.query('DELETE FROM app.deliveries WHERE delivery_id IN (SELECT delivery_id FROM m07_purge)');
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const table of m07Tables) {
      await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
    }
    await client.query('ALTER TABLE app.driver_wallets DISABLE TRIGGER driver_wallets_no_delete');
    await client.query(`DELETE FROM app.driver_wallets WHERE driver_id IN (${owned})`, [normalizedPhone]);
    await client.query('ALTER TABLE app.driver_wallets ENABLE TRIGGER driver_wallets_no_delete');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function purgePhone(pool: Pool, normalizedPhone: string): Promise<void> {
  await purgeBusinessFinanceOfPhone(pool, normalizedPhone);
  const grants = await pool.query("SELECT to_regclass('app.admin_finance_grants') AS t");
  if (grants.rows[0]?.t != null) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE app.admin_finance_grants DISABLE TRIGGER admin_finance_grants_no_delete');
      await c.query(`DELETE FROM app.admin_finance_grants
        WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
           OR granted_by_user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
           OR revoked_by_user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)`, [normalizedPhone]);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      await c.query('ALTER TABLE app.admin_finance_grants ENABLE TRIGGER admin_finance_grants_no_delete');
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'user'
        AND scope_id IN (SELECT user_id::text FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  for (const table of ['driver_events', 'driver_bank_accounts', 'shipper_latest_locations']) {
    await pool.query(
      `DELETE FROM app.${table}
        WHERE driver_id IN (SELECT driver_id FROM app.drivers WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
      [normalizedPhone],
    );
  }
  await purgePromotionsOfPhone(pool, normalizedPhone);
  await purgeWalletsOfPhone(pool, normalizedPhone);
  await pool.query(
    'DELETE FROM app.drivers WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.shop_business_hours
      WHERE shop_id IN (SELECT shop_id FROM app.shop_members
                         WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
    [normalizedPhone],
  );
  for (const table of ['menu_items', 'menu_images']) {
    await pool.query(
      `DELETE FROM app.${table}
        WHERE shop_id IN (SELECT shop_id FROM app.shop_members
                           WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
      [normalizedPhone],
    );
  }
  const ownedShops = await pool.query<{ shop_id: string }>(
    `SELECT shop_id FROM app.shop_members
      WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  await purgeShopDisplayCodes(pool, ownedShops.rows.map((row) => row.shop_id));
  await pool.query(
    `WITH owned AS (
       DELETE FROM app.shop_members
        WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
        RETURNING shop_id
     )
     DELETE FROM app.shops WHERE shop_id IN (SELECT shop_id FROM owned)`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type IN ('verification_proof', 'client_verification_proof')
        AND scope_id IN (SELECT proof_id::text FROM app.verification_proofs WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records WHERE scope_type = 'client_unverified_test_phone' AND scope_id = $1`,
    [unverifiedTestScopeId(normalizedPhone)],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'admin_user'
        AND scope_id IN (SELECT user_id::text FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  const provisioning = await pool.query(
    `SELECT 1 FROM app.admin_sensitive_operations
      WHERE actor_user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
     UNION ALL
     SELECT 1 FROM app.admin_invitations
      WHERE created_by IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
         OR accepted_user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)
     LIMIT 1`,
    [normalizedPhone],
  );
  if ((provisioning.rowCount ?? 0) > 0) {
    const queue = (await pool.query("SELECT to_regclass('app.sms_jobs') AS t")).rows[0]?.t !== null ? ', app.sms_jobs' : '';
    await pool.query(
      `TRUNCATE app.admin_app_permissions, app.admin_profiles, app.admin_activation_otp_challenges, app.admin_activation_attempts, app.admin_sensitive_operations, app.admin_invitation_permissions, app.admin_invitations${queue}`,
    );
  }
  for (const table of [
    'admin_app_permissions',
    'admin_profiles',
    'admin_totp_factors',
    'admin_auth_challenges',
    'admin_sessions',
    'admin_memberships',
  ]) {
    await pool.query(
      `DELETE FROM app.${table} WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)`,
      [normalizedPhone],
    );
  }
  const consents = await pool.query(
    'SELECT 1 FROM app.user_consents WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1) LIMIT 1',
    [normalizedPhone],
  );
  if ((consents.rowCount ?? 0) > 0) {
    await pool.query('TRUNCATE app.user_consents');
  }
  await pool.query(
    `DELETE FROM app.customer_addresses
      WHERE customer_id IN (SELECT c.id FROM app.customers c JOIN app.users u ON u.user_id = c.user_id WHERE u.phone_normalized = $1)`,
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.customers WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.customer_profiles WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'client_login'
        AND scope_id IN (SELECT user_id::text FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'client_session'
        AND scope_id IN (SELECT session_id::text FROM app.sessions
                          WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'customer_profile'
        AND scope_id IN (SELECT user_id::text FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.idempotency_records
      WHERE scope_type = 'customer_address_book'
        AND scope_id IN (SELECT user_id::text FROM app.users WHERE phone_normalized = $1)`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.client_session_bindings
      WHERE session_id IN (SELECT session_id FROM app.sessions WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
    [normalizedPhone],
  );
  await pool.query(
    `DELETE FROM app.client_device_registration_grants
      WHERE join_binding_id IN (SELECT binding_id FROM app.client_device_bindings WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1))`,
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.client_device_key_links WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.client_device_bindings WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.notification_push_tokens WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.account_deletion_requests WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.sessions WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  await pool.query(
    'DELETE FROM app.user_roles WHERE user_id IN (SELECT user_id FROM app.users WHERE phone_normalized = $1)',
    [normalizedPhone],
  );
  const owner = 'SELECT user_id FROM app.users WHERE phone_normalized = $1';
  for (let attempt = 1; ; attempt += 1) {
    await pool.query(`DELETE FROM app.notification_pushes WHERE recipient_user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.notification_reminders WHERE recipient_user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.notifications WHERE recipient_user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.notification_offer_rounds WHERE user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.notification_settings WHERE user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.notification_push_tokens WHERE user_id IN (${owner})`, [normalizedPhone]);
    await pool.query(`DELETE FROM app.topup_invoice_buyers WHERE user_id IN (${owner})`, [normalizedPhone]);
    try {
      await pool.query('DELETE FROM app.users WHERE phone_normalized = $1', [normalizedPhone]);
      break;
    } catch (error) {
      const lateNotification = error instanceof Error && /notifications_recipient_fk|notification_pushes_recipient_fk|notification_reminders_recipient_fk/.test(error.message);
      if (!lateNotification || attempt >= 5) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
  await pool.query('DELETE FROM app.verification_proofs WHERE phone_normalized = $1', [normalizedPhone]);
  await pool.query('DELETE FROM app.sms_jobs WHERE phone_normalized = $1', [normalizedPhone]);
  await pool.query('DELETE FROM app.phone_verifications WHERE phone_normalized = $1', [normalizedPhone]);
}

export interface Phone {
  readonly local: string;
  readonly normalized: string;
  readonly international: string;
}

export async function obtainProof(
  app: AuthApp,
  phone: Phone = randomPhone(),
): Promise<{ phone: Phone; verificationId: string; proofToken: string }> {
  app.track(phone.normalized);
  const requested = await app.call('POST', '/auth/phone-verifications', {
    body: { phone: phone.local, purpose: 'REGISTER' },
  });
  if (requested.status !== 201) {
    throw new Error(`OTP request failed: ${requested.status} ${requested.text}`);
  }
  const verificationId = String(dataOf(requested).verification_id);
  const otp = app.provider.lastOtpFor(phone.normalized);
  if (otp === undefined) {
    throw new Error('the fake provider did not receive an OTP');
  }
  const verified = await app.call('POST', `/auth/phone-verifications/${verificationId}/verify`, { body: { otp } });
  if (verified.status !== 200) {
    throw new Error(`OTP verify failed: ${verified.status} ${verified.text}`);
  }
  return { phone, verificationId, proofToken: String(dataOf(verified).verification_token) };
}

export function registerBody(
  phone: Phone,
  proofToken: string,
  overrides: { password?: string; device?: Record<string, unknown>; extra?: Record<string, unknown> } = {},
): Record<string, unknown> {
  return {
    phone: phone.local,
    password: overrides.password ?? PASSWORD,
    verification_token: proofToken,
    device: overrides.device ?? { ...DEVICE },
    full_name: 'Người dùng thử',
    consent: { ...CONSENT },
    ...(overrides.extra ?? {}),
  };
}

export interface Registered {
  readonly phone: Phone;
  readonly password: string;
  readonly proofToken: string;
  readonly key: string;
  readonly response: ApiResponse;
  readonly userId: string;
  readonly accessToken: string;
}

export async function registerUser(
  app: AuthApp,
  options: { phone?: Phone; password?: string; key?: string; device?: Record<string, unknown>; ship?: boolean; unverified?: boolean } = {},
): Promise<Registered> {
  const phone = options.phone ?? randomPhone();
  if (options.unverified === true) {
    app.track(phone.normalized);
  }
  const proof = options.unverified === true ? { phone, proofToken: '' } : await obtainProof(app, phone);
  const key = options.key ?? randomUUID();
  const password = options.password ?? PASSWORD;
  const response = await app.call('POST', '/client-auth/register', {
    headers: { 'idempotency-key': key },
    body: (() => {
      const body = registerBody(proof.phone, proof.proofToken, {
        password,
        device: options.device ?? (options.ship === true ? { ...SHIP_DEVICE } : { ...DEVICE }),
      });
      if (options.unverified === true) {
        delete body.verification_token;
      }
      return body;
    })(),
  });
  if (response.status !== 201) {
    throw new Error(`register failed: ${response.status} ${response.text}`);
  }
  const data = dataOf(response);
  return {
    phone: proof.phone,
    password,
    proofToken: proof.proofToken,
    key,
    response,
    userId: String(data.user_id),
    accessToken: String(data.access_token),
  };
}

export async function registerLegacyUser(app: AuthApp, options: Parameters<typeof registerUser>[1] = {}): Promise<Registered> {
  const user = await registerUser(app, options);
  await app.pool.query("DELETE FROM app.user_roles WHERE user_id = $1::uuid AND role = 'CUSTOMER'", [user.userId]);
  await app.pool.query('DELETE FROM app.customer_profiles WHERE user_id = $1::uuid', [user.userId]);
  await app.pool.query('UPDATE app.sessions SET active_role = NULL WHERE user_id = $1::uuid', [user.userId]);
  return user;
}

export async function loginUser(
  app: AuthApp,
  user: { phone: Phone; password: string },
  device: Record<string, unknown> = { ...DEVICE },
): Promise<ApiResponse> {
  return app.call('POST', '/client-auth/login', {
    headers: { 'idempotency-key': randomUUID() },
    body: { phone: user.phone.local, password: user.password, device },
  });
}

export function meOf(app: AuthApp, token: string): Promise<ApiResponse> {
  return app.call('GET', '/client-auth/me', { bearer: token });
}

export function selectContext(app: AuthApp, token: string, context: string): Promise<ApiResponse> {
  return app.call('POST', '/client-auth/context', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { context } });
}

export async function createServiceArea(
  pool: Pool,
  status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE',
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO app.service_areas (service_area_id, code, name, status, version, created_at, updated_at)
     VALUES ($1::uuid, $2, 'Test area', $3, 1, clock_timestamp(), clock_timestamp())`,
    [id, `ZT-${id}`, status],
  );
  return id;
}

export async function purgeTestServiceAreas(pool: Pool): Promise<void> {
  await pool.query(
    `DELETE FROM app.service_areas a
      WHERE a.code LIKE 'ZT-%'
        AND NOT EXISTS (SELECT 1 FROM app.shops s WHERE s.service_area_id = a.service_area_id)`,
  );
}

export async function createActiveShopFor(pool: Pool, userId: string, serviceAreaId?: string): Promise<string> {
  const areaId = serviceAreaId ?? (await createServiceArea(pool));
  const shopId = randomUUID();
  await pool.query(
    `INSERT INTO app.shops (shop_id, name, contact_phone_normalized, address_text, pickup_lat, pickup_lng,
                            service_area_id, status, accepting_orders, version, created_at, updated_at)
     VALUES ($1::uuid, 'Fixture shop', '+84900000001', 'Fixture address', 21.0, 105.8, $2::uuid, 'ACTIVE', false, 2,
             clock_timestamp(), clock_timestamp())`,
    [shopId, areaId],
  );
  await pool.query(
    `INSERT INTO app.shop_members (shop_id, user_id, member_role, created_at)
     VALUES ($1::uuid, $2::uuid, 'OWNER', clock_timestamp())`,
    [shopId, userId],
  );
  return shopId;
}

export async function createDriverFor(pool: Pool, userId: string, options: { status?: string } = {}): Promise<string> {
  const driverId = randomUUID();
  await pool.query(
    `INSERT INTO app.drivers (driver_id, user_id, full_name, plate_number, driver_type, status,
                              accepting_deliveries, version, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, 'Fixture driver', NULL, 'EXTERNAL', $3, false, 1, clock_timestamp(), clock_timestamp())`,
    [driverId, userId, options.status ?? 'PENDING'],
  );
  return driverId;
}

export async function grantRole(pool: Pool, userId: string, role: string): Promise<void> {
  await grantStrayRole(pool, userId, role);
  if (role === 'SHOP') {
    await createActiveShopFor(pool, userId);
  }
  if (role === 'DRIVER') {
    await createDriverFor(pool, userId);
  }
}

export async function grantStrayRole(pool: Pool, userId: string, role: string): Promise<void> {
  await pool.query(
    'INSERT INTO app.user_roles (user_id, role, created_at) VALUES ($1::uuid, $2, clock_timestamp())',
    [userId, role],
  );
}

export async function setUserStatus(pool: Pool, userId: string, status: 'ACTIVE' | 'DISABLED'): Promise<void> {
  await pool.query('UPDATE app.users SET status = $2, updated_at = clock_timestamp() WHERE user_id = $1::uuid', [
    userId,
    status,
  ]);
}

export async function ageVerification(pool: Pool, verificationId: string, seconds: number): Promise<void> {
  const result = await pool.query(
    `UPDATE app.phone_verifications
        SET created_at = created_at - make_interval(secs => $2::double precision),
            expires_at = expires_at - make_interval(secs => $2::double precision),
            resend_not_before = resend_not_before - make_interval(secs => $2::double precision)
      WHERE verification_id = $1::uuid`,
    [verificationId, seconds],
  );
  if (result.rowCount !== 1) {
    throw new Error('verification to age was not found');
  }
}

export async function ageProof(pool: Pool, proofToken: string, seconds: number): Promise<void> {
  const digest = createHash('sha256').update(proofToken, 'utf8').digest('hex');
  const result = await pool.query(
    `UPDATE app.verification_proofs
        SET created_at = created_at - make_interval(secs => $2::double precision),
            expires_at = expires_at - make_interval(secs => $2::double precision)
      WHERE token_digest = $1`,
    [digest, seconds],
  );
  if (result.rowCount !== 1) {
    throw new Error('proof to age was not found');
  }
}

export async function expireSession(pool: Pool, sessionId: string): Promise<void> {
  await pool.query(
    `UPDATE app.sessions
        SET created_at = created_at - interval '2 days',
            updated_at = updated_at - interval '2 days',
            expires_at = clock_timestamp() - interval '1 second'
      WHERE session_id = $1::uuid`,
    [sessionId],
  );
}

export async function sessionIdOfToken(pool: Pool, accessToken: string): Promise<string> {
  const digest = createHash('sha256').update(accessToken, 'utf8').digest('hex');
  const result = await pool.query<{ session_id: string }>(
    'SELECT session_id FROM app.sessions WHERE token_digest = $1',
    [digest],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('session not found for token');
  }
  return row.session_id;
}

export async function countRows(pool: Pool, sql: string, values: unknown[] = []): Promise<number> {
  const result = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) q`, values);
  return result.rows[0]?.n ?? -1;
}

export async function proofIdOfToken(pool: Pool, proofToken: string): Promise<string> {
  const digest = createHash('sha256').update(proofToken, 'utf8').digest('hex');
  const result = await pool.query<{ proof_id: string }>(
    'SELECT proof_id FROM app.verification_proofs WHERE token_digest = $1',
    [digest],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('proof not found for token');
  }
  return row.proof_id;
}

export async function installRegisterAuditStall(
  pool: Pool,
  key: readonly [number, number],
  action: string,
): Promise<void> {
  await pool.query(
    `CREATE FUNCTION app.test_stall_register_audit() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.action = '${action}' THEN
         PERFORM pg_advisory_xact_lock(${key[0]}, ${key[1]});
       END IF;
       RETURN NEW;
     END $$`,
  );
  await pool.query(
    `CREATE TRIGGER test_stall_register_audit BEFORE INSERT ON app.audit_logs
       FOR EACH ROW EXECUTE FUNCTION app.test_stall_register_audit()`,
  );
}

export async function removeRegisterAuditStall(pool: Pool): Promise<void> {
  await pool.query('DROP TRIGGER IF EXISTS test_stall_register_audit ON app.audit_logs');
  await pool.query('DROP FUNCTION IF EXISTS app.test_stall_register_audit()');
}

export async function installRoleSelectShopStall(pool: Pool, key: readonly [number, number]): Promise<void> {
  await pool.query(
    `CREATE FUNCTION app.test_stall_role_select_shop() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.active_role = 'SHOP' AND OLD.active_role IS DISTINCT FROM 'SHOP' AND NEW.revoked_at IS NULL THEN
         PERFORM pg_advisory_xact_lock(${key[0]}, ${key[1]});
       END IF;
       RETURN NEW;
     END $$`,
  );
  await pool.query(
    `CREATE TRIGGER test_stall_role_select_shop BEFORE UPDATE ON app.sessions
       FOR EACH ROW EXECUTE FUNCTION app.test_stall_role_select_shop()`,
  );
}

export async function removeRoleSelectShopStall(pool: Pool): Promise<void> {
  await pool.query('DROP TRIGGER IF EXISTS test_stall_role_select_shop ON app.sessions');
  await pool.query('DROP FUNCTION IF EXISTS app.test_stall_role_select_shop()');
}

export async function rowLockWaiters(pool: Pool): Promise<number> {
  const result = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_locks WHERE locktype IN ('transactionid', 'tuple') AND NOT granted",
  );
  return result.rows[0]?.n ?? 0;
}

export async function rowLockWaitersRunning(pool: Pool, queryLike: string): Promise<number> {
  const result = await pool.query<{ n: number }>(
    `SELECT count(DISTINCT l.pid)::int AS n
       FROM pg_locks l
       JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype IN ('transactionid', 'tuple') AND NOT l.granted
        AND a.wait_event_type = 'Lock'
        AND a.query LIKE $1`,
    [queryLike],
  );
  return result.rows[0]?.n ?? 0;
}

export async function advisoryWaiterExists(pool: Pool, key: readonly [number, number]): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted AND classid = $1::oid AND objid = $2::oid AND objsubid = 2`,
    [key[0], key[1]],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function installFault(
  pool: Pool,
  name: string,
  table: string,
  events: 'INSERT' | 'UPDATE',
  condition: string,
): Promise<void> {
  if (!/^[a-z_]+$/.test(name) || !/^app\.[a-z_]+$/.test(table)) {
    throw new Error('unsafe fault identifiers');
  }
  await pool.query(
    `CREATE FUNCTION app.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF ${condition} THEN
         RAISE EXCEPTION 'injected fault' USING ERRCODE = 'XX001';
       END IF;
       RETURN NEW;
     END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${name} BEFORE ${events} ON ${table} FOR EACH ROW EXECUTE FUNCTION app.${name}()`,
  );
}

export async function removeFault(pool: Pool, name: string, table: string): Promise<void> {
  await pool.query(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
  await pool.query(`DROP FUNCTION IF EXISTS app.${name}()`);
}

export async function installShopActivateStall(pool: Pool, key: readonly [number, number]): Promise<void> {
  await pool.query(
    `CREATE FUNCTION app.test_stall_shop_activate() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.status = 'ACTIVE' AND OLD.status IS DISTINCT FROM 'ACTIVE' THEN
         PERFORM pg_advisory_xact_lock(${key[0]}, ${key[1]});
       END IF;
       RETURN NEW;
     END $$`,
  );
  await pool.query(
    `CREATE TRIGGER test_stall_shop_activate BEFORE UPDATE ON app.shops
       FOR EACH ROW EXECUTE FUNCTION app.test_stall_shop_activate()`,
  );
}

export async function removeShopActivateStall(pool: Pool): Promise<void> {
  await pool.query('DROP TRIGGER IF EXISTS test_stall_shop_activate ON app.shops');
  await pool.query('DROP FUNCTION IF EXISTS app.test_stall_shop_activate()');
}

export function shopProfileBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Quán Bún Chả',
    contact_phone: randomPhone().local,
    address_text: '12 Hàng Mã, Hoàn Kiếm',
    zalo: 'zalo.example',
    facebook: 'fb.example/shop',
    ...overrides,
  };
}

export async function installDriverInsertStall(pool: Pool, key: readonly [number, number], userId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/.test(userId)) {
    throw new Error('unsafe user id');
  }
  await pool.query(
    `CREATE FUNCTION app.test_stall_driver_insert() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.user_id = '${userId}'::uuid THEN
         PERFORM pg_advisory_xact_lock(${key[0]}, ${key[1]});
       END IF;
       RETURN NEW;
     END $$`,
  );
  await pool.query(
    `CREATE TRIGGER test_stall_driver_insert BEFORE INSERT ON app.drivers
       FOR EACH ROW EXECUTE FUNCTION app.test_stall_driver_insert()`,
  );
}

export async function removeDriverInsertStall(pool: Pool): Promise<void> {
  await pool.query('DROP TRIGGER IF EXISTS test_stall_driver_insert ON app.drivers');
  await pool.query('DROP FUNCTION IF EXISTS app.test_stall_driver_insert()');
}

export function driverBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    full_name: 'Nguyễn Văn Tài',
    plate_number: '29A-123.45',
    ...overrides,
  };
}
