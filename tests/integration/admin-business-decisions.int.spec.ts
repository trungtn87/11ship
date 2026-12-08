import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { ADMIN_SESSION_COOKIE } from '../../apps/backend/src/admin/admin-auth/admin-auth-constants';
import {
  AdminApp,
  adminErrorCode,
  cookieFrom,
  count,
  createSystem,
  enrollAndLogin,
  loginBody,
  loginStep,
  preauthCookies,
  rewindAcceptedStep,
  startAdminApp,
  SystemAccount,
  totpNow,
  wrongCode,
} from './support/admin-fixtures';

interface BucketRow {
  bucket_key: string;
  kind: string;
  window_started_at: Date;
  failure_count: number;
  locked_until: Date | null;
  updated_at: Date;
}

describe('M01-D-LOGIN Q1 - correct password while the TOTP account is locked', () => {
  let app: AdminApp;
  let system: SystemAccount;

  beforeAll(async () => {
    app = await startAdminApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await app.clearLimits();
    system = await createSystem(app);
  });

  async function totpBucket(): Promise<BucketRow[]> {
    const result = await app.pool.query<BucketRow>(
      `SELECT bucket_key, kind, window_started_at, failure_count, locked_until, updated_at
         FROM app.admin_auth_limits WHERE kind = 'TOTP_USER' ORDER BY bucket_key`,
    );
    return result.rows;
  }

  it('hands out a step, answers verify with 429 + Retry-After, and login changes neither the budget nor the lock', async () => {
    const first = await enrollAndLogin(app, system);

    const lockingStep = await loginStep(app, system);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrong = await app.call('POST', '/totp/verify', {
        body: { code: wrongCode(first.secret) },
        cookies: preauthCookies(lockingStep),
        csrf: lockingStep.csrf,
      });
      expect(wrong.status).toBe(attempt < 5 ? 400 : 429);
    }
    const locked = await totpBucket();
    expect(locked).toHaveLength(1);
    expect(locked[0]?.failure_count).toBe(5);
    expect(locked[0]?.locked_until).not.toBeNull();

    const next = await loginStep(app, system);
    expect(next.nextStep).toBe('VERIFY_TOTP');
    expect(await totpBucket()).toEqual(locked);

    await rewindAcceptedStep(app, system.userId);
    const refused = await app.call('POST', '/totp/verify', {
      body: { code: totpNow(first.secret) },
      cookies: preauthCookies(next),
      csrf: next.csrf,
    });
    expect(refused.status).toBe(429);
    expect(adminErrorCode(refused)).toBe('ADMIN_AUTH_RATE_LIMITED');
    expect(cookieFrom(refused, ADMIN_SESSION_COOKIE)).toBeUndefined();
    const retryAfter = Number(refused.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(900);
    const remaining = await app.pool.query<{ seconds: number }>(
      `SELECT ceil(extract(epoch FROM (locked_until - clock_timestamp())))::int AS seconds
         FROM app.admin_auth_limits WHERE kind = 'TOTP_USER'`,
    );
    expect(retryAfter).toBeGreaterThanOrEqual(remaining.rows[0]?.seconds ?? Number.MAX_SAFE_INTEGER);
    expect(await totpBucket()).toEqual(locked);

    const attempts = await app.pool.query<{ attempt_count: number }>(
      'SELECT attempt_count FROM app.admin_auth_challenges WHERE user_id = $1::uuid AND consumed_at IS NULL',
      [system.userId],
    );
    expect(attempts.rows.map((row) => row.attempt_count)).toEqual([0]);
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid', [system.userId])).toBe(1);
  });

  it('does not reset the failure budget on a new login or on a successful code; the budget continues across steps', async () => {
    const first = await enrollAndLogin(app, system);
    await rewindAcceptedStep(app, system.userId);

    const stepOne = await loginStep(app, system);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const wrong = await app.call('POST', '/totp/verify', {
        body: { code: wrongCode(first.secret) },
        cookies: preauthCookies(stepOne),
        csrf: stepOne.csrf,
      });
      expect(wrong.status).toBe(400);
    }
    const afterTwo = await totpBucket();
    expect(afterTwo).toHaveLength(1);
    expect(afterTwo[0]?.failure_count).toBe(2);
    expect(afterTwo[0]?.locked_until).toBeNull();

    const stepTwo = await loginStep(app, system);
    expect(await totpBucket()).toEqual(afterTwo);

    const ok = await app.call('POST', '/totp/verify', {
      body: { code: totpNow(first.secret) },
      cookies: preauthCookies(stepTwo),
      csrf: stepTwo.csrf,
    });
    expect(ok.status).toBe(200);
    expect(await totpBucket()).toEqual(afterTwo);

    const stepThree = await loginStep(app, system);
    const wrong = await app.call('POST', '/totp/verify', {
      body: { code: wrongCode(first.secret) },
      cookies: preauthCookies(stepThree),
      csrf: stepThree.csrf,
    });
    expect(wrong.status).toBe(400);
    expect((await totpBucket())[0]?.failure_count).toBe(3);
  });
});

