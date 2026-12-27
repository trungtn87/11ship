import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Argon2idPasswordHasher, PASSWORD_HASHER } from '../../apps/backend/src/accounts/auth/password-hasher';
import { SessionRepository } from '../../apps/backend/src/accounts/auth/session-repository';
import { ClientLoginLimiter, LoginAttempt } from '../../apps/backend/src/accounts/client-auth/client-login-limiter';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { eventually } from './support/async-helpers';
import {
  ApiResponse,
  AuthApp,
  countRows,
  createDriverFor,
  dataOf,
  errorCode,
  expireSession,
  grantRole,
  grantStrayRole,
  obtainProof,
  OTHER_PASSWORD,
  PASSWORD,
  Phone,
  randomPhone,
  registerLegacyUser,
  rowLockWaiters,
  rowLockWaitersRunning,
  sessionIdOfToken,
  setUserStatus,
  startAuthApp,
} from './support/auth-fixtures';
import { LockHolder } from './support/idempotency-fixtures';

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const WEB_FOOD = { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' };
const WEB_SHIP = { device_id: 'web-ship-0001', platform: 'WEB', app: 'SHIP' };
const ANDROID_FOOD = { device_id: 'android-device-0001', platform: 'ANDROID', app: 'FOOD' };
const IOS_FOOD = { device_id: 'ios-device-0001', platform: 'IOS', app: 'FOOD' };
const IDENTITY_KEYS = [
  'user_id',
  'phone_normalized',
  'available_roles',
  'active_role',
  'profile',
  'capabilities',
  'onboarding',
  'onboarding_required',
  'role_selection_required',
  'phone_verification_status',
];
const NOT_REPLAYABLE_MESSAGE = 'The authentication result can no longer be replayed';

interface Customer {
  readonly phone: Phone;
  readonly password: string;
  readonly userId: string;
}

describe('M01.04 — client login, me, context, logout', () => {
  let app: AuthApp;

  beforeAll(async () => {
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } } });
  });

  afterAll(async () => {
    await app.close();
  });

  async function newCustomer(): Promise<Customer> {
    const phone = randomPhone();
    const proof = await obtainProof(app, phone);
    const response = await app.call('POST', '/client-auth/register', {
      headers: { 'idempotency-key': randomUUID() },
      body: {
        phone: phone.local,
        password: PASSWORD,
        verification_token: proof.proofToken,
        device: { ...WEB_FOOD },
        full_name: 'Nguyễn Văn An',
        consent: { terms_version: TERMS, privacy_version: PRIVACY },
      },
    });
    expect(response.status).toBe(201);
    return { phone, password: PASSWORD, userId: String(dataOf(response).user_id) };
  }

  function login(
    user: Customer,
    options: { device?: Record<string, unknown>; key?: string | null; password?: string; target?: AuthApp } = {},
  ): Promise<ApiResponse> {
    const key = options.key === undefined ? randomUUID() : options.key;
    return (options.target ?? app).call('POST', '/client-auth/login', {
      ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
      body: { phone: user.phone.local, password: options.password ?? user.password, device: options.device ?? { ...WEB_FOOD } },
    });
  }

  async function loginOk(user: Customer, device: Record<string, unknown> = { ...WEB_FOOD }, key: string = randomUUID()) {
    const response = await login(user, { device, key });
    expect(response.status).toBe(200);
    const data = dataOf(response);
    const token = String(data.access_token);
    return { response, data, token, key, sessionId: await sessionIdOfToken(app.pool, token) };
  }

  const me = (token: string, target: AuthApp = app) => target.call('GET', '/client-auth/me', { bearer: token });

  function switchContext(token: string, context: unknown, key: string | null = randomUUID()): Promise<ApiResponse> {
    return app.call('POST', '/client-auth/context', {
      bearer: token,
      ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
      body: { context },
    });
  }

  const logout = (token: string, body: unknown = {}) => app.call('POST', '/client-auth/logout', { bearer: token, body });

  async function sessionRow(sessionId: string) {
    const result = await app.pool.query<{ active_role: string | null; revoked: boolean; app: string; platform: string }>(
      'SELECT active_role, revoked_at IS NOT NULL AS revoked, app, platform FROM app.sessions WHERE session_id = $1::uuid',
      [sessionId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('session row not found');
    }
    return row;
  }

  const sessionCount = (userId: string) => countRows(app.pool, 'SELECT 1 FROM app.sessions WHERE user_id = $1::uuid', [userId]);
  const auditCount = (userId: string, action: string) =>
    countRows(app.pool, 'SELECT 1 FROM app.audit_logs WHERE actor_id = $1 AND action = $2', [userId, action]);
  const loginRecords = (userId: string) =>
    countRows(app.pool, "SELECT 1 FROM app.idempotency_records WHERE scope_type = 'client_login' AND scope_id = $1", [userId]);
  const roleRows = (userId: string) => countRows(app.pool, 'SELECT 1 FROM app.user_roles WHERE user_id = $1::uuid', [userId]);

  async function auditMetadata(userId: string, action: string): Promise<Record<string, unknown>[]> {
    const result = await app.pool.query<{ metadata: Record<string, unknown> }>(
      'SELECT metadata FROM app.audit_logs WHERE actor_id = $1 AND action = $2 ORDER BY occurred_at',
      [userId, action],
    );
    return result.rows.map((row) => row.metadata);
  }

  async function adminProvisioned(): Promise<Customer> {
    const phone = randomPhone();
    app.track(phone.normalized);
    const userId = randomUUID();
    await app.pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, NULL, 'ADMIN_PROVISIONED', 'ACTIVE', 1, now(), now())`,
      [userId, phone.normalized, await new Argon2idPasswordHasher().hash(PASSWORD)],
    );
    return { phone, password: PASSWORD, userId };
  }

  describe('L — login: response, context per app, no grants', () => {
    it('FOOD: exact response, CUSTOMER session, one audit row with safe fields only', async () => {
      const user = await newCustomer();
      const before = await sessionCount(user.userId);
      const response = await login(user);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const data = dataOf(response);
      expect(Object.keys(data)).toEqual([...IDENTITY_KEYS, 'access_token', 'session']);
      expect(data.user_id).toBe(user.userId);
      expect(data.phone_normalized).toBe(user.phone.normalized);
      expect(data.available_roles).toEqual(['CUSTOMER']);
      expect(data.active_role).toBe('CUSTOMER');
      expect(data.profile).toEqual({ full_name: 'Nguyễn Văn An', version: 1 });
      expect(data.capabilities).toEqual({ customer_access: true, shop_profile_read: false, shop_manage: false, driver_profile_read: false });
      expect(data.onboarding).toEqual({ shop: 'NOT_STARTED', driver: 'NOT_STARTED' });
      expect(data.onboarding_required).toBe(false);
      expect(data.role_selection_required).toBe(false);
      expect(Object.keys(data.session as object)).toEqual(['expires_at']);
      const expiresAt = Date.parse((data.session as { expires_at: string }).expires_at);
      expect(expiresAt).toBeGreaterThan(Date.now());

      const token = String(data.access_token);
      const sessionId = await sessionIdOfToken(app.pool, token);
      expect(await sessionRow(sessionId)).toEqual({ active_role: 'CUSTOMER', revoked: false, app: 'FOOD', platform: 'WEB' });
      expect(await sessionCount(user.userId)).toBe(before + 1);

      const [audit] = await auditMetadata(user.userId, 'client.auth.login.v1');
      expect(await auditCount(user.userId, 'client.auth.login.v1')).toBe(1);
      expect(audit).toEqual({ user_id: user.userId, session_id: sessionId, client_app: 'FOOD', binding_id: null });
      expect(JSON.stringify(audit)).not.toContain(token);
      expect(JSON.stringify(audit)).not.toContain(PASSWORD);
    });

    it('SHIP: a customer without a driver profile is CUSTOMER and asked for driver onboarding', async () => {
      const user = await newCustomer();
      const { data, sessionId } = await loginOk(user, { ...WEB_SHIP });
      expect(data.active_role).toBe('CUSTOMER');
      expect(data.onboarding_required).toBe(true);
      expect((await sessionRow(sessionId)).app).toBe('SHIP');
    });

    it('SHIP prefers DRIVER when it is selectable; FOOD never picks DRIVER or SHOP_OWNER on its own', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'DRIVER');
      await grantRole(app.pool, user.userId, 'SHOP');
      const ship = await loginOk(user, { ...WEB_SHIP });
      expect(ship.data.available_roles).toEqual(['CUSTOMER', 'SHOP_OWNER', 'DRIVER']);
      expect(ship.data.active_role).toBe('DRIVER');
      expect((await sessionRow(ship.sessionId)).active_role).toBe('DRIVER');
      expect(ship.data.onboarding_required).toBe(false);
      const food = await loginOk(user, { ...WEB_FOOD });
      expect(food.data.active_role).toBe('CUSTOMER');
      expect((await sessionRow(food.sessionId)).active_role).toBe('CUSTOMER');
    });

    it('SHIP falls back to CUSTOMER when the driver profile is CLOSED (not selectable)', async () => {
      const user = await newCustomer();
      await createDriverFor(app.pool, user.userId, { status: 'CLOSED' });
      await grantStrayRole(app.pool, user.userId, 'DRIVER');
      const { data } = await loginOk(user, { ...WEB_SHIP });
      expect(data.available_roles).toEqual(['CUSTOMER']);
      expect(data.active_role).toBe('CUSTOMER');
    });

    it('login never grants or repairs a role: a legacy account without CUSTOMER gets a roleless session', async () => {
      const legacy = await registerLegacyUser(app);
      const user: Customer = { phone: legacy.phone, password: legacy.password, userId: legacy.userId };
      const { data, sessionId } = await loginOk(user, { ...WEB_FOOD });
      expect(data.available_roles).toEqual([]);
      expect(data.active_role).toBeNull();
      expect(data.onboarding_required).toBe(true);
      expect(data.role_selection_required).toBe(false);
      expect(data.capabilities).toEqual({ customer_access: false, shop_profile_read: false, shop_manage: false, driver_profile_read: false });
      expect((await sessionRow(sessionId)).active_role).toBeNull();
      expect(await roleRows(user.userId)).toBe(0);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.customer_profiles WHERE user_id = $1::uuid', [user.userId])).toBe(0);
    });
  });

  describe('L — credentials, status, device gate and request shape', () => {
    it('wrong password, unknown phone and an administration account are one answer and create nothing', async () => {
      const user = await newCustomer();
      const admin = await adminProvisioned();
      const before = await sessionCount(user.userId);
      const wrong = await login(user, { password: OTHER_PASSWORD });
      const unknown = await login({ ...user, phone: randomPhone() });
      const administration = await login(admin);
      for (const response of [wrong, unknown, administration]) {
        expect([response.status, errorCode(response)]).toEqual([401, 'INVALID_CREDENTIALS']);
        expect(response.body.error?.message).toBe(wrong.body.error?.message);
        expect(response.body.error?.details).toEqual(wrong.body.error?.details);
      }
      expect(await sessionCount(user.userId)).toBe(before);
      expect(await sessionCount(admin.userId)).toBe(0);
      expect(await loginRecords(user.userId)).toBe(0);
    });

    it('a disabled ordinary account is ACCOUNT_DISABLED (403), creates no session and leaves a DENIED audit row', async () => {
      const user = await newCustomer();
      await setUserStatus(app.pool, user.userId, 'DISABLED');
      const before = await sessionCount(user.userId);
      const response = await login(user);
      expect([response.status, errorCode(response)]).toEqual([403, 'ACCOUNT_DISABLED']);
      expect(await sessionCount(user.userId)).toBe(before);
      expect(await loginRecords(user.userId)).toBe(0);
      await eventually(
        async () =>
          (await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE actor_id = $1 AND action = 'client.auth.login.v1' AND outcome = 'DENIED'", [user.userId])) === 1,
        'the best-effort DENIED audit row',
      );
    });

    it('requires an Idempotency-Key and the exact body {phone,password,device}', async () => {
      const user = await newCustomer();
      const before = await sessionCount(user.userId);
      const missing = await login(user, { key: null });
      expect([missing.status, errorCode(missing)]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
      expect(errorCode(await login(user, { key: 'not-a-uuid' }))).toBe('INVALID_IDEMPOTENCY_KEY');
      const extra = await app.call('POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: user.password, device: { ...WEB_FOOD }, role: 'DRIVER' },
      });
      expect(extra.status).toBe(400);
      const legacyDevice = await login(user, { device: { device_id: 'device-test-0001', platform: 'ANDROID', app: 'SHIP11' } });
      expect(legacyDevice.status).toBe(400);
      expect(await sessionCount(user.userId)).toBe(before);
    });

    it('Android password login replaces prior sessions of the same app only; replay never revives them', async () => {
      const user = await newCustomer();
      const old = await loginOk(user, ANDROID_FOOD);
      expect((await me(old.token)).status).toBe(200);
      expect(errorCode(await login(user, { device: ANDROID_FOOD, password: 'wrong-password' }))).toBe('INVALID_CREDENTIALS');
      expect((await me(old.token)).status).toBe(200);
      const ship = await loginOk(user, { ...ANDROID_FOOD, app: 'SHIP' });
      expect((await me(old.token)).status).toBe(200);
      expect((await me(ship.token)).status).toBe(200);
      const next = await loginOk(user, ANDROID_FOOD);
      expect(errorCode(await me(old.token))).toBe('SESSION_REVOKED');
      expect((await me(next.token)).status).toBe(200);
      expect((await me(ship.token)).status).toBe(200);
      expect(errorCode(await login(user, { device: ANDROID_FOOD, key: old.key }))).toBe('AUTH_RESULT_NOT_REPLAYABLE');
      const replay = await login(user, { device: ANDROID_FOOD, key: next.key });
      expect(dataOf(replay).access_token).toBe(next.token);
      expect((await app.call('GET', '/client-auth/me')).status).toBe(401);
      expect((await app.call('GET', '/driver/me/wallet', { bearer: ship.token })).status).not.toBe(200);
      expect((await logout(ship.token)).status).toBe(204);
      expect(errorCode(await me(ship.token))).toBe('SESSION_REVOKED');
      expect((await me(next.token)).status).toBe(200);
      const again = await loginOk(user, ANDROID_FOOD);
      await expireSession(app.pool, again.sessionId);
      expect(errorCode(await me(again.token))).toBe('SESSION_EXPIRED');
    });

    it('iOS password login replaces prior sessions of the same app only; replay never revives them', async () => {
      const user = await newCustomer();
      const old = await loginOk(user, IOS_FOOD);
      expect((await me(old.token)).status).toBe(200);
      const ship = await loginOk(user, { ...IOS_FOOD, app: 'SHIP' });
      expect((await me(old.token)).status).toBe(200);
      const next = await loginOk(user, IOS_FOOD);
      expect(errorCode(await me(old.token))).toBe('SESSION_REVOKED');
      expect((await me(next.token)).status).toBe(200);
      expect((await me(ship.token)).status).toBe(200);
      expect(errorCode(await login(user, { device: IOS_FOOD, key: old.key }))).toBe('AUTH_RESULT_NOT_REPLAYABLE');
      const replay = await login(user, { device: IOS_FOOD, key: next.key });
      expect(dataOf(replay).access_token).toBe(next.token);
      const row = (await app.pool.query('SELECT auth_method, platform FROM app.sessions WHERE session_id = $1', [next.sessionId])).rows[0];
      expect([row.auth_method, row.platform]).toEqual(['PASSWORD', 'IOS']);
      expect((await logout(next.token)).status).toBe(204);
      expect(errorCode(await me(next.token))).toBe('SESSION_REVOKED');
      expect((await me(ship.token)).status).toBe(200);
    });

    it('one app per device: a login on the other platform of the same app still replaces it, and the other app keeps both', async () => {
      const user = await newCustomer();
      const androidFood = await loginOk(user, ANDROID_FOOD);
      const androidShip = await loginOk(user, { ...ANDROID_FOOD, app: 'SHIP' });
      const iosFood = await loginOk(user, IOS_FOOD);
      expect(errorCode(await me(androidFood.token))).toBe('SESSION_REVOKED');
      expect((await me(iosFood.token)).status).toBe(200);
      expect((await me(androidShip.token)).status).toBe(200);
      const iosShip = await loginOk(user, { ...IOS_FOOD, app: 'SHIP' });
      expect(errorCode(await me(androidShip.token))).toBe('SESSION_REVOKED');
      expect((await me(iosShip.token)).status).toBe(200);
      expect((await me(iosFood.token)).status).toBe(200);
    });

    it('a replayed login revokes nothing more and writes no second session, audit or record', async () => {
      const user = await newCustomer();
      const food = await loginOk(user, ANDROID_FOOD);
      const ship = await loginOk(user, { ...ANDROID_FOOD, app: 'SHIP' });
      const sessions = await sessionCount(user.userId);
      const audits = await auditCount(user.userId, 'client.auth.login.v1');
      const records = await loginRecords(user.userId);
      const replay = await login(user, { device: ANDROID_FOOD, key: food.key });
      expect(replay.status).toBe(200);
      expect(dataOf(replay).access_token).toBe(food.token);
      expect((await me(food.token)).status).toBe(200);
      expect((await me(ship.token)).status).toBe(200);
      expect(await sessionCount(user.userId)).toBe(sessions);
      expect(await auditCount(user.userId, 'client.auth.login.v1')).toBe(audits);
      expect(await loginRecords(user.userId)).toBe(records);
    });

    it('two simultaneous logins of the same app leave exactly one live session of it, and the other app is untouched', async () => {
      const user = await newCustomer();
      const ship = await loginOk(user, { ...ANDROID_FOOD, app: 'SHIP' });
      const [a, b] = await Promise.all([login(user, { device: ANDROID_FOOD }), login(user, { device: IOS_FOOD })]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const live = await app.pool.query<{ session_id: string }>(
        "SELECT session_id FROM app.sessions WHERE user_id = $1::uuid AND app = 'FOOD' AND revoked_at IS NULL",
        [user.userId],
      );
      expect(live.rows).toHaveLength(1);
      const statuses = [(await me(String(dataOf(a).access_token))).status, (await me(String(dataOf(b).access_token))).status].sort();
      expect(statuses).toEqual([200, 401]);
      expect((await me(ship.token)).status).toBe(200);
    });

    it('a failure after the revoke rolls the whole login back: nothing is half revoked and the old sessions still work', async () => {
      const user = await newCustomer();
      const food = await loginOk(user, ANDROID_FOOD);
      const ship = await loginOk(user, { ...ANDROID_FOOD, app: 'SHIP' });
      const sessions = await sessionCount(user.userId);
      const repository = app.running.app.get<SessionRepository>(SessionRepository, { strict: false });
      const spy = jest.spyOn(repository, 'create').mockRejectedValueOnce(new Error('session insert failed'));
      try {
        const failed = await login(user, { device: ANDROID_FOOD });
        expect(failed.status).toBeGreaterThanOrEqual(500);
      } finally {
        spy.mockRestore();
      }
      expect(await sessionCount(user.userId)).toBe(sessions);
      expect((await me(food.token)).status).toBe(200);
      expect((await me(ship.token)).status).toBe(200);
    });

    it('login quota survives device/app changes and expiry restores credential login', async () => {
      const user = await newCustomer();
      const bucket = app.config.auth!.otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.client-login.v1', user.phone.normalized]));
      await app.pool.query('INSERT INTO app.client_login_limits (bucket_key, window_started_at, attempts) VALUES ($1, clock_timestamp(), 30)', [bucket]);
      const limited = await login(user, { device: { ...ANDROID_FOOD, device_id: 'another-untrusted-id', app: 'SHIP' } });
      expect([limited.status, errorCode(limited)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
      await app.pool.query("UPDATE app.client_login_limits SET window_started_at = clock_timestamp() - interval '61 seconds' WHERE bucket_key = $1", [bucket]);
      expect((await login(user, { device: ANDROID_FOOD })).status).toBe(200);
    });

    it('five wrong passwords in a row lock the phone (even for the right password), the lock ends after its time and a right password resets the count', async () => {
      await app.pool.query('DELETE FROM app.client_login_failures');
      const user = await newCustomer();
      const bucket = app.config.auth!.otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.client-login.phone-failures.v1', user.phone.normalized]));
      const failuresOf = async () =>
        (await app.pool.query<{ failures: number; lock_rounds: number }>('SELECT failures, lock_rounds FROM app.client_login_failures WHERE bucket_key = $1', [bucket])).rows[0];
      for (let i = 0; i < 4; i += 1) {
        expect(errorCode(await login(user, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
      }
      expect(await failuresOf()).toEqual({ failures: 4, lock_rounds: 0 });
      expect((await login(user)).status).toBe(200);
      expect(await failuresOf()).toBeUndefined();
      for (let i = 0; i < 5; i += 1) {
        expect(errorCode(await login(user, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
      }
      const locked = await login(user);
      expect([locked.status, errorCode(locked)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
      const firstLock = (await app.pool.query<{ seconds: number }>(
        'SELECT extract(epoch FROM locked_until - clock_timestamp())::float8 AS seconds FROM app.client_login_failures WHERE bucket_key = $1',
        [bucket],
      )).rows[0]?.seconds as number;
      expect(firstLock).toBeGreaterThan(880);
      expect(firstLock).toBeLessThanOrEqual(900);
      await app.pool.query("UPDATE app.client_login_failures SET locked_until = clock_timestamp() - interval '1 second' WHERE bucket_key = $1", [bucket]);
      for (let i = 0; i < 5; i += 1) {
        expect(errorCode(await login(user, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
      }
      expect(errorCode(await login(user))).toBe('LOGIN_RATE_LIMITED');
      const second = (await app.pool.query<{ seconds: number; lock_rounds: number }>(
        'SELECT extract(epoch FROM locked_until - clock_timestamp())::float8 AS seconds, lock_rounds FROM app.client_login_failures WHERE bucket_key = $1',
        [bucket],
      )).rows[0];
      expect(second?.lock_rounds).toBe(2);
      expect(second?.seconds).toBeGreaterThan(1780);
      await app.pool.query("UPDATE app.client_login_failures SET locked_until = clock_timestamp() - interval '1 second' WHERE bucket_key = $1", [bucket]);
      expect((await login(user)).status).toBe(200);
      expect(await failuresOf()).toBeUndefined();
      await app.pool.query('DELETE FROM app.client_login_failures');
    });

    it('an unknown phone is locked exactly like a registered one, so the lock tells nothing about the account', async () => {
      await app.pool.query('DELETE FROM app.client_login_failures');
      const ghost: Customer = { phone: randomPhone(), password: PASSWORD, userId: randomUUID() };
      for (let i = 0; i < 5; i += 1) {
        expect(errorCode(await login(ghost, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
      }
      const locked = await login(ghost);
      expect([locked.status, errorCode(locked)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
      await app.pool.query('DELETE FROM app.client_login_failures');
    });

    it('thirty wrong passwords from one address lock that address for every phone for fifteen minutes', async () => {
      await app.pool.query('DELETE FROM app.client_login_failures');
      try {
        for (let round = 0; round < 10; round += 1) {
          const victim: Customer = { phone: randomPhone(), password: PASSWORD, userId: randomUUID() };
          for (let i = 0; i < 3; i += 1) {
            expect(errorCode(await login(victim, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
          }
        }
        const user = await newCustomer();
        const blocked = await login(user);
        expect([blocked.status, errorCode(blocked)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
        await app.pool.query("UPDATE app.client_login_failures SET locked_until = clock_timestamp() - interval '1 second' WHERE locked_until IS NOT NULL");
        expect((await login(user)).status).toBe(200);
      } finally {
        await app.pool.query('DELETE FROM app.client_login_failures');
      }
    });

    describe('concurrent login failures', () => {
      const limiter = (): ClientLoginLimiter => app.running.app.get(ClientLoginLimiter, { strict: false });
      const transactions = (): TransactionManager => app.running.app.get(TransactionManager, { strict: false });
      const phoneBucket = (normalized: string) =>
        app.config.auth!.otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.client-login.phone-failures.v1', normalized]));
      const ipBucket = (ip: string) => app.config.auth!.otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.client-login.ip-failures.v1', ip]));
      const ghost = (): Customer => ({ phone: randomPhone(), password: PASSWORD, userId: randomUUID() });

      async function lockOf(bucket: string) {
        return (await app.pool.query<{ failures: number; lock_rounds: number; seconds: number | null }>(
          `SELECT failures, lock_rounds, extract(epoch FROM locked_until - clock_timestamp())::float8 AS seconds
             FROM app.client_login_failures WHERE bucket_key = $1`,
          [bucket],
        )).rows[0];
      }

      async function admitAll(count: number, phoneOf: (index: number) => string, ip: string) {
        const results = await Promise.allSettled(Array.from({ length: count }, (_, index) => limiter().admit(phoneOf(index), ip)));
        const admitted = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
        const refused = results.flatMap((result) => (result.status === 'rejected' ? [errorCodeOf(result.reason)] : []));
        return { admitted, refused };
      }

      function errorCodeOf(reason: unknown): string {
        return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : 'UNKNOWN';
      }

      async function lockedRows(): Promise<number> {
        return countRows(app.pool, 'SELECT 1 FROM app.client_login_failures WHERE locked_until > clock_timestamp()');
      }

      async function ageInFlight(): Promise<void> {
        await app.pool.query(
          `UPDATE app.client_login_failures
              SET window_started_at = window_started_at - interval '121 seconds', updated_at = updated_at - interval '121 seconds'
            WHERE locked_until IS NULL`,
        );
      }

      it('two wrong logins sent together count twice and leave no place held', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const user = await newCustomer();
          const responses = await Promise.all([login(user, { password: 'Wrong-Password-1' }), login(user, { password: 'Wrong-Password-1' })]);
          expect(responses.map((response) => errorCode(response))).toEqual(['INVALID_CREDENTIALS', 'INVALID_CREDENTIALS']);
          expect(await lockOf(phoneBucket(user.phone.normalized))).toEqual({ failures: 2, lock_rounds: 0, seconds: null });
          const next = await admitAll(5, () => user.phone.normalized, '203.0.113.12');
          expect(next.admitted).toHaveLength(3);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('a password reset clears the phone and the places of attempts still running, so their late failure counts for nothing', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phone = randomPhone().normalized;
          const running = (await admitAll(2, () => phone, '203.0.113.14')).admitted;
          await transactions().withTransaction((context) => limiter().clearPhoneFailures(context, phone));
          expect(await limiter().settle(running[0] as LoginAttempt, 'FAILURE')).toBe(true);
          expect(await limiter().settle(running[1] as LoginAttempt, 'SUCCESS')).toBe(false);
          expect((await lockOf(phoneBucket(phone)))?.failures ?? 0).toBe(0);
          expect(await lockedRows()).toBe(0);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('a login that starts while a reset is still open waits for it, then reads the new state', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phone = randomPhone().normalized;
          const order: string[] = [];
          let release: () => void = () => undefined;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let holding: () => void = () => undefined;
          const held = new Promise<void>((resolve) => {
            holding = resolve;
          });
          const reset = transactions().withTransaction(async (context) => {
            await limiter().clearPhoneFailures(context, phone);
            holding();
            await gate;
            order.push('reset-done');
          });
          await held;
          const admit = limiter().admit(phone, '203.0.113.15').then((attempt) => {
            order.push('admitted');
            return attempt;
          });
          let attempt: LoginAttempt | undefined;
          try {
            await eventually(async () => (await rowLockWaitersRunning(app.pool, '%client_login_failures%')) >= 1, 'the login waits on the phone bucket row lock');
            expect(order).toEqual([]);
          } finally {
            release();
            await reset;
            attempt = await admit;
          }
          expect(order).toEqual(['reset-done', 'admitted']);
          expect(await limiter().settle(attempt as LoginAttempt, 'FAILURE')).toBe(true);
          expect((await lockOf(phoneBucket(phone)))?.failures).toBe(1);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it.each(['ABORTED', 'SUCCESS', 'FAILURE'] as const)(
        'an attempt past 120 seconds that settles late as %s frees nobody else\'s place and opens no sixth one',
        async (outcome) => {
          await app.pool.query('DELETE FROM app.client_login_failures');
          try {
            const phone = randomPhone().normalized;
            const expired = (await admitAll(1, () => phone, '203.0.113.13')).admitted[0] as LoginAttempt;
            await ageInFlight();
            const fresh = await admitAll(5, () => phone, '203.0.113.13');
            expect(fresh.admitted).toHaveLength(5);
            expect(await limiter().settle(expired, outcome)).toBe(false);
            await expect(limiter().admit(phone, '203.0.113.13')).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED' });
            expect((await lockOf(phoneBucket(phone)))?.failures).toBe(outcome === 'FAILURE' ? 1 : 0);
            for (const attempt of fresh.admitted) expect(await limiter().settle(attempt, 'ABORTED')).toBe(true);
          } finally {
            await app.pool.query('DELETE FROM app.client_login_failures');
          }
        },
      );

      it('a right password whose check outlives its place signs nobody in and can simply be sent again', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        const hasher = app.running.app.get<Argon2idPasswordHasher>(PASSWORD_HASHER, { strict: false });
        const verify = hasher.verify.bind(hasher);
        const spy = jest.spyOn(hasher, 'verify').mockImplementationOnce(async (hash, password) => {
          await ageInFlight();
          return verify(hash, password);
        });
        try {
          const user = await newCustomer();
          const late = await login(user);
          expect([late.status, errorCode(late)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
          expect((await login(user)).status).toBe(200);
        } finally {
          spy.mockRestore();
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('an attempt that settles late releases only its own place, never the ones taken after it', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phone = randomPhone().normalized;
          const expired = (await admitAll(1, () => phone, '203.0.113.14')).admitted[0] as LoginAttempt;
          await ageInFlight();
          const fresh = (await admitAll(5, () => phone, '203.0.113.14')).admitted;
          const keys = fresh.flatMap((attempt) => attempt.places);
          expect(keys).toHaveLength(10);
          expect(new Set([...expired.places, ...keys]).size).toBe(12);
          expect(new Set([...expired.places, ...keys].map((key) => String(key).slice(32))).size).toBe(12);
          expect(await limiter().settle(expired, 'ABORTED')).toBe(false);
          expect(await countRows(app.pool, 'SELECT 1 FROM app.client_login_failures WHERE bucket_key = ANY($1::varchar[])', [keys])).toBe(10);
          for (const attempt of fresh) expect(await limiter().settle(attempt, 'ABORTED')).toBe(true);
          expect(await countRows(app.pool, 'SELECT 1 FROM app.client_login_failures WHERE bucket_key = ANY($1::varchar[])', [keys])).toBe(0);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it.each([
        ['a new session', 'phone'],
        ['a new session', 'address'],
        ['a replayed session', 'phone'],
      ] as const)(
        'a right password gets %s refused when an expired wrong attempt locks the %s before it completes',
        async (session, locked) => {
          await app.pool.query('DELETE FROM app.client_login_failures');
          const hasher = app.running.app.get<Argon2idPasswordHasher>(PASSWORD_HASHER, { strict: false });
          const verify = hasher.verify.bind(hasher);
          const admit = jest.spyOn(limiter(), 'admit');
          const spies: Array<{ mockRestore(): void }> = [admit];
          try {
            const user = await newCustomer();
            const key = randomUUID();
            if (session === 'a replayed session') expect((await login(user, { key })).status).toBe(200);
            const wrongLogins = locked === 'phone' ? 4 : 1;
            for (let index = 0; index < wrongLogins; index += 1) {
              expect(errorCode(await login(user, { password: 'Wrong-Password-1' }))).toBe('INVALID_CREDENTIALS');
            }
            const ip = String(admit.mock.calls[0]?.[1]);
            if (locked === 'address') {
              for (let index = 0; index < 28; index += 1) {
                await limiter().settle(await limiter().admit(randomPhone().normalized, ip), 'FAILURE');
              }
            }
            const slow = await limiter().admit(locked === 'phone' ? user.phone.normalized : randomPhone().normalized, ip);
            await ageInFlight();
            expect(await lockedRows()).toBe(0);
            const sessionsBefore = await countRows(app.pool, 'SELECT 1 FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL', [user.userId]);
            spies.push(
              jest.spyOn(hasher, 'verify').mockImplementationOnce(async (hash, password) => {
                await limiter().settle(slow, 'FAILURE');
                return verify(hash, password);
              }),
            );
            const right = await login(user, { key });
            expect([right.status, errorCode(right)]).toEqual([429, 'LOGIN_RATE_LIMITED']);
            expect(await lockedRows()).toBe(1);
            expect(await countRows(app.pool, 'SELECT 1 FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL', [user.userId])).toBe(sessionsBefore);
          } finally {
            for (const spy of spies) spy.mockRestore();
            await app.pool.query('DELETE FROM app.client_login_failures');
          }
        },
      );

      it('twenty-five wrong passwords that pass the check together verify at most five and open exactly one 15-minute round', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phone = randomPhone().normalized;
          const { admitted, refused } = await admitAll(25, () => phone, '203.0.113.10');
          expect(admitted).toHaveLength(5);
          expect(refused).toEqual(Array.from({ length: 20 }, () => 'LOGIN_RATE_LIMITED'));
          await Promise.all(admitted.map((attempt) => limiter().settle(attempt, 'FAILURE')));
          const lock = await lockOf(phoneBucket(phone));
          expect([lock?.failures, lock?.lock_rounds]).toEqual([0, 1]);
          expect(lock?.seconds).toBeGreaterThan(880);
          expect(lock?.seconds).toBeLessThanOrEqual(900);
          await expect(limiter().admit(phone, '203.0.113.10')).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED' });
          await app.pool.query("UPDATE app.client_login_failures SET locked_until = clock_timestamp() - interval '1 second' WHERE bucket_key = $1", [phoneBucket(phone)]);
          const second = await admitAll(25, () => phone, '203.0.113.10');
          expect(second.admitted).toHaveLength(5);
          await Promise.all(second.admitted.map((attempt) => limiter().settle(attempt, 'FAILURE')));
          const secondLock = await lockOf(phoneBucket(phone));
          expect([secondLock?.failures, secondLock?.lock_rounds]).toEqual([0, 2]);
          expect(secondLock?.seconds).toBeGreaterThan(1780);
          expect(secondLock?.seconds).toBeLessThanOrEqual(1800);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('twenty-five parallel wrong logins over HTTP: five INVALID_CREDENTIALS, the rest LOGIN_RATE_LIMITED, one round of 15 minutes', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const user = await newCustomer();
          const responses = await Promise.all(Array.from({ length: 25 }, () => login(user, { password: 'Wrong-Password-1' })));
          const codes = responses.map((response) => errorCode(response));
          expect(codes.filter((code) => code === 'INVALID_CREDENTIALS')).toHaveLength(5);
          expect(codes.filter((code) => code === 'LOGIN_RATE_LIMITED')).toHaveLength(20);
          const lock = await lockOf(phoneBucket(user.phone.normalized));
          expect([lock?.failures, lock?.lock_rounds]).toEqual([0, 1]);
          expect(lock?.seconds).toBeGreaterThan(880);
          expect(lock?.seconds).toBeLessThanOrEqual(900);
          expect(errorCode(await login(user))).toBe('LOGIN_RATE_LIMITED');
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('right and wrong passwords in flight together: the right one clears only the count before it, never a lock, and no round is opened early', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phone = randomPhone().normalized;
          const { admitted } = await admitAll(5, () => phone, '203.0.113.11');
          expect(admitted).toHaveLength(5);
          const [w1, w2, right, w3, w4] = admitted as [LoginAttempt, LoginAttempt, LoginAttempt, LoginAttempt, LoginAttempt];
          await limiter().settle(w1, 'FAILURE');
          await limiter().settle(w2, 'FAILURE');
          await limiter().settle(right, 'SUCCESS');
          expect(await lockOf(phoneBucket(phone))).toBeUndefined();
          await limiter().settle(w3, 'FAILURE');
          await limiter().settle(w4, 'FAILURE');
          expect(await lockOf(phoneBucket(phone))).toEqual({ failures: 2, lock_rounds: 0, seconds: null });

          const more = await admitAll(5, () => phone, '203.0.113.11');
          expect(more.admitted).toHaveLength(3);
          const [a, b, late] = more.admitted as [LoginAttempt, LoginAttempt, LoginAttempt];
          await limiter().settle(a, 'FAILURE');
          await limiter().settle(b, 'FAILURE');
          expect(await lockOf(phoneBucket(phone))).toEqual({ failures: 4, lock_rounds: 0, seconds: null });
          await limiter().settle(late, 'SUCCESS');
          expect(await lockOf(phoneBucket(phone))).toBeUndefined();

          await app.pool.query(
            `INSERT INTO app.client_login_failures (bucket_key, failures, lock_rounds, window_started_at, locked_until, updated_at)
             VALUES ($1, 0, 1, clock_timestamp(), clock_timestamp() + interval '900 seconds', clock_timestamp())`,
            [phoneBucket(phone)],
          );
          await limiter().settle({ phoneKey: phoneBucket(phone), ipKey: ipBucket('203.0.113.11'), places: [] }, 'SUCCESS');
          await limiter().settle({ phoneKey: phoneBucket(phone), ipKey: ipBucket('203.0.113.11'), places: [] }, 'FAILURE');
          const kept = await lockOf(phoneBucket(phone));
          expect([kept?.failures, kept?.lock_rounds]).toEqual([0, 1]);
          expect(kept?.seconds).toBeGreaterThan(880);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('right and wrong logins in parallel over HTTP: the right one signs in and nothing is locked', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const user = await newCustomer();
          const responses = await Promise.all([
            login(user, { password: 'Wrong-Password-1' }),
            login(user, { password: 'Wrong-Password-1' }),
            login(user),
            login(user, { password: 'Wrong-Password-1' }),
            login(user, { password: 'Wrong-Password-1' }),
          ]);
          expect(responses.map((response) => response.status)).toEqual([401, 401, 200, 401, 401]);
          expect(await lockedRows()).toBe(0);
          const row = await lockOf(phoneBucket(user.phone.normalized));
          expect(row?.lock_rounds ?? 0).toBe(0);
          expect(row?.failures ?? 0).toBeLessThanOrEqual(4);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('many phones on one address in parallel: thirty attempts are verified, the rest refused, and the address is locked once for 15 minutes', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const phones = Array.from({ length: 12 }, () => randomPhone().normalized);
          const { admitted, refused } = await admitAll(40, (index) => phones[index % phones.length] as string, '198.51.100.20');
          expect(admitted).toHaveLength(30);
          expect(refused).toEqual(Array.from({ length: 10 }, () => 'LOGIN_RATE_LIMITED'));
          await Promise.all(admitted.map((attempt) => limiter().settle(attempt, 'FAILURE')));
          const lock = await lockOf(ipBucket('198.51.100.20'));
          expect([lock?.failures, lock?.lock_rounds]).toEqual([0, 1]);
          expect(lock?.seconds).toBeGreaterThan(880);
          expect(lock?.seconds).toBeLessThanOrEqual(900);
          await expect(limiter().admit(randomPhone().normalized, '198.51.100.20')).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED' });
          expect((await limiter().admit(randomPhone().normalized, '198.51.100.21')).ipKey).toBe(ipBucket('198.51.100.21'));
          for (const phone of phones) {
            expect((await lockOf(phoneBucket(phone)))?.lock_rounds ?? 0).toBe(0);
          }
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('many phones on one address in parallel over HTTP: exactly thirty INVALID_CREDENTIALS, then the address is locked for a right password too', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const user = await newCustomer();
          const ghosts = Array.from({ length: 10 }, ghost);
          const responses = await Promise.all(Array.from({ length: 40 }, (_, index) => login(ghosts[index % ghosts.length] as Customer, { password: 'Wrong-Password-1' })));
          const codes = responses.map((response) => errorCode(response));
          expect(codes.filter((code) => code === 'INVALID_CREDENTIALS')).toHaveLength(30);
          expect(codes.filter((code) => code === 'LOGIN_RATE_LIMITED')).toHaveLength(10);
          expect(await lockedRows()).toBe(1);
          expect(errorCode(await login(user))).toBe('LOGIN_RATE_LIMITED');
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('three addresses in one /24 wrong-passwording the same phone share only the phone count: the phone locks at the fifth failure and no address is locked', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const addresses = ['203.0.113.10', '203.0.113.11', '203.0.113.12'];
          const phone = randomPhone().normalized;
          for (const address of [addresses[0], addresses[1], addresses[2], addresses[0], addresses[1]] as string[]) {
            await limiter().settle(await limiter().admit(phone, address), 'FAILURE');
          }
          const phoneLock = await lockOf(phoneBucket(phone));
          expect([phoneLock?.failures, phoneLock?.lock_rounds]).toEqual([0, 1]);
          expect(phoneLock?.seconds).toBeGreaterThan(880);
          expect(phoneLock?.seconds).toBeLessThanOrEqual(900);
          for (const address of [...addresses, '203.0.113.13']) {
            await expect(limiter().admit(phone, address)).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED' });
          }
          for (const address of addresses) {
            expect((await lockOf(ipBucket(address)))?.lock_rounds ?? 0).toBe(0);
            expect((await limiter().admit(randomPhone().normalized, address)).ipKey).toBe(ipBucket(address));
          }
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('thirty wrong passwords spread over three addresses of one /24 lock none of them: the address limit is per address, not per /24', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        try {
          const addresses = ['203.0.113.20', '203.0.113.21', '203.0.113.22'];
          for (const address of addresses) {
            for (let i = 0; i < 10; i += 1) {
              await limiter().settle(await limiter().admit(randomPhone().normalized, address), 'FAILURE');
            }
          }
          expect(await lockedRows()).toBe(0);
          for (const address of addresses) {
            const probe = await limiter().admit(randomPhone().normalized, address);
            expect(probe.ipKey).toBe(ipBucket(address));
            await limiter().settle(probe, 'ABORTED');
          }
          for (let i = 0; i < 20; i += 1) {
            await limiter().settle(await limiter().admit(randomPhone().normalized, addresses[0] as string), 'FAILURE');
          }
          await expect(limiter().admit(randomPhone().normalized, addresses[0] as string)).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED' });
          expect((await limiter().admit(randomPhone().normalized, addresses[1] as string)).ipKey).toBe(ipBucket(addresses[1] as string));
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });

      it('the address window slides: thirty wrong passwords within the last 15 minutes lock it across the boundary, a right login keeps the history', async () => {
        await app.pool.query('DELETE FROM app.client_login_failures');
        const age = (seconds: number) =>
          app.pool.query('UPDATE app.client_login_failures SET window_started_at = window_started_at - make_interval(secs => $1::double precision)', [seconds]);
        let victim = ghost();
        let used = 0;
        const wrong = async () => {
          if (used === 4) {
            victim = ghost();
            used = 0;
          }
          used += 1;
          return errorCode(await login(victim, { password: 'Wrong-Password-1' }));
        };
        try {
          const user = await newCustomer();
          expect(await wrong()).toBe('INVALID_CREDENTIALS');
          await age(899);
          for (let i = 0; i < 14; i += 1) {
            expect(await wrong()).toBe('INVALID_CREDENTIALS');
          }
          expect((await login(user)).status).toBe(200);
          for (let i = 0; i < 14; i += 1) {
            expect(await wrong()).toBe('INVALID_CREDENTIALS');
          }
          await age(2);
          expect(await wrong()).toBe('INVALID_CREDENTIALS');
          expect(await lockedRows()).toBe(0);
          expect(await wrong()).toBe('INVALID_CREDENTIALS');
          expect(await lockedRows()).toBe(1);
          expect(await wrong()).toBe('LOGIN_RATE_LIMITED');
          expect(errorCode(await login(user))).toBe('LOGIN_RATE_LIMITED');
          const lock = (await app.pool.query<{ lock_rounds: number; seconds: number }>(
            'SELECT lock_rounds, extract(epoch FROM locked_until - clock_timestamp())::float8 AS seconds FROM app.client_login_failures WHERE locked_until > clock_timestamp()',
          )).rows[0];
          expect(lock?.lock_rounds).toBe(1);
          expect(lock?.seconds).toBeGreaterThan(880);
          expect(lock?.seconds).toBeLessThanOrEqual(900);
        } finally {
          await app.pool.query('DELETE FROM app.client_login_failures');
        }
      });
    });

    it('legacy native token cannot become Bearer-only through client headers; session mode is immutable', async () => {
      const user = await newCustomer();
      const legacy = await loginOk(user);
      await app.pool.query("UPDATE app.sessions SET platform = 'ANDROID' WHERE session_id = $1", [legacy.sessionId]);
      for (const headers of [{} as Record<string, string>, { 'x-session-auth-method': 'PASSWORD', 'x-device-id': ANDROID_FOOD.device_id }]) {
        const denied = await app.call('GET', '/client-auth/me', { bearer: legacy.token, headers });
        expect(denied.status).toBeGreaterThanOrEqual(400);
      }
      const next = await loginOk(user, ANDROID_FOOD);
      await expect(app.pool.query("UPDATE app.sessions SET auth_method = 'LEGACY_DEVICE_PROOF' WHERE session_id = $1", [next.sessionId])).rejects.toThrow('immutable');
      expect((await me(next.token)).status).toBe(200);
      expect(errorCode(await me(legacy.token))).toBe('SESSION_REVOKED');
    });

    for (const [label, override] of [
      ['production', { appEnv: 'production' }],
      ['non-loopback bind in test', { host: '0.0.0.0' }],
    ] as const) {
      it(`WEB in ${label} answers DEVICE_PROOF_REQUIRED (403); a LOCAL_WEB session is not served there either`, async () => {
        const user = await newCustomer();
        const issued = await loginOk(user);
        const gated = await startAuthApp({}, { configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY }, ...override } as never });
        try {
          const before = await sessionCount(user.userId);
          const response = await login(user, { target: gated });
          expect([response.status, errorCode(response)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
          expect(await sessionCount(user.userId)).toBe(before);
          const served = await me(issued.token, gated);
          expect([served.status, errorCode(served)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
          const left = await gated.call('POST', '/client-auth/logout', { bearer: issued.token, body: {} });
          expect([left.status, errorCode(left)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
          expect((await sessionRow(issued.sessionId)).revoked).toBe(false);
        } finally {
          await gated.close();
        }
      });
    }
  });

  describe('L — recheck under the user lock', () => {
    async function loginBlockedAtUserLock(user: Customer, mutate: (holder: LockHolder) => Promise<void>) {
      const holder = await LockHolder.begin(app.pool);
      try {
        await holder.query('SELECT 1 FROM app.users WHERE user_id = $1::uuid FOR UPDATE', [user.userId]);
        const pending = login(user);
        await eventually(async () => (await rowLockWaiters(app.pool)) >= 1, 'the login waits on the user row lock');
        await mutate(holder);
        await holder.commit();
        return await pending;
      } finally {
        await holder.rollback();
      }
    }

    it('an account disabled while the password was being verified creates no session', async () => {
      const user = await newCustomer();
      const before = await sessionCount(user.userId);
      const response = await loginBlockedAtUserLock(user, (holder) =>
        holder.query("UPDATE app.users SET status = 'DISABLED', updated_at = clock_timestamp() WHERE user_id = $1::uuid", [user.userId]),
      );
      expect([response.status, errorCode(response)]).toEqual([403, 'ACCOUNT_DISABLED']);
      expect(await sessionCount(user.userId)).toBe(before);
    });

    it('a password changed while it was being verified creates no session (the verified hash is no longer current)', async () => {
      const user = await newCustomer();
      const before = await sessionCount(user.userId);
      const replacement = await new Argon2idPasswordHasher().hash(OTHER_PASSWORD);
      const response = await loginBlockedAtUserLock(user, (holder) =>
        holder.query('UPDATE app.users SET password_hash = $2, updated_at = clock_timestamp() WHERE user_id = $1::uuid', [user.userId, replacement]),
      );
      expect([response.status, errorCode(response)]).toEqual([401, 'INVALID_CREDENTIALS']);
      expect(await sessionCount(user.userId)).toBe(before);
      expect(await loginRecords(user.userId)).toBe(0);
    });

    it('a REPLAY whose verified password hash changed while it waited for the lock is INVALID_CREDENTIALS and returns no token', async () => {
      const user = await newCustomer();
      const first = await loginOk(user);
      const sessions = await sessionCount(user.userId);
      const audits = await auditCount(user.userId, 'client.auth.login.v1');
      const replacement = await new Argon2idPasswordHasher().hash(OTHER_PASSWORD);

      const holder = await LockHolder.begin(app.pool);
      let response: Awaited<ReturnType<typeof login>>;
      try {
        await holder.query('SELECT 1 FROM app.users WHERE user_id = $1::uuid FOR UPDATE', [user.userId]);
        const pending = login(user, { key: first.key });
        await eventually(async () => (await rowLockWaiters(app.pool)) >= 1, 'the replay waits on the user row lock');
        await holder.query('UPDATE app.users SET password_hash = $2, updated_at = clock_timestamp() WHERE user_id = $1::uuid', [user.userId, replacement]);
        await holder.commit();
        response = await pending;
      } finally {
        await holder.rollback();
      }

      expect([response.status, errorCode(response)]).toEqual([401, 'INVALID_CREDENTIALS']);
      expect(response.text).not.toContain(String(first.data.access_token));
      expect((await me(first.token)).status).toBe(200);
      expect(await sessionCount(user.userId)).toBe(sessions);
      expect(await auditCount(user.userId, 'client.auth.login.v1')).toBe(audits);
    });
  });

  describe('L — replay', () => {
    it('same key and body: the ORIGINAL token and expiry, no second session, no second audit row', async () => {
      const user = await newCustomer();
      const first = await loginOk(user);
      const count = await sessionCount(user.userId);
      const replay = await login(user, { key: first.key });
      expect(replay.status).toBe(200);
      expect(dataOf(replay).access_token).toBe(first.data.access_token);
      expect(dataOf(replay).session).toEqual(first.data.session);
      expect(await sessionCount(user.userId)).toBe(count);
      expect(await auditCount(user.userId, 'client.auth.login.v1')).toBe(1);
    });

    it('serves the CURRENT identity, never a snapshot: roles granted after the login appear in the replay', async () => {
      const user = await newCustomer();
      const first = await loginOk(user);
      expect(first.data.available_roles).toEqual(['CUSTOMER']);
      await grantRole(app.pool, user.userId, 'SHOP');
      const replay = dataOf(await login(user, { key: first.key }));
      expect(replay.access_token).toBe(first.data.access_token);
      expect(replay.available_roles).toEqual(['CUSTOMER', 'SHOP_OWNER']);
      expect((replay.capabilities as Record<string, boolean>).shop_manage).toBe(true);
    });

    it('a context switched after the login is reflected in the replay and is not undone by it', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'SHOP');
      const first = await loginOk(user);
      expect((await switchContext(first.token, 'SHOP_OWNER')).status).toBe(200);
      const replay = dataOf(await login(user, { key: first.key }));
      expect(replay.active_role).toBe('SHOP_OWNER');
      expect((await sessionRow(first.sessionId)).active_role).toBe('SHOP');
    });

    it('the same key with another body is IDEMPOTENCY_KEY_REUSED; with a wrong password it is only INVALID_CREDENTIALS', async () => {
      const user = await newCustomer();
      const first = await loginOk(user);
      const other = await login(user, { key: first.key, device: { ...WEB_FOOD, device_id: 'web-food-0002' } });
      expect([other.status, errorCode(other)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
      const wrong = await login(user, { key: first.key, password: OTHER_PASSWORD });
      expect([wrong.status, errorCode(wrong)]).toEqual([401, 'INVALID_CREDENTIALS']);
      expect(wrong.text).not.toContain(String(first.data.access_token));
    });

    for (const [label, invalidate] of [
      ['logged out', async (_user: Customer, token: string) => void expect((await logout(token)).status).toBe(204)],
      ['expired', async (_user: Customer, token: string) => expireSession(app.pool, await sessionIdOfToken(app.pool, token))],
      ['disabled', async (user: Customer) => setUserStatus(app.pool, user.userId, 'DISABLED')],
    ] as const) {
      it(`a session that is ${label} is AUTH_RESULT_NOT_REPLAYABLE (409) and the token is not returned`, async () => {
        const user = await newCustomer();
        const first = await loginOk(user);
        await invalidate(user, first.token);
        const replay = await login(user, { key: first.key });
        expect([replay.status, errorCode(replay)]).toEqual([409, 'AUTH_RESULT_NOT_REPLAYABLE']);
        expect(replay.body.error?.message).toBe(NOT_REPLAYABLE_MESSAGE);
        expect(replay.body.error?.details).toEqual({});
        expect(replay.text).not.toContain(String(first.data.access_token));
      });
    }

    it('concurrent same-key logins create ONE session; different keys create two independent ones', async () => {
      const user = await newCustomer();
      const before = await sessionCount(user.userId);
      const key = randomUUID();
      const [a, b] = await Promise.all([login(user, { key }), login(user, { key })]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(dataOf(a).access_token).toBe(dataOf(b).access_token);
      expect(await sessionCount(user.userId)).toBe(before + 1);

      const first = await loginOk(user);
      const second = await loginOk(user);
      expect(first.token).not.toBe(second.token);
      expect((await me(first.token)).status).toBe(200);
      expect((await me(second.token)).status).toBe(200);
    });
  });

  describe('M — GET /me', () => {
    it('answers the identity and the session expiry, never a token, and writes nothing', async () => {
      const user = await newCustomer();
      const issued = await loginOk(user);
      const audits = await countRows(app.pool, 'SELECT 1 FROM app.audit_logs WHERE actor_id = $1', [user.userId]);
      const response = await me(issued.token);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const data = dataOf(response);
      expect(Object.keys(data)).toEqual([...IDENTITY_KEYS, 'session']);
      expect(data.session).toEqual(issued.data.session);
      expect(data.active_role).toBe('CUSTOMER');
      expect(response.text).not.toContain(issued.token);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.audit_logs WHERE actor_id = $1', [user.userId])).toBe(audits);
    });

    it('reports the CURRENT state: a stale active context is null and is not rewritten by a GET', async () => {
      const user = await newCustomer();
      const issued = await loginOk(user);
      await app.pool.query("UPDATE app.sessions SET active_role = 'DRIVER' WHERE session_id = $1::uuid", [issued.sessionId]);
      const data = dataOf(await me(issued.token));
      expect(data.available_roles).toEqual(['CUSTOMER']);
      expect(data.active_role).toBeNull();
      expect(data.role_selection_required).toBe(true);
      expect((await sessionRow(issued.sessionId)).active_role).toBe('DRIVER');
    });

    it('refuses an unknown, malformed, revoked, expired or disabled session', async () => {
      const user = await newCustomer();
      const revoked = await loginOk(user);
      const expired = await loginOk(user);
      const disabled = await loginOk(user);
      expect((await logout(revoked.token)).status).toBe(204);
      await expireSession(app.pool, expired.sessionId);
      await setUserStatus(app.pool, user.userId, 'DISABLED');
      const results = [
        await app.call('GET', '/client-auth/me'),
        await app.call('GET', '/client-auth/me', { headers: { authorization: 'Bearer short' } }),
        await me('A'.repeat(43)),
        await me(revoked.token),
        await me(expired.token),
        await me(disabled.token),
      ];
      expect(results.map((r) => [r.status, errorCode(r)])).toEqual([
        [401, 'SESSION_INVALID'],
        [401, 'SESSION_INVALID'],
        [401, 'SESSION_INVALID'],
        [401, 'SESSION_REVOKED'],
        [401, 'SESSION_EXPIRED'],
        [403, 'ACCOUNT_DISABLED'],
      ]);
    });
  });

  describe('C — POST /context', () => {
    it('switches only this session, stores SHOP for SHOP_OWNER, audits once and leaves the other app alone', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'SHOP');
      const food = await loginOk(user, { ...WEB_FOOD });
      const ship = await loginOk(user, { ...WEB_SHIP });
      expect(ship.data.active_role).toBe('CUSTOMER');

      const switched = await switchContext(food.token, 'SHOP_OWNER');
      expect(switched.status).toBe(200);
      expect(switched.headers.get('cache-control')).toBe('no-store');
      const data = dataOf(switched);
      expect(Object.keys(data)).toEqual([...IDENTITY_KEYS, 'session']);
      expect(data.active_role).toBe('SHOP_OWNER');
      expect(data.session).toEqual(food.data.session);
      expect(switched.text).not.toContain(food.token);
      expect((data.capabilities as Record<string, boolean>).shop_manage).toBe(true);
      expect((await sessionRow(food.sessionId)).active_role).toBe('SHOP');
      expect((await sessionRow(ship.sessionId)).active_role).toBe('CUSTOMER');
      expect((await me(ship.token)).status).toBe(200);
      expect(dataOf(await me(food.token)).active_role).toBe('SHOP_OWNER');

      const audits = await auditMetadata(user.userId, 'client.auth.context.v1');
      expect(audits).toEqual([{ user_id: user.userId, session_id: food.sessionId, from_context: 'CUSTOMER', to_context: 'SHOP_OWNER' }]);

      expect(dataOf(await switchContext(food.token, 'CUSTOMER')).active_role).toBe('CUSTOMER');
      expect((await sessionRow(food.sessionId)).active_role).toBe('CUSTOMER');
    });

    it('never grants: every unavailable context is the same 403, and no role or context changes', async () => {
      const everything = await newCustomer();
      await grantRole(app.pool, everything.userId, 'DRIVER');
      await grantRole(app.pool, everything.userId, 'SHOP');
      const stray = await newCustomer();
      await grantStrayRole(app.pool, stray.userId, 'SHOP');
      const closed = await newCustomer();
      await createDriverFor(app.pool, closed.userId, { status: 'CLOSED' });
      await grantStrayRole(app.pool, closed.userId, 'DRIVER');
      const plain = await newCustomer();

      const cases: [Customer, Record<string, unknown>, string][] = [
        [everything, WEB_FOOD, 'DRIVER'],
        [everything, WEB_SHIP, 'SHOP_OWNER'],
        [stray, WEB_FOOD, 'SHOP_OWNER'],
        [closed, WEB_SHIP, 'DRIVER'],
        [plain, WEB_FOOD, 'SHOP_OWNER'],
        [plain, WEB_SHIP, 'DRIVER'],
      ];
      let message: string | undefined;
      for (const [user, device, context] of cases) {
        const issued = await loginOk(user, device);
        const rolesBefore = await roleRows(user.userId);
        const response = await switchContext(issued.token, context);
        expect([response.status, errorCode(response)]).toEqual([403, 'ROLE_NOT_AVAILABLE']);
        message ??= response.body.error?.message;
        expect(response.body.error?.message).toBe(message);
        expect(await roleRows(user.userId)).toBe(rolesBefore);
        expect((await sessionRow(issued.sessionId)).active_role).toBe(String(issued.data.active_role));
        expect(await auditCount(user.userId, 'client.auth.context.v1')).toBe(0);
      }
    });

    it('requires Bearer first, then an Idempotency-Key and the exact body {context}', async () => {
      const user = await newCustomer();
      const issued = await loginOk(user);
      const anonymous = await app.call('POST', '/client-auth/context', { headers: { 'idempotency-key': randomUUID() }, body: { context: 'SHOP' } });
      expect([anonymous.status, errorCode(anonymous)]).toEqual([401, 'SESSION_INVALID']);
      expect(errorCode(await switchContext(issued.token, 'CUSTOMER', null))).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(errorCode(await switchContext(issued.token, 'CUSTOMER', 'nope'))).toBe('INVALID_IDEMPOTENCY_KEY');
      for (const context of ['SHOP', 'ADMIN', 7, undefined]) {
        expect((await switchContext(issued.token, context)).status).toBe(400);
      }
      const extra = await app.call('POST', '/client-auth/context', {
        bearer: issued.token,
        headers: { 'idempotency-key': randomUUID() },
        body: { context: 'CUSTOMER', user_id: user.userId },
      });
      expect(extra.status).toBe(400);
    });

    it('a replay re-checks and returns the CURRENT identity: it never applies the switch again or moves the session back', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'SHOP');
      const issued = await loginOk(user);
      const k1 = randomUUID();
      expect((await switchContext(issued.token, 'SHOP_OWNER', k1)).status).toBe(200);
      expect((await switchContext(issued.token, 'CUSTOMER')).status).toBe(200);
      expect(await auditCount(user.userId, 'client.auth.context.v1')).toBe(2);

      const replay = await switchContext(issued.token, 'SHOP_OWNER', k1);
      expect(replay.status).toBe(200);
      expect(dataOf(replay).active_role).toBe('CUSTOMER');
      expect((await sessionRow(issued.sessionId)).active_role).toBe('CUSTOMER');
      expect(await auditCount(user.userId, 'client.auth.context.v1')).toBe(2);

      const reused = await switchContext(issued.token, 'CUSTOMER', k1);
      expect([reused.status, errorCode(reused)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);

      await app.pool.query("DELETE FROM app.user_roles WHERE user_id = $1::uuid AND role = 'SHOP'", [user.userId]);
      const gone = await switchContext(issued.token, 'SHOP_OWNER', k1);
      expect([gone.status, errorCode(gone)]).toEqual([403, 'ROLE_NOT_AVAILABLE']);

      expect((await logout(issued.token)).status).toBe(204);
      const revoked = await switchContext(issued.token, 'SHOP_OWNER', k1);
      expect([revoked.status, errorCode(revoked)]).toEqual([401, 'SESSION_REVOKED']);
    });

    it('SHOP_OWNER keeps one SHOP session: choosing it revokes the other SHOP sessions only', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'SHOP');
      const first = await loginOk(user, { ...WEB_FOOD });
      const second = await loginOk(user, { ...WEB_FOOD, device_id: 'web-food-0002' });
      const ship = await loginOk(user, { ...WEB_SHIP });
      expect((await switchContext(first.token, 'SHOP_OWNER')).status).toBe(200);
      expect((await switchContext(second.token, 'SHOP_OWNER')).status).toBe(200);
      expect(await sessionRow(first.sessionId)).toMatchObject({ revoked: true });
      expect((await me(first.token)).status).toBe(401);
      expect(await sessionRow(second.sessionId)).toMatchObject({ revoked: false, active_role: 'SHOP' });
      expect(await sessionRow(ship.sessionId)).toMatchObject({ revoked: false, active_role: 'CUSTOMER' });
      expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE actor_id = $1 AND action = 'auth.session_revoke.v1'", [user.userId])).toBe(1);
    });

    it('concurrent requests with the same key apply and audit the switch once', async () => {
      const user = await newCustomer();
      await grantRole(app.pool, user.userId, 'SHOP');
      const issued = await loginOk(user);
      const key = randomUUID();
      const [a, b] = await Promise.all([switchContext(issued.token, 'SHOP_OWNER', key), switchContext(issued.token, 'SHOP_OWNER', key)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(dataOf(a).active_role).toBe('SHOP_OWNER');
      expect(dataOf(b).active_role).toBe('SHOP_OWNER');
      expect(await auditCount(user.userId, 'client.auth.context.v1')).toBe(1);
    });
  });

  describe('O — POST /logout', () => {
    it('revokes this session only: 204 without a body, one audit row, the other app and other users untouched', async () => {
      const user = await newCustomer();
      const other = await newCustomer();
      const food = await loginOk(user, { ...WEB_FOOD });
      const ship = await loginOk(user, { ...WEB_SHIP });
      const stranger = await loginOk(other);

      const response = await logout(food.token);
      expect(response.status).toBe(204);
      expect(response.text).toBe('');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect((await sessionRow(food.sessionId)).revoked).toBe(true);
      expect(errorCode(await me(food.token))).toBe('SESSION_REVOKED');
      expect((await me(ship.token)).status).toBe(200);
      expect((await me(stranger.token)).status).toBe(200);
      expect(await auditMetadata(user.userId, 'client.auth.logout.v1')).toEqual([
        { user_id: user.userId, session_id: food.sessionId, client_app: 'FOOD' },
      ]);
    });

    it('is idempotent: a retry, an expired session and a disabled account still answer 204, with no second audit row', async () => {
      const user = await newCustomer();
      const first = await loginOk(user);
      const expired = await loginOk(user);
      const disabled = await loginOk(user);
      expect((await logout(first.token)).status).toBe(204);
      expect((await logout(first.token)).status).toBe(204);
      await expireSession(app.pool, expired.sessionId);
      expect((await logout(expired.token)).status).toBe(204);
      await setUserStatus(app.pool, user.userId, 'DISABLED');
      expect((await logout(disabled.token)).status).toBe(204);
      expect((await sessionRow(disabled.sessionId)).revoked).toBe(true);
      expect(await auditCount(user.userId, 'client.auth.logout.v1')).toBe(2);
    });

    it('answers 401 SESSION_INVALID for an unknown or malformed token and 400 for any body but {}', async () => {
      const user = await newCustomer();
      const issued = await loginOk(user);
      for (const response of [
        await app.call('POST', '/client-auth/logout', { body: {} }),
        await app.call('POST', '/client-auth/logout', { headers: { authorization: 'Bearer short' }, body: {} }),
        await logout('A'.repeat(43)),
      ]) {
        expect([response.status, errorCode(response)]).toEqual([401, 'SESSION_INVALID']);
      }
      for (const body of [{ user_id: user.userId }, { session_id: issued.sessionId }, []]) {
        expect((await logout(issued.token, body)).status).toBe(400);
      }
      expect((await sessionRow(issued.sessionId)).revoked).toBe(false);
    });
  });
});
