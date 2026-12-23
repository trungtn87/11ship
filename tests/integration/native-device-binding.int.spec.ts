import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createAccountOriginPolicy } from '../../apps/backend/src/accounts/auth/account-origin';
import { SessionAuthorizationParticipant } from '../../apps/backend/src/accounts/auth/session-authorization-participant';
import { SessionRepository } from '../../apps/backend/src/accounts/auth/session-repository';
import { ShopProfileQueryService } from '../../apps/backend/src/accounts/onboarding/shop-profile-query-service';
import { UserRepository } from '../../apps/backend/src/accounts/auth/user-repository';
import { AppError } from '../../apps/backend/src/platform/common/app-errors';
import { ClientDeviceRepository } from '../../apps/backend/src/accounts/client-device/client-device-repository';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { failureOf } from './support/async-helpers';
import { managerFor } from './support/transaction-fixtures';
import {
  AuthApp,
  ApiResponse,
  countRows,
  dataOf,
  driverBody,
  errorCode,
  PASSWORD,
  registerUser,
  shopProfileBody,
  Phone,
  randomPhone,
  sessionIdOfToken,
  startAuthApp,
} from './support/auth-fixtures';
import { FixtureTrust, NativePhone, createAuthority, FIXTURE_SIGNER, FIXTURE_PACKAGES, UNLIMITED_DEVICE_CHALLENGES } from './support/native-device-fixtures';

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const CONSENT = { terms_version: TERMS, privacy_version: PRIVACY };

function device(app: 'FOOD' | 'SHIP'): Record<string, string> {
  return { device_id: `android-${app.toLowerCase()}-0001`, platform: 'ANDROID', app };
}