describe('M01-D-LOGIN Q2 - password failure buckets per phone and per address, 15 minute lock', () => {
  let app: AdminApp;
  let system: SystemAccount;

  const ADDRESS_A = '203.0.113.10';
  const ADDRESS_B = '203.0.113.11';
  const ADDRESS_C = '203.0.113.12';
  const ADDRESS_D = '203.0.113.13';

  beforeAll(async () => {
    app = await startAdminApp({ trustedProxyIps: ['127.0.0.1'] });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await app.clearLimits();
    system = await createSystem(app);
  });

  const from = (address: string) => ({ 'x-forwarded-for': address });

  const wrongLogin = (address: string, phone?: string) =>
    app.call('POST', '/login', {
      body: { ...loginBody(system, { password: 'Wrong-Password-1' }), ...(phone === undefined ? {} : { phone }) },
      headers: from(address),
    });

  it('the phone bucket is keyed by the phone alone: 10 wrong passwords from one address lock it for every address', async () => {
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      expect((await wrongLogin(ADDRESS_A)).status).toBe(401);
    }
    const locking = await wrongLogin(ADDRESS_A);
    expect(locking.status).toBe(429);
    expect(adminErrorCode(locking)).toBe('ADMIN_AUTH_RATE_LIMITED');
    const lockingRetry = Number(locking.headers['retry-after']);
    expect(lockingRetry).toBeGreaterThanOrEqual(895);
    expect(lockingRetry).toBeLessThanOrEqual(900);

    const other = await app.call('POST', '/login', { body: loginBody(system), headers: from(ADDRESS_B) });
    expect(other.status).toBe(429);
    expect(adminErrorCode(other)).toBe('ADMIN_AUTH_RATE_LIMITED');
    const otherRetry = Number(other.headers['retry-after']);
    expect(otherRetry).toBeGreaterThanOrEqual(1);
    expect(otherRetry).toBeLessThanOrEqual(900);
    expect(other.setCookie).toEqual([]);

    expect(await count(app.pool, `SELECT 1 FROM app.admin_auth_limits WHERE kind = 'LOGIN_PHONE'`)).toBe(1);
    const lock = await app.pool.query<{ seconds: number }>(
      `SELECT extract(epoch FROM (locked_until - clock_timestamp()))::int AS seconds
         FROM app.admin_auth_limits WHERE kind = 'LOGIN_PHONE'`,
    );
    expect(lock.rows[0]?.seconds).toBeGreaterThan(880);
    expect(lock.rows[0]?.seconds).toBeLessThanOrEqual(900);
  });

  it('the address bucket is keyed by the address alone: 10 wrong passwords for 10 phones lock that address, not the phones', async () => {
    for (let index = 1; index <= 9; index += 1) {
      const phone = `09000001${String(index).padStart(2, '0')}`;
      expect((await wrongLogin(ADDRESS_C, phone)).status).toBe(401);
    }
    const locking = await wrongLogin(ADDRESS_C, '0900000110');
    expect(locking.status).toBe(429);
    expect(adminErrorCode(locking)).toBe('ADMIN_AUTH_RATE_LIMITED');

    await app.pool.query(`DELETE FROM app.admin_auth_limits WHERE kind = 'LOGIN_REQUEST_IP'`);
    const sameAddress = await app.call('POST', '/login', { body: loginBody(system), headers: from(ADDRESS_C) });
    expect(sameAddress.status).toBe(429);
    expect(adminErrorCode(sameAddress)).toBe('ADMIN_AUTH_RATE_LIMITED');

    const otherAddress = await app.call('POST', '/login', { body: loginBody(system), headers: from(ADDRESS_D) });
    expect(otherAddress.status).toBe(200);
  });
});
