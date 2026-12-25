import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { ZALO_IDENTITY_PORT } from '../../apps/backend/src/accounts/zalo-auth/zalo-identity-port';
import { FakeZaloIdentityPort } from '../../apps/backend/src/accounts/zalo-auth/fake-zalo-identity-port';
import { AccountDeletionSweeper } from '../../apps/backend/src/accounts/account-deletion/account-deletion-sweeper';
import { ApiResponse, AuthApp, countRows, dataOf, errorCode, OTHER_PASSWORD, PASSWORD, Phone, randomPhone, registerUser, setUserStatus, startAuthApp } from './support/auth-fixtures';

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const CONSENT = { terms_version: TERMS, privacy_version: PRIVACY };

describe('Zalo Mini App login', () => {
  let app: AuthApp;
  let operator: string;
  let counter = 0;

  beforeAll(async () => {
    app = await startAuthApp(
      {},
      {
        relaxTimeouts: true,
        configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } },
        overrides: [{ provide: ZALO_IDENTITY_PORT, useValue: new FakeZaloIdentityPort() }],
      },
    );
    await app.pool.query('DELETE FROM app.client_login_failures');
    await app.pool.query('DELETE FROM app.client_login_limits');
    operator = (await registerUser(app)).userId;
  });

  afterAll(async () => {
    await app.pool.query("DELETE FROM app.system_settings WHERE setting_key = 'zalo_ordering_enabled'");
    await app.close();
  });

  async function setSwitch(value: boolean): Promise<void> {
    await app.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('zalo_ordering_enabled', $2, 1, $1::uuid, now())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [operator, value],
    );
  }

  function zaloId(): string {
    counter += 1;
    return `zid${Date.now().toString(36)}${counter}`;
  }

  function login(id: string, phone: Phone, extra: Record<string, unknown> = {}, deviceId = 'zalo-device-0001'): Promise<ApiResponse> {
    app.track(phone.normalized);
    return app.call('POST', '/zalo/auth/login', {
      body: { access_token: `fake:${id}`, phone_token: `fake:${phone.local}`, device_id: deviceId, consent: CONSENT, ...extra },
    });
  }

  async function rows(sql: string, values: unknown[] = []): Promise<number> {
    return countRows(app.pool, sql, values);
  }

  describe('with the switch off (default)', () => {
    it('refuses everything and writes nothing', async () => {
      const phone = randomPhone();
      const response = await login(zaloId(), phone);
      expect(response.status).toBe(403);
      expect(errorCode(response)).toBe('ZALO_ORDERING_DISABLED');
      expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(0);
    });
  });

  describe('with the switch on', () => {
    beforeAll(async () => {
      await setSwitch(true);
    });

    it('creates a verified customer, a 30 day Zalo session limited to customer rights, and one identity', async () => {
      const phone = randomPhone();
      const id = zaloId();
      const response = await login(id, phone, { full_name: 'Khách Thử' });
      expect(response.status).toBe(200);
      expect(dataOf(response).account).toBe('CREATED');
      const user = await app.pool.query<{ user_id: string; account_origin: string; verified: boolean }>(
        `SELECT user_id, account_origin, phone_verified_at IS NOT NULL AS verified FROM app.users WHERE phone_normalized = $1`,
        [phone.normalized],
      );
      expect(user.rows[0]).toMatchObject({ account_origin: 'PHONE_VERIFIED', verified: true });
      const userId = user.rows[0]?.user_id as string;
      const session = await app.pool.query<{ platform: string; app: string; auth_method: string; active_role: string; days: number }>(
        `SELECT platform, app, auth_method, active_role, round(extract(epoch FROM expires_at - created_at) / 86400)::int AS days FROM app.sessions WHERE user_id = $1::uuid`,
        [userId],
      );
      expect(session.rows).toEqual([{ platform: 'ZALO', app: 'FOOD', auth_method: 'ZALO_MINIAPP', active_role: 'CUSTOMER', days: 30 }]);
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [userId])).toBe(1);
      expect(await rows('SELECT 1 FROM app.customer_profiles WHERE user_id = $1::uuid', [userId])).toBe(1);
      expect(await rows('SELECT 1 FROM app.user_consents WHERE user_id = $1::uuid', [userId])).toBeGreaterThan(0);
      const password = await app.pool.query<{ password_hash: string }>('SELECT password_hash FROM app.users WHERE user_id = $1::uuid', [userId]);
      expect(password.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    });

    it('logs the same Zalo id in again: same account, one live session per device, one identity', async () => {
      const phone = randomPhone();
      const id = zaloId();
      const first = await login(id, phone);
      const second = await login(id, phone);
      expect(second.status).toBe(200);
      expect(dataOf(second).account).toBe('EXISTING');
      expect(dataOf(second).access_token).not.toBe(dataOf(first).access_token);
      const userId = (await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rows[0]?.user_id as string;
      expect(await rows(`SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND revoked_at IS NULL`, [userId])).toBe(1);
      expect(await rows(`SELECT 1 FROM app.sessions WHERE user_id = $1::uuid`, [userId])).toBe(2);
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [userId])).toBe(1);
    });

    it('a second device keeps its own session', async () => {
      const phone = randomPhone();
      const id = zaloId();
      await login(id, phone, {}, 'zalo-device-0001');
      await login(id, phone, {}, 'zalo-device-0002');
      expect(await rows(`SELECT 1 FROM app.sessions s JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1 AND s.revoked_at IS NULL`, [phone.normalized])).toBe(2);
    });

    it('an existing phone needs its password once, keeps its phone sessions, and a wrong password links nothing', async () => {
      const existing = await registerUser(app);
      const id = zaloId();
      const noPassword = await login(id, existing.phone);
      expect(noPassword.status).toBe(409);
      expect(errorCode(noPassword)).toBe('ZALO_LINK_PASSWORD_REQUIRED');
      const wrong = await login(id, existing.phone, { link_password: OTHER_PASSWORD });
      expect(wrong.status).toBe(401);
      expect(errorCode(wrong)).toBe('INVALID_CREDENTIALS');
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [existing.userId])).toBe(0);
      const linked = await login(id, existing.phone, { link_password: PASSWORD });
      expect(linked.status).toBe(200);
      expect(dataOf(linked).account).toBe('LINKED');
      expect(await rows(`SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND auth_method <> 'ZALO_MINIAPP' AND revoked_at IS NULL`, [existing.userId])).toBeGreaterThan(0);
      const again = await login(id, existing.phone);
      expect(again.status).toBe(200);
      expect(dataOf(again).account).toBe('EXISTING');
    });

    it('five wrong passwords lock the phone, even for the right password', async () => {
      const existing = await registerUser(app);
      const id = zaloId();
      const codes: Array<string | undefined> = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        codes.push(errorCode(await login(id, existing.phone, { link_password: OTHER_PASSWORD })));
      }
      expect(codes.slice(0, 4)).toEqual(Array(4).fill('INVALID_CREDENTIALS'));
      expect(codes.at(-1)).toBe('LOGIN_RATE_LIMITED');
      const locked = await login(id, existing.phone, { link_password: PASSWORD });
      expect(locked.status).toBe(429);
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [existing.userId])).toBe(0);
    });

    it('a known Zalo id signs in as its own account whatever phone is sent', async () => {
      const id = zaloId();
      const first = randomPhone();
      await login(id, first);
      const other = await registerUser(app);
      const response = await login(id, other.phone, { link_password: PASSWORD });
      expect(response.status).toBe(200);
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [other.userId])).toBe(0);
    });

    it('a Zalo session is refused on endpoints that did not opt in and is not revoked by them', async () => {
      const phone = randomPhone();
      const token = String(dataOf(await login(zaloId(), phone)).access_token);
      const me = await app.call('GET', '/client-auth/me', { bearer: token });
      expect([me.status, errorCode(me)]).toEqual([403, 'ZALO_SESSION_FORBIDDEN']);
      const logout = await app.call('POST', '/client-auth/logout', { bearer: token, body: {} });
      expect([logout.status, errorCode(logout)]).toEqual([403, 'ZALO_SESSION_FORBIDDEN']);
      expect(await rows(`SELECT 1 FROM app.sessions s JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1 AND s.revoked_at IS NULL`, [phone.normalized])).toBe(1);
    });

    it('a Zalo session reads its own account and can log out; the token stops working afterwards', async () => {
      const phone = randomPhone();
      const token = String(dataOf(await login(zaloId(), phone, { full_name: 'Khách Thử' })).access_token);
      const me = await app.call('GET', '/zalo/session/me', { bearer: token });
      expect(me.status).toBe(200);
      expect(me.headers.get('cache-control')).toBe('no-store');
      expect(dataOf(me)).toMatchObject({ phone_normalized: phone.normalized, full_name: 'Khách Thử' });
      expect((await app.call('POST', '/zalo/session/logout', { bearer: token, body: {} })).status).toBe(204);
      expect((await app.call('GET', '/zalo/session/me', { bearer: token })).status).toBe(401);
      expect((await app.call('POST', '/zalo/session/logout', { bearer: token, body: {} })).status).toBe(401);
    });

    it('the Zalo session endpoints refuse a phone-app session and no session', async () => {
      const existing = await registerUser(app);
      const phoneLogin = await app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: existing.phone.local, password: PASSWORD, device: { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' } } });
      expect(phoneLogin.status).toBe(200);
      const phoneToken = String(phoneLogin.body.data?.access_token);
      expect(phoneToken).not.toBe('undefined');
      const refused = await app.call('GET', '/zalo/session/me', { bearer: phoneToken });
      expect([401, 403]).toContain(refused.status);
      expect((await app.call('GET', '/zalo/session/me')).status).toBe(401);
      expect((await app.call('POST', '/zalo/session/logout', { bearer: phoneToken, body: {} })).status).not.toBe(204);
      expect(await rows('SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND revoked_at IS NULL', [existing.userId])).toBeGreaterThan(0);
    });

    it('deleting the account removes the Zalo link and revokes the Zalo session, and the same Zalo id starts a new account', async () => {
      const phone = randomPhone();
      const id = zaloId();
      const token = String(dataOf(await login(id, phone)).access_token);
      const userId = (await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rows[0]?.user_id as string;
      await app.pool.query("UPDATE app.users SET status = 'DISABLED', lock_reason = 'DELETE_REQUEST', locked_at = clock_timestamp(), updated_at = clock_timestamp() WHERE user_id = $1::uuid", [userId]);
      await app.pool.query("INSERT INTO app.account_deletion_requests (request_id, user_id, verification_id, created_at, expires_at) VALUES ($1::uuid, $2::uuid, $3::uuid, clock_timestamp(), clock_timestamp() + interval '5 minutes')", [randomUUID(), userId, randomUUID()]);
      const done = (await app.running.app.get(AccountDeletionSweeper).sweep()).failed === 0;
      expect(done).toBe(true);
      expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [userId])).toBe(0);
      expect(await rows('SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND revoked_at IS NULL', [userId])).toBe(0);
      expect((await app.call('GET', '/zalo/session/me', { bearer: token })).status).toBe(401);
      const again = await login(id, phone);
      expect(again.status).toBe(200);
      expect(dataOf(again).account).toBe('CREATED');
    });

    it('rejects bad tokens, unknown keys, oversize tokens and a missing consent without creating anything', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const body = { access_token: 'fake:abc', phone_token: `fake:${phone.local}`, device_id: 'zalo-device-0001', consent: CONSENT };
      expect((await app.call('POST', '/zalo/auth/login', { body: { ...body, access_token: 'nope' } })).status).toBe(401);
      expect((await app.call('POST', '/zalo/auth/login', { body: { ...body, phone_token: 'fake:123' } })).status).toBe(401);
      expect((await app.call('POST', '/zalo/auth/login', { body: { ...body, extra: 1 } })).status).toBe(400);
      expect((await app.call('POST', '/zalo/auth/login', { body: { ...body, access_token: 'a'.repeat(3000) } })).status).toBe(400);
      expect((await app.call('POST', '/zalo/auth/login', { body: { ...body, device_id: 'bad device' } })).status).toBe(400);
      expect((await app.call('POST', '/zalo/auth/login', { body: {} })).status).toBe(400);
      const noConsent = { ...body } as Record<string, unknown>;
      delete noConsent.consent;
      const missing = await app.call('POST', '/zalo/auth/login', { body: noConsent });
      expect(errorCode(missing)).toBe('CONSENT_VERSION_UNSUPPORTED');
      expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(0);
    });

    it('a disabled account is refused and gets no session', async () => {
      const phone = randomPhone();
      const id = zaloId();
      await login(id, phone);
      const userId = (await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rows[0]?.user_id as string;
      await setUserStatus(app.pool, userId, 'DISABLED');
      const before = await rows('SELECT 1 FROM app.sessions WHERE user_id = $1::uuid', [userId]);
      const response = await login(id, phone);
      expect(response.status).toBe(403);
      expect(errorCode(response)).toBe('ACCOUNT_DISABLED');
      expect(await rows('SELECT 1 FROM app.sessions WHERE user_id = $1::uuid', [userId])).toBe(before);
    });

    it('two simultaneous first logins create one account and one identity', async () => {
      const phone = randomPhone();
      const id = zaloId();
      const results = await Promise.all([login(id, phone), login(id, phone), login(id, phone)]);
      expect(results.some((response) => response.status === 200)).toBe(true);
      for (const response of results) {
        expect([200, 409]).toContain(response.status);
        if (response.status === 409) {
          expect(['ZALO_LINK_CONFLICT', 'ZALO_LINK_PASSWORD_REQUIRED']).toContain(errorCode(response));
        }
      }
      expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(1);
      expect(await rows('SELECT 1 FROM app.zalo_identities z JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1', [phone.normalized])).toBe(1);
    });

    it('without its own ID key the login stays off even with the switch on and creates nothing', async () => {
      await setSwitch(true);
      const keyless = await startAuthApp({ zaloIdKey: undefined }, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } }, overrides: [{ provide: ZALO_IDENTITY_PORT, useValue: new FakeZaloIdentityPort() }] });
      try {
        const phone = randomPhone();
        const response = await keyless.call('POST', '/zalo/auth/login', { body: { access_token: 'fake:keyless-1', phone_token: `fake:${phone.local}`, device_id: 'zalo-keyless', consent: { terms_version: TERMS, privacy_version: PRIVACY } } });
        expect(errorCode(response)).toBe('ZALO_ORDERING_DISABLED');
        expect((await keyless.pool.query('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rowCount).toBe(0);
      } finally {
        await keyless.close();
      }
    });

    it('turning the switch off again stops new logins', async () => {
      await setSwitch(false);
      try {
        const response = await login(zaloId(), randomPhone());
        expect(errorCode(response)).toBe('ZALO_ORDERING_DISABLED');
      } finally {
        await setSwitch(true);
      }
    });
  });
});