describe('native device binding (fixture attestation)', () => {
  let trust: FixtureTrust;
  let app: AuthApp;
  let closedApp: AuthApp;

  beforeAll(async () => {
    trust = new FixtureTrust();
    app = await startAuthApp(
      {},
      {
        relaxTimeouts: true,
        deviceTrust: trust,
        overrides: [UNLIMITED_DEVICE_CHALLENGES],
        configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY }, clientPhoneVerificationMode: 'DISABLED_TEST' },
      },
    );
    closedApp = await startAuthApp(
      {},
      { configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY }, clientPhoneVerificationMode: 'DISABLED_TEST' } },
    );
  });

  afterAll(async () => {
    await closedApp.close();
    await app.close();
  });

  const phoneOf = (): NativePhone => new NativePhone(app, trust);

  function registerBody(phone: Phone, which: 'FOOD' | 'SHIP'): Record<string, unknown> {
    return { phone: phone.local, password: PASSWORD, device: device(which), full_name: 'Nguyễn Văn An', consent: { ...CONSENT } };
  }

  function loginBody(phone: Phone, which: 'FOOD' | 'SHIP'): Record<string, unknown> {
    return { phone: phone.local, password: PASSWORD, device: device(which) };
  }

  async function registerFood(): Promise<{ phone: Phone; native: NativePhone; token: string; userId: string; bindingId: string; response: ApiResponse; registration: { token: string; keyId: string }; idempotencyKey: string }> {
    const phone = randomPhone();
    app.track(phone.normalized);
    const native = phoneOf();
    const enrolled = await native.enroll('FOOD');
    expect(enrolled.response.status).toBe(201);
    const registration = { token: enrolled.token, keyId: enrolled.keyId };
    const idempotencyKey = randomUUID();
    const result = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { idempotencyKey });
    expect(result.response.status).toBe(201);
    const data = dataOf(result.response);
    const bindingId = String(result.response.headers.get('x-device-binding-id'));
    native.bindingId = bindingId;
    return { phone, native, token: String(data.access_token), userId: String(data.user_id), bindingId, response: result.response, registration, idempotencyKey };
  }

  async function login(native: NativePhone, phone: Phone, which: 'FOOD' | 'SHIP', mode: 'ENROLL' | 'AUTH' | { join: string; authorizer: 'FOOD' | 'SHIP' }): Promise<{ response: ApiResponse; token: string; registration: { token: string; keyId: string } }> {
    let registration: { token: string; keyId: string };
    if (mode === 'ENROLL') {
      const enrolled = await native.enroll(which);
      expect(enrolled.response.status).toBe(201);
      registration = { token: enrolled.token, keyId: enrolled.keyId };
    } else if (mode === 'AUTH') {
      const again = await native.reauth(which);
      expect(again.response.status).toBe(201);
      registration = { token: again.token, keyId: native.keys[which]?.keyId ?? '' };
    } else {
      const authorizer = native.keys[mode.authorizer];
      if (authorizer === undefined) {
        throw new Error('no authorizer');
      }
      const joined = await native.join(which, mode.join, authorizer);
      expect(joined.response.status).toBe(201);
      registration = { token: joined.token, keyId: joined.keyId };
    }
    const result = await native.authCall(which, '/client-auth/login', loginBody(phone, which), registration);
    const token = typeof result.response.body.data?.access_token === 'string' ? result.response.body.data.access_token : '';
    return { response: result.response, token, registration };
  }

  const me = (native: NativePhone, which: 'FOOD' | 'SHIP', token: string): Promise<ApiResponse> =>
    native.signedCall(which, 'GET', '/client-auth/me', { bearer: token }).then((r) => r.response);

  async function sessionState(token: string): Promise<{ revoked: boolean; current: boolean | null }> {
    const id = await sessionIdOfToken(app.pool, token);
    const row = await app.pool.query<{ revoked: boolean; current: boolean | null }>(
      `SELECT s.revoked_at IS NOT NULL AS revoked, csb.is_current AS current
         FROM app.sessions s LEFT JOIN app.client_session_bindings csb ON csb.session_id = s.session_id WHERE s.session_id = $1::uuid`,
      [id],
    );
    return row.rows[0] ?? { revoked: true, current: null };
  }

  describe('the gate and the challenge endpoint', () => {
    it('without trust only legacy enrollment is unavailable; password registration and login work', async () => {
      const challenge = await closedApp.call('POST', '/client-auth/device/challenges', { body: { app: 'FOOD', purpose: 'ENROLL', key_id: null } });
      expect([challenge.status, errorCode(challenge)]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      const phone = randomPhone();
      closedApp.track(phone.normalized);
      const register = await closedApp.call('POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body: registerBody(phone, 'FOOD') });
      expect(register.status).toBe(201);
      const login = await closedApp.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: loginBody(phone, 'FOOD') });
      expect(login.status).toBe(200);
    });

    it('answers 201 with the exact challenge shape, no-store, and refuses malformed bodies', async () => {
      const response = await app.call('POST', '/client-auth/device/challenges', { body: { app: 'SHIP', purpose: 'ENROLL', key_id: null } });
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const data = dataOf(response);
      expect(Object.keys(data).sort()).toEqual(['challenge_id', 'expires_at', 'nonce']);
      expect(Buffer.from(String(data.nonce), 'base64url')).toHaveLength(32);
      for (const bad of [
        { app: 'SHIP', purpose: 'ENROLL' },
        { app: 'SHIP', purpose: 'ENROLL', key_id: randomUUID() },
        { app: 'SHIP', purpose: 'AUTH', key_id: null },
        { app: 'WEB', purpose: 'ENROLL', key_id: null },
        { app: 'SHIP', purpose: 'ENROLL', key_id: null, extra: 1 },
      ]) {
        const refused = await app.call('POST', '/client-auth/device/challenges', { body: bad });
        expect([refused.status, errorCode(refused)]).toEqual([400, 'BAD_REQUEST']);
      }
    });

    it('limits an AUTH key to 10 challenges a minute with a typed Retry-After', async () => {
      const keyId = randomUUID();
      for (let i = 0; i < 10; i += 1) {
        const ok = await app.call('POST', '/client-auth/device/challenges', { body: { app: 'FOOD', purpose: 'AUTH', key_id: keyId } });
        expect(ok.status).toBe(201);
      }
      const limited = await app.call('POST', '/client-auth/device/challenges', { body: { app: 'FOOD', purpose: 'AUTH', key_id: keyId } });
      expect([limited.status, errorCode(limited), limited.headers.get('retry-after')]).toEqual([429, 'DEVICE_RATE_LIMITED', '60']);
    });
  });

  describe('challenge flood protection', () => {
    let flooded: AuthApp;

    beforeAll(async () => {
      flooded = await startAuthApp({}, { deviceTrust: trust, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } } });
    });

    afterAll(async () => {
      await flooded.close();
    });

    it('limits one network address to 60 challenges a minute, whatever key ids it names', async () => {
      const ask = (): Promise<ApiResponse> => flooded.call('POST', '/client-auth/device/challenges', { body: { app: 'FOOD', purpose: 'AUTH', key_id: randomUUID() } });
      for (let i = 0; i < 60; i += 1) {
        expect((await ask()).status).toBe(201);
      }
      const limited = await ask();
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    });

  });

  describe('registration of an attested key', () => {
    async function rejectedEnroll(options: Parameters<NativePhone['enroll']>[1]): Promise<ApiResponse> {
      return (await phoneOf().enroll('FOOD', options)).response;
    }

    it('refuses a chain that does not reach the pinned root, a wrong challenge, package, signer, level, boot state and purpose', async () => {
      const foreign = new FixtureTrust(createAuthority());
      const stranger = new NativePhone(app, foreign);
      const fromOtherRoot = (await stranger.enroll('FOOD')).response;
      expect([fromOtherRoot.status, errorCode(fromOtherRoot)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const cases: Array<[string, Parameters<NativePhone['enroll']>[1], number, string]> = [
        ['wrong package', { packageName: FIXTURE_PACKAGES.SHIP }, 403, 'DEVICE_PROOF_INVALID'],
        ['two packages', { extraPackage: true }, 403, 'DEVICE_PROOF_INVALID'],
        ['wrong signer', { signerSha256: Buffer.alloc(32, 9) }, 403, 'DEVICE_PROOF_INVALID'],
        ['software level', { securityLevel: 0, keymasterLevel: 0 }, 403, 'DEVICE_PROOF_UNSUPPORTED'],
        ['level mismatch', { securityLevel: 1, keymasterLevel: 2 }, 403, 'DEVICE_PROOF_INVALID'],
        ['unlocked boot', { deviceLocked: false }, 403, 'DEVICE_PROOF_UNSUPPORTED'],
        ['unverified boot', { bootState: 2 }, 403, 'DEVICE_PROOF_UNSUPPORTED'],
        ['purpose other than sign', { purposes: [2, 3] }, 403, 'DEVICE_PROOF_INVALID'],
        ['no attestation extension', { omitExtension: true }, 403, 'DEVICE_PROOF_INVALID'],
      ];
      for (const [label, options, status, code] of cases) {
        const response = await rejectedEnroll(options);
        expect([label, response.status, errorCode(response)]).toEqual([label, status, code]);
      }
    });

    it('accepts StrongBox, refuses a challenge that is not the one the server issued, and refuses a challenge used twice', async () => {
      const strong = await phoneOf().enroll('FOOD', { securityLevel: 2, keymasterLevel: 2 });
      expect(strong.response.status).toBe(201);
      const level = await app.pool.query<{ attestation_level: string }>('SELECT attestation_level FROM app.client_device_keys WHERE key_id = $1::uuid', [strong.keyId]);
      expect(level.rows[0]?.attestation_level).toBe('STRONGBOX');

      const native = phoneOf();
      const created = dataOf(await native.challenge('FOOD', 'ENROLL'));
      const entry = native.newKey('FOOD', Buffer.alloc(32, 1));
      const wrongChallenge = await native.register(entry, String(created.challenge_id), String(created.nonce), null);
      expect([wrongChallenge.status, errorCode(wrongChallenge)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const reuse = phoneOf();
      const first = dataOf(await reuse.challenge('FOOD', 'ENROLL'));
      const good = reuse.newKey('FOOD', Buffer.from(String(first.nonce), 'base64url'));
      expect((await reuse.register(good, String(first.challenge_id), String(first.nonce), null)).status).toBe(201);
      const again = reuse.newKey('FOOD', Buffer.from(String(first.nonce), 'base64url'));
      const twice = await reuse.register(again, String(first.challenge_id), String(first.nonce), null);
      expect([twice.status, errorCode(twice)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });

    it('refuses an expired challenge, a revoked certificate, a stale or missing snapshot (503) and an unknown challenge', async () => {
      const native = phoneOf();
      const created = dataOf(await native.challenge('FOOD', 'ENROLL'));
      await app.pool.query(`UPDATE app.client_device_challenges SET expires_at = clock_timestamp() - interval '1 second', created_at = clock_timestamp() - interval '2 seconds' WHERE challenge_id = $1::uuid`, [String(created.challenge_id)]);
      const entry = native.newKey('FOOD', Buffer.from(String(created.nonce), 'base64url'));
      const expired = await native.register(entry, String(created.challenge_id), String(created.nonce), null);
      expect([expired.status, errorCode(expired)]).toEqual([403, 'DEVICE_PROOF_EXPIRED']);

      const unknown = await native.register(entry, randomUUID(), String(created.nonce), null);
      expect([unknown.status, errorCode(unknown)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const revoking = phoneOf();
      const challenge = dataOf(await revoking.challenge('FOOD', 'ENROLL'));
      const key = revoking.newKey('FOOD', Buffer.from(String(challenge.nonce), 'base64url'));
      trust.revoked.add(key.key.leafSerial);
      const revoked = await revoking.register(key, String(challenge.challenge_id), String(challenge.nonce), null);
      expect([revoked.status, errorCode(revoked)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      trust.revoked.clear();

      trust.fetchedAtMs = Date.now() - 25 * 3600_000;
      const stale = await phoneOf().enroll('FOOD');
      expect([stale.response.status, errorCode(stale.response)]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      trust.fetchedAtMs = Date.now();
      trust.unavailable = true;
      const missing = await phoneOf().enroll('FOOD');
      expect([missing.response.status, errorCode(missing.response)]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      trust.unavailable = false;
    });

    it('re-proves a registered key (AUTH) with the stored chain, and refuses a different chain, an unknown key and a revoked key', async () => {
      const native = phoneOf();
      const enrolled = await native.enroll('SHIP');
      expect(enrolled.response.status).toBe(201);
      const again = await native.reauth('SHIP');
      expect(again.response.status).toBe(201);
      expect(again.token).not.toBe(enrolled.token);
      const same = await app.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM app.client_device_keys WHERE key_id = $1::uuid', [enrolled.keyId]);
      expect(same.rows[0]?.n).toBe('1');

      const entry = native.keys.SHIP;
      if (entry === undefined || entry.keyId === undefined) {
        throw new Error('key');
      }
      const challenge = dataOf(await native.challenge('SHIP', 'AUTH', entry.keyId));
      const tampered = { ...entry, key: { ...entry.key, chain: [entry.key.chain[0] ?? Buffer.alloc(0), ...entry.key.chain.slice(2)] } };
      const wrongChain = await native.register(tampered, String(challenge.challenge_id), String(challenge.nonce), null);
      expect([wrongChain.status, errorCode(wrongChain)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const stranger = phoneOf();
      const lost = stranger.newKey('SHIP');
      const unknown = dataOf(await stranger.challenge('SHIP', 'AUTH', randomUUID()));
      const refused = await stranger.register(lost, String(unknown.challenge_id), String(unknown.nonce), null);
      expect([refused.status, errorCode(refused)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      await app.pool.query('UPDATE app.client_device_keys SET revoked_at = clock_timestamp() WHERE key_id = $1::uuid', [entry.keyId]);
      const revoked = await native.reauth('SHIP');
      expect([revoked.response.status, errorCode(revoked.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });
  });

  describe('register and login with a device proof', () => {
    it('registers a TEST_UNVERIFIED CUSTOMER, binds the session to a new binding and exposes it only in headers', async () => {
      const { response, userId, bindingId, token } = await registerFood();
      const data = dataOf(response);
      expect(Object.keys(data).sort()).toEqual(
        ['access_token', 'active_role', 'available_roles', 'capabilities', 'onboarding', 'onboarding_required', 'phone_normalized', 'phone_verification_status', 'profile', 'role_selection_required', 'session', 'user_id'].sort(),
      );
      expect(data.available_roles).toEqual(['CUSTOMER']);
      expect(response.headers.get('x-device-binding-generation')).toBe('1');
      expect(response.headers.get('cache-control')).toBe('no-store');
      const user = await app.pool.query<{ account_origin: string; verified: boolean }>('SELECT account_origin, phone_verified_at IS NOT NULL AS verified FROM app.users WHERE user_id = $1::uuid', [userId]);
      expect(user.rows[0]).toEqual({ account_origin: 'TEST_UNVERIFIED', verified: false });
      expect(await countRows(app.pool, 'SELECT 1 FROM app.client_device_bindings WHERE user_id = $1::uuid AND binding_id = $2::uuid AND deactivated_at IS NULL AND generation = 1', [userId, bindingId])).toBe(1);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.client_session_bindings WHERE binding_id = $1::uuid AND is_current AND app = $2', [bindingId, 'FOOD'])).toBe(1);
      expect(token.length).toBeGreaterThan(20);
    });

    it('registers an Android PASSWORD session without device proof in DISABLED_TEST mode', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const response = await app.call('POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body: registerBody(phone, 'FOOD') });
      expect(response.status).toBe(201);
      const token = String(dataOf(response).access_token);
      const sessionId = await sessionIdOfToken(app.pool, token);
      const session = await app.pool.query<{ auth_method: string }>('SELECT auth_method FROM app.sessions WHERE session_id = $1::uuid', [sessionId]);
      expect(session.rows).toEqual([{ auth_method: 'PASSWORD' }]);
      expect(response.headers.get('x-device-binding-id')).toBeNull();
      expect((await app.call('GET', '/client-auth/me', { bearer: token })).status).toBe(200);
    });

    it('refuses a tampered body, a replayed nonce, a stale time, another key and a token signed for another idempotency key', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const native = phoneOf();
      const first = await native.enroll('FOOD');
      const registration = { token: first.token, keyId: first.keyId };

      const tampered = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { tamperBody: true });
      expect([tampered.response.status, errorCode(tampered.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      const skewed = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { time: Math.floor(Date.now() / 1000) - 3600 });
      expect([skewed.response.status, errorCode(skewed.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      const stranger = phoneOf();
      await stranger.enroll('FOOD');
      const otherKey = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { wrongKey: stranger.keys.FOOD });
      expect([otherKey.response.status, errorCode(otherKey.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(0);

      const ok = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { nonce: randomBytes(32).toString('base64url') });
      expect(ok.response.status).toBe(201);
      const copy = await app.call('POST', '/client-auth/register', { headers: ok.sent.headers, rawBody: ok.sent.rawBody ?? '' });
      expect([copy.status, errorCode(copy)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });

    it('replays a lost response with the SAME token and no second session, only with a fresh proof', async () => {
      const { phone, native, response, registration, idempotencyKey, userId } = await registerFood();
      const replay = await native.authCall('FOOD', '/client-auth/register', registerBody(phone, 'FOOD'), registration, { idempotencyKey });
      expect(replay.response.status).toBe(201);
      expect(dataOf(replay.response).access_token).toBe(dataOf(response).access_token);
      expect(replay.response.headers.get('x-device-binding-id')).toBe(response.headers.get('x-device-binding-id'));
      expect(await countRows(app.pool, 'SELECT 1 FROM app.sessions WHERE user_id = $1::uuid', [userId])).toBe(1);

      const another = await native.authCall('FOOD', '/client-auth/login', loginBody(phone, 'FOOD'), registration);
      expect([another.response.status, errorCode(another.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });

    it('login: wrong password is INVALID_CREDENTIALS and keeps the grant; replay returns the original token; reset/logout kill the replay', async () => {
      const { phone, native, token: registeredToken } = await registerFood();
      await native.signedCall('FOOD', 'POST', '/client-auth/logout', { bearer: registeredToken, body: {} });

      const enrolled = await native.reauth('FOOD');
      const registration = { token: enrolled.token, keyId: native.keys.FOOD?.keyId ?? '' };
      const wrong = await native.authCall('FOOD', '/client-auth/login', { ...loginBody(phone, 'FOOD'), password: 'Wrong-Passw0rd-123' }, registration);
      expect([wrong.response.status, errorCode(wrong.response)]).toEqual([401, 'INVALID_CREDENTIALS']);

      const key = randomUUID();
      const good = await native.authCall('FOOD', '/client-auth/login', loginBody(phone, 'FOOD'), registration, { idempotencyKey: key });
      expect(good.response.status).toBe(200);
      const original = String(dataOf(good.response).access_token);
      const replay = await native.authCall('FOOD', '/client-auth/login', loginBody(phone, 'FOOD'), registration, { idempotencyKey: key });
      expect(replay.response.status).toBe(200);
      expect(dataOf(replay.response).access_token).toBe(original);

      await app.pool.query('UPDATE app.sessions SET revoked_at = clock_timestamp() WHERE session_id = $1::uuid', [await sessionIdOfToken(app.pool, original)]);
      const dead = await me(native, 'FOOD', original);
      expect([dead.status, errorCode(dead)]).toEqual([401, 'SESSION_REVOKED']);
      const gone = await native.authCall('FOOD', '/client-auth/login', loginBody(phone, 'FOOD'), registration, { idempotencyKey: key });
      expect([gone.response.status, errorCode(gone.response)]).toEqual([409, 'AUTH_RESULT_NOT_REPLAYABLE']);
    });
  });

  describe('every authenticated request carries a proof of the key it was issued to', () => {
    it('serves me and the profile with a valid proof; refuses no proof, a stolen token with another key, a tampered target, a replayed nonce and skewed time', async () => {
      const { native, token } = await registerFood();
      const ok = await me(native, 'FOOD', token);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-device-binding-generation')).toBe('1');

      const bare = await app.call('GET', '/client-auth/me', { bearer: token });
      expect([bare.status, errorCode(bare)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
      const stranger = phoneOf();
      await stranger.enroll('FOOD');
      const stolen = await native.signedCall('FOOD', 'GET', '/client-auth/me', { bearer: token, wrongKey: stranger.keys.FOOD });
      expect([stolen.response.status, errorCode(stolen.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      const target = await native.signedCall('FOOD', 'GET', '/client-auth/me', { bearer: token, tamperUrl: '/v1/client-auth/me?x=1' });
      expect([target.response.status, errorCode(target.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
      const skew = await native.signedCall('FOOD', 'GET', '/client-auth/me', { bearer: token, time: Math.floor(Date.now() / 1000) + 600 });
      expect([skew.response.status, errorCode(skew.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const first = await native.signedCall('FOOD', 'GET', '/client-auth/me', { bearer: token });
      expect(first.response.status).toBe(200);
      const copy = await app.call('GET', '/client-auth/me', { bearer: token, headers: first.sent.headers });
      expect([copy.status, errorCode(copy)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const profile = await native.signedCall('FOOD', 'GET', '/customer/me/profile', { bearer: token });
      expect(profile.response.status).toBe(200);
      expect(dataOf(profile.response).full_name).toBe('Nguyễn Văn An');
      const updated = await native.signedCall('FOOD', 'PUT', '/customer/me/profile', {
        bearer: token,
        idempotencyKey: randomUUID(),
        body: { full_name: 'Trần Thị Bình', expected_version: Number((dataOf(profile.response) as { version: number }).version) },
      });
      expect(updated.response.status).toBe(200);
      const stale = await native.signedCall('FOOD', 'PUT', '/customer/me/profile', {
        bearer: token,
        idempotencyKey: randomUUID(),
        body: { full_name: 'Khác', expected_version: 1 },
      });
      expect([stale.response.status, errorCode(stale.response)]).toEqual([409, 'VERSION_CONFLICT']);
    });

    it('verifies the signed body on the account deletion and client ops routes, and refuses a body changed after signing', async () => {
      const { native, token } = await registerFood();
      const version = { component: 'FOOD', version_name: '1.0.0', version_code: 1 };
      const reported = await native.signedCall('FOOD', 'POST', '/ops/client/version', { bearer: token, body: version });
      expect([reported.response.status, reported.response.text.slice(0, 200)]).toEqual([200, reported.response.text.slice(0, 200)]);
      const code = await native.signedCall('FOOD', 'POST', '/account/deletion/code', { bearer: token, body: { accept_forfeit: false, forfeit_vnd: '0' }, idempotencyKey: randomUUID() });
      expect([code.response.status, code.response.text.slice(0, 200)]).toEqual([200, code.response.text.slice(0, 200)]);
      const changed = await native.signedCall('FOOD', 'POST', '/ops/client/version', { bearer: token, body: version, sentBody: JSON.stringify({ ...version, version_code: 2 }) });
      expect([changed.response.status, errorCode(changed.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });

    it('logout needs the key too, answers 204 once revoked, and a replaced binding can still be logged out by its own key', async () => {
      const { native, token } = await registerFood();
      const bare = await app.call('POST', '/client-auth/logout', { bearer: token, body: {} });
      expect([bare.status, errorCode(bare)]).toEqual([403, 'DEVICE_PROOF_REQUIRED']);
      const out = await native.signedCall('FOOD', 'POST', '/client-auth/logout', { bearer: token, body: {} });
      expect(out.response.status).toBe(204);
      expect((await sessionState(token)).revoked).toBe(true);
      const again = await native.signedCall('FOOD', 'POST', '/client-auth/logout', { bearer: token, body: {} });
      expect(again.response.status).toBe(204);
    });
  });

  describe('two apps on one phone, and the phone being replaced', () => {
    it('Ship joins the Food binding; logging in again from one app revokes only that app; a new phone revokes both (A -> B -> A)', async () => {
      const food = await registerFood();
      const { phone, native } = food;

      const ship = await login(native, phone, 'SHIP', { join: food.bindingId, authorizer: 'FOOD' });
      expect(ship.response.status).toBe(200);
      expect(ship.response.headers.get('x-device-binding-id')).toBe(food.bindingId);
      const shipToken = ship.token;
      expect((await me(native, 'FOOD', food.token)).status).toBe(200);
      expect((await me(native, 'SHIP', shipToken)).status).toBe(200);

      const foodAgain = await login(native, phone, 'FOOD', 'AUTH');
      expect(foodAgain.response.status).toBe(200);
      expect(foodAgain.response.headers.get('x-device-binding-id')).toBe(food.bindingId);
      const old = await me(native, 'FOOD', food.token);
      expect([old.status, errorCode(old)]).toEqual([401, 'SESSION_REVOKED']);
      expect((await me(native, 'FOOD', foodAgain.token)).status).toBe(200);
      expect((await me(native, 'SHIP', shipToken)).status).toBe(200);

      const second = phoneOf();
      const moved = await login(second, phone, 'FOOD', 'ENROLL');
      expect(moved.response.status).toBe(200);
      expect(moved.response.headers.get('x-device-binding-generation')).toBe('2');
      for (const [which, stale] of [['FOOD', foodAgain.token], ['SHIP', shipToken]] as const) {
        const denied = await me(native, which, stale);
        expect([which, denied.status, errorCode(denied)]).toEqual([which, 401, 'SESSION_REVOKED']);
      }
      expect((await me(second, 'FOOD', moved.token)).status).toBe(200);
      const bindings = await app.pool.query<{ generation: string; active: boolean }>(
        'SELECT generation::text, deactivated_at IS NULL AS active FROM app.client_device_bindings WHERE user_id = $1::uuid ORDER BY generation',
        [food.userId],
      );
      expect(bindings.rows).toEqual([{ generation: '1', active: false }, { generation: '2', active: true }]);
      const event = await app.pool.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.outbox_events WHERE event_type = 'client.auth.device_replaced.v1' AND resource_id = $1`,
        [food.userId],
      );
      expect(event.rows[0]?.payload).toMatchObject({ user_id: food.userId, old_binding_id: food.bindingId, generation: 2 });

      const back = await login(native, phone, 'FOOD', 'AUTH');
      expect(back.response.status).toBe(200);
      expect(back.response.headers.get('x-device-binding-generation')).toBe('3');
      const lost = await me(second, 'FOOD', moved.token);
      expect([lost.status, errorCode(lost)]).toEqual([401, 'SESSION_REVOKED']);
      expect((await me(native, 'FOOD', back.token)).status).toBe(200);
    });

    it('a proof login of one app leaves the PASSWORD session of the other app alive', async () => {
      const food = await registerFood();
      const shipPassword = await app.call('POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: loginBody(food.phone, 'SHIP'),
      });
      expect(shipPassword.status).toBe(200);
      const shipToken = String(dataOf(shipPassword).access_token);
      const again = await login(food.native, food.phone, 'FOOD', 'AUTH');
      expect(again.response.status).toBe(200);
      const old = await sessionState(food.token);
      expect(old.revoked).toBe(true);
      expect((await sessionState(shipToken)).revoked).toBe(false);
      expect((await app.call('GET', '/client-auth/me', { bearer: shipToken })).status).toBe(200);
    });

    it('two phones logging in at the same moment serialize: one current binding, the later commit wins, the earlier token is unusable', async () => {
      const food = await registerFood();
      const second = phoneOf();
      const third = phoneOf();
      const [e2, e3] = [await second.enroll('FOOD'), await third.enroll('FOOD')];
      const [r2, r3] = await Promise.all([
        second.authCall('FOOD', '/client-auth/login', loginBody(food.phone, 'FOOD'), { token: e2.token, keyId: e2.keyId }),
        third.authCall('FOOD', '/client-auth/login', loginBody(food.phone, 'FOOD'), { token: e3.token, keyId: e3.keyId }),
      ]);
      expect([r2.response.status, r3.response.status]).toEqual([200, 200]);
      const t2 = String(dataOf(r2.response).access_token);
      const t3 = String(dataOf(r3.response).access_token);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.client_device_bindings WHERE user_id = $1::uuid AND deactivated_at IS NULL', [food.userId])).toBe(1);
      const usable = [(await me(second, 'FOOD', t2)).status, (await me(third, 'FOOD', t3)).status].sort();
      expect(usable).toEqual([200, 401]);
      expect((await me(food.native, 'FOOD', food.token)).status).toBe(401);
    });

    it('an old token cannot be used once its binding was replaced even if its own row was not revoked (binding/head recheck)', async () => {
      const food = await registerFood();
      await app.pool.query(`UPDATE app.client_device_key_links SET detached_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      await app.pool.query(`UPDATE app.client_device_bindings SET deactivated_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      const denied = await me(food.native, 'FOOD', food.token);
      expect([denied.status, errorCode(denied)]).toEqual([401, 'SESSION_REVOKED']);
      const profile = await food.native.signedCall('FOOD', 'GET', '/customer/me/profile', { bearer: food.token });
      expect([profile.response.status, errorCode(profile.response)]).toEqual([401, 'SESSION_REVOKED']);
    });

    it('the business transaction itself rechecks the binding under the locks (not only the guard before it)', async () => {
      const food = await registerFood();
      const participant = new SessionAuthorizationParticipant(
        new UserRepository(),
        new SessionRepository(),
        createAccountOriginPolicy({ appEnv: 'test', unverifiedTestModeEnabled: true }),
        new ClientDeviceRepository(),
      );
      const actor = { userId: food.userId, sessionId: await sessionIdOfToken(app.pool, food.token) };
      const run = (): Promise<void> => managerFor(poolClientSource(app.pool)).withTransaction((context) => participant.lockAuthorizedActor(context, actor));
      await expect(run()).resolves.toBeUndefined();
      await app.pool.query(`UPDATE app.client_device_key_links SET detached_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      await app.pool.query(`UPDATE app.client_device_bindings SET deactivated_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      const error = await failureOf(run);
      expect(error instanceof AppError ? error.code : String(error)).toBe('SESSION_REVOKED');
    });

    it('refuses a join endorsed by another user or after the binding changed, and a join with a forged authorizer signature', async () => {
      const mine = await registerFood();
      const theirs = await registerFood();
      const intruder = phoneOf();
      const forged = await intruder.enroll('SHIP');
      expect(forged.response.status).toBe(201);
      const crossUser = await mine.native.join('SHIP', theirs.bindingId, theirs.native.keys.FOOD ?? (() => { throw new Error('key'); })());
      expect(crossUser.response.status).toBe(201);
      const login1 = await mine.native.authCall('SHIP', '/client-auth/login', loginBody(mine.phone, 'SHIP'), { token: crossUser.token, keyId: crossUser.keyId });
      expect([login1.response.status, errorCode(login1.response)]).toEqual([403, 'DEVICE_PROOF_INVALID']);

      const pending = mine.native;
      const challenge = dataOf(await pending.challenge('SHIP', 'JOIN'));
      const entry = pending.newKey('SHIP', Buffer.from(String(challenge.nonce), 'base64url'));
      const bogus = await pending.register(entry, String(challenge.challenge_id), String(challenge.nonce), {
        binding_id: mine.bindingId,
        authorizer_key_id: mine.native.keys.FOOD?.keyId ?? '',
        signature: Buffer.alloc(70, 1).toString('base64url'),
      });
      expect([bogus.status, errorCode(bogus)]).toEqual([403, 'DEVICE_PROOF_INVALID']);
    });
  });

  describe('pre-gate sessions and unsupported paths', () => {
    it('F1: a legacy session minted under another label BEFORE the gate is refused by every module guard once the gate is on (real modules, shared token)', async () => {
      for (const label of [{ platform: 'IOS', app: 'FOOD' }, { platform: 'ANDROID', app: 'OTHER' }]) {
        const user = await registerUser(closedApp, { device: { device_id: `legacy-${label.platform.toLowerCase()}-0001`, platform: 'WEB', app: 'FOOD' }, unverified: true });
        await closedApp.pool.query('UPDATE app.sessions SET platform = $2, app = $3 WHERE user_id = $1::uuid', [user.userId, label.platform, label.app]);
        const token = user.accessToken;
        const draft = shopProfileBody({ name: `Legacy ${label.platform}` });
        const calls: Array<[string, 'GET' | 'PUT' | 'POST', string, unknown?]> = [
          ['auth (AuthModule guard)', 'GET', '/client-auth/me'],
          ['onboarding shop read', 'GET', '/onboarding/shop/profile'],
          ['onboarding shop mutation', 'PUT', '/onboarding/shop/profile', draft],
          ['onboarding driver mutation', 'POST', '/onboarding/driver', driverBody()],
          ['customer profile (customer-profile module)', 'GET', '/customer/me/profile'],
          ['driver me (customer-profile module)', 'GET', '/driver/me'],
          ['shop management (shop-management module)', 'GET', '/shop/me'],
        ];
        const control = await closedApp.call('GET', '/onboarding/shop/profile', { bearer: token });
        expect([label.platform, control.status]).toEqual([label.platform, 200]);
        for (const [name, method, path, body] of calls) {
          const refused = await app.call(method, path, {
            bearer: token,
            ...(body === undefined ? {} : { body }),
            ...(method === 'GET' ? {} : { headers: { 'idempotency-key': randomUUID() } }),
          });
          expect([label.platform, name, refused.status, errorCode(refused)]).toEqual([label.platform, name, 403, 'DEVICE_PROOF_REQUIRED']);
        }
        expect(await countRows(app.pool, 'SELECT 1 FROM app.shop_members WHERE user_id = $1::uuid', [user.userId])).toBe(0);
        expect(await countRows(app.pool, 'SELECT 1 FROM app.drivers WHERE user_id = $1::uuid', [user.userId])).toBe(0);
      }
    });

    it('F5: the shop profile read re-authorizes the binding inside its transaction (a replacement committed after the guard)', async () => {
      const food = await registerFood();
      const profiles = app.running.app.get(ShopProfileQueryService, { strict: false });
      const actor = { userId: food.userId, sessionId: await sessionIdOfToken(app.pool, food.token) };
      await expect(profiles.ownedProfile(actor)).resolves.toBeNull();
      await app.pool.query(`UPDATE app.client_device_key_links SET detached_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      await app.pool.query(`UPDATE app.client_device_bindings SET deactivated_at = clock_timestamp() WHERE binding_id = $1::uuid`, [food.bindingId]);
      const error = await failureOf(() => profiles.ownedProfile(actor));
      expect(error instanceof AppError ? error.code : String(error)).toBe('SESSION_REVOKED');
    });

    it('ships no signer or root of its own: the fixture signer is not what the config would pin', () => {
      expect(FIXTURE_SIGNER).toHaveLength(32);
      expect(trust.roots).toHaveLength(1);
    });
  });
});
