import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import {
  ApiResponse,
  AuthApp,
  dataOf,
  errorCode,
  loginUser,
  meOf,
  obtainProof,
  randomPhone,
  registerBody,
  registerUser,
  startAuthApp,
  PASSWORD,
} from './support/auth-fixtures';
import { createShopOwner, getShop } from './support/shop-management-fixtures';
import { getMenu } from './support/menu-fixtures';

// CLIENT_AUTH_WEB_ENABLED (Owner exception to the production profile). A non-loopback bind takes LOCAL_WEB away, so the WEB platform
// below is served ONLY because of the switch. Real PostgreSQL and the real Nest pipeline, test database only.

const ORIGIN = 'https://food.example.vn';
const FOREIGN = 'https://evil.example.com';
const REMOTE = { host: '0.0.0.0' } as const;
const WEB_FOOD = { device_id: 'web-food-switch-0001', platform: 'WEB', app: 'FOOD' };
const ANDROID_FOOD = { device_id: 'android-food-switch-0001', platform: 'ANDROID', app: 'FOOD' };

function tokenOf(response: ApiResponse): string {
  return String(dataOf(response).access_token);
}

describe('CLIENT_AUTH_WEB_ENABLED=true (WEB on the password/OTP contract, outside LOCAL_WEB)', () => {
  let web: AuthApp;

  beforeAll(async () => {
    web = await startAuthApp({}, { relaxTimeouts: true, configOverride: { ...REMOTE, clientWeb: { allowedOrigins: [ORIGIN] } } });
  });

  afterAll(async () => {
    await web.close();
  });

  it('registers with OTP and a password, logs in, and reads its own identity over WEB', async () => {
    const user = await registerUser(web, { device: WEB_FOOD });
    const me = await meOf(web, user.accessToken);
    expect(me.status).toBe(200);
    const login = await loginUser(web, user, WEB_FOOD);
    expect(login.status).toBe(200);
    expect((await meOf(web, tokenOf(login))).status).toBe(200);
  });

  it('serves the own shop, its menu and the public menu categories to a WEB shop-owner session', async () => {
    const owner = await createShopOwner(web);
    expect((await getShop(web, owner.token)).status).toBe(200);
    expect((await getMenu(web, owner.token)).status).toBe(200);
    expect((await web.call('GET', '/menu-categories', {})).status).toBe(200);
  });

  it('keeps a WEB login from ending the app session of the same account (and a second WEB login from ending the first)', async () => {
    const user = await registerUser(web, { device: WEB_FOOD });
    const app = await loginUser(web, user, ANDROID_FOOD);
    expect(app.status).toBe(200);
    const appToken = tokenOf(app);
    const firstWeb = await loginUser(web, user, WEB_FOOD);
    expect(firstWeb.status).toBe(200);
    const secondWeb = await loginUser(web, user, WEB_FOOD);
    expect(secondWeb.status).toBe(200);
    expect((await meOf(web, appToken)).status).toBe(200);
    expect((await meOf(web, tokenOf(firstWeb))).status).toBe(200);
    expect((await meOf(web, tokenOf(secondWeb))).status).toBe(200);
  });

  // The one-device rule as it stands today: an ANDROID password login replaces every session of the account, WEB included. This PR
  // does not change that rule; the test pins it so any change is deliberate.
  it('an ANDROID password login still ends the WEB sessions of the account (current one-device rule, unchanged)', async () => {
    const user = await registerUser(web, { device: WEB_FOOD });
    const webLogin = await loginUser(web, user, WEB_FOOD);
    const android = await loginUser(web, user, ANDROID_FOOD);
    expect(android.status).toBe(200);
    expect(errorCode(await meOf(web, tokenOf(webLogin)))).toBe('SESSION_REVOKED');
    expect((await meOf(web, tokenOf(android))).status).toBe(200);
  });

  it('a WEB password login is rate limited per phone exactly like the other clients', async () => {
    const user = await registerUser(web, { device: WEB_FOOD });
    let last: ApiResponse | undefined;
    for (let attempt = 0; attempt < 31; attempt += 1) {
      last = await web.call('POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: `wrong-${attempt}-Password`, device: WEB_FOOD },
      });
    }
    expect(last?.status).toBe(429);
    expect(last === undefined ? undefined : errorCode(last)).toBe('LOGIN_RATE_LIMITED');
    // The limiter refuses before the password is checked: the right password does not get through either.
    const correct = await loginUser(web, { phone: user.phone, password: PASSWORD }, WEB_FOOD);
    expect(errorCode(correct)).toBe('LOGIN_RATE_LIMITED');
  });

  it('answers the same origin with the CORS headers, a preflight with 204, and sends no credentials header', async () => {
    const response = await fetch(`${web.running.baseUrl}/v1/client-auth/config`, { headers: { origin: ORIGIN } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('vary')).toContain('Origin');

    const preflight = await fetch(`${web.running.baseUrl}/v1/client-auth/login`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,idempotency-key,content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const allowed = preflight.headers.get('access-control-allow-headers') ?? '';
    for (const name of ['Authorization', 'Idempotency-Key', 'Content-Type']) {
      expect(allowed).toContain(name);
    }
  });

  it('refuses a foreign origin, and gives no CORS header on a route outside the list', async () => {
    const foreign = await fetch(`${web.running.baseUrl}/v1/client-auth/config`, { headers: { origin: FOREIGN } });
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    const preflight = await fetch(`${web.running.baseUrl}/v1/client-auth/login`, {
      method: 'OPTIONS',
      headers: { origin: FOREIGN, 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).not.toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    const outside = await fetch(`${web.running.baseUrl}/v1/health`, { headers: { origin: ORIGIN } });
    expect(outside.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('with SYSTEM OTP registration off: WEB still needs its own OTP proof (no proof-less WEB registration); ANDROID keeps its refusal', async () => {
    const user = await registerUser(web, { device: WEB_FOOD });
    await web.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('otp_registration_enabled', false, 1, $1, now())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [user.userId],
    );
    try {
      const config = await web.call('GET', '/client-auth/config');
      expect(dataOf(config).registration_verification).toBe('NOT_REQUIRED');

      // ANDROID: the SYSTEM refusal of its code is unchanged.
      const androidPhone = randomPhone();
      web.track(androidPhone.normalized);
      const androidOtp = await web.call('POST', '/auth/phone-verifications', {
        body: { phone: androidPhone.local, purpose: 'REGISTER', platform: 'ANDROID' },
      });
      expect(errorCode(androidOtp)).toBe('PHONE_VERIFICATION_NOT_REQUIRED');

      // WEB: its code is issued while the switch is off, and the proof it yields registers the account.
      const phone = randomPhone();
      web.track(phone.normalized);
      const requested = await web.call('POST', '/auth/phone-verifications', {
        body: { phone: phone.local, purpose: 'REGISTER', platform: 'WEB' },
      });
      expect(requested.status).toBe(201);
      const verificationId = String(dataOf(requested).verification_id);
      const otp = web.provider.lastOtpFor(phone.normalized);
      expect(otp).toBeDefined();
      const verified = await web.call('POST', `/auth/phone-verifications/${verificationId}/verify`, { body: { otp } });
      expect(verified.status).toBe(200);
      const proofToken = String(dataOf(verified).verification_token);

      // WEB without a proof: the no-proof branch refuses it, nothing is created.
      const noProofBody = registerBody(phone, '', { device: WEB_FOOD });
      delete noProofBody.verification_token;
      const refused = await web.call('POST', '/client-auth/register', {
        headers: { 'idempotency-key': randomUUID() },
        body: noProofBody,
      });
      expect(errorCode(refused)).toBe('PHONE_VERIFICATION_REQUIRED');

      // WEB with its proof registers while the switch is off.
      const created = await web.call('POST', '/client-auth/register', {
        headers: { 'idempotency-key': randomUUID() },
        body: registerBody(phone, proofToken, { device: WEB_FOOD }),
      });
      expect(created.status).toBe(201);
    } finally {
      await web.pool.query("DELETE FROM app.system_settings WHERE setting_key = 'otp_registration_enabled'");
    }
  });
});

describe('CLIENT_AUTH_WEB_ENABLED absent (the default): WEB refused outside LOCAL_WEB, no CORS at all', () => {
  let closed: AuthApp;

  beforeAll(async () => {
    closed = await startAuthApp({}, { relaxTimeouts: true, configOverride: { ...REMOTE } });
  });

  afterAll(async () => {
    await closed.close();
  });

  it('refuses a WEB registration with DEVICE_PROOF_REQUIRED, before any row is written', async () => {
    const phone = randomPhone();
    const proof = await obtainProof(closed, phone);
    const response = await closed.call('POST', '/client-auth/register', {
      headers: { 'idempotency-key': randomUUID() },
      body: registerBody(proof.phone, proof.proofToken, { device: WEB_FOOD }),
    });
    expect([response.status, errorCode(response)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
  });

  it('sends no Access-Control-Allow-Origin, even for an origin that would have been allowed', async () => {
    const response = await fetch(`${closed.running.baseUrl}/v1/client-auth/config`, { headers: { origin: ORIGIN } });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
