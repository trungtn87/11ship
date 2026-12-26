import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { SmsQueueService } from '../../apps/backend/src/integrations/sms-gateway/sms-queue-service';
import { SmsQueueSweeper } from '../../apps/backend/src/integrations/sms-gateway/sms-queue-sweeper';
import { runSmsGatewayCli } from '../../apps/backend/src/integrations/sms-gateway/cli/sms-gateway-cli';
import { SmsGatewayConfig } from '../../apps/backend/src/platform/config/sms-gateway-config';
import { Argon2idPasswordHasher } from '../../apps/backend/src/accounts/auth/password-hasher';
import { digestToken } from '../../apps/backend/src/accounts/auth/tokens';
import { computeOtpDigest } from '../../apps/backend/src/accounts/auth/otp';
import { VerificationService } from '../../apps/backend/src/accounts/auth/verification-service';
import { OTP_REGISTER_SUBNET_HMAC_DOMAIN } from '../../apps/backend/src/accounts/auth/auth-constants';
import { registerSubnetOf } from '../../apps/backend/src/accounts/auth/otp-client-ip';
import {
  AdminApp,
  adminTestEnv,
  count,
  createAdminMember,
  createSystem,
  enrollAndLogin,
  loginBody,
  sessionCookies,
  startAdminApp,
} from './support/admin-fixtures';
import { api, ApiResponse, dataOf, CONSENT, errorCode, grantRole, PASSWORD, Phone, randomPhone } from './support/auth-fixtures';
import { logContainsClearOtp, rowsContainClearOtp, TECHNICAL_COLUMNS, TECHNICAL_ID_COLUMNS, TECHNICAL_JSON_KEYS, tableContainsClearOtp } from './support/otp-scan';
import { loadIntegrationConfig, setOtpPolicy } from './support/test-helpers';

const NEW_PASSWORD = 'Brand-New-Passw0rd-7';
const CLIENT_AUTH_ON = { clientAuth: { termsVersion: CONSENT.terms_version, privacyVersion: CONSENT.privacy_version } };

const OPEN: SmsGatewayConfig = {
  recipientMode: 'OPEN',
  allowlist: new Set(),
  limitPhonePerHour: 3,
  limitPhonePerDay: 5,
  limitGlobalPerDay: 1000,
  onlineWindowSeconds: 90,
  leaseSeconds: 60,
  pollSeconds: 5,
};

interface Paired {
  readonly deviceId: string;
  readonly token: string;
}

async function ctl(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSmsGatewayCli({ env: adminTestEnv(), argv, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

async function pair(label = 'Test phone'): Promise<Paired> {
  const result = await ctl('pair', '--label', label);
  expect(result.code).toBe(0);
  const deviceId = /paired device ([0-9a-f-]{36})/.exec(result.out.join('\n'))?.[1];
  const token = /: ([A-Za-z0-9_-]{43})$/.exec(result.out[1] ?? '')?.[1];
  if (deviceId === undefined || token === undefined) {
    throw new Error('pairing output was not understood');
  }
  return { deviceId, token };
}

describe('issue #102 SMS gateway: queue, gateway API, REGISTER and RESET_PASSWORD OTP', () => {
  let app: AdminApp;
  let closed: AdminApp;
  let device: Paired;
  const hasher = new Argon2idPasswordHasher();

  const gw = (token: string, path: string, body: unknown = {}): Promise<ApiResponse> =>
    api(app.running.baseUrl, 'POST', `/sms-gateway${path}`, { bearer: token, body });
  const claim = async (token = device.token) => dataOf(await gw(token, '/jobs/claim', { sms_permission: true, paused: false })).job as
    | { job_id: string; attempt_id: string; to: string; text: string; lease_seconds: number }
    | null;
  const ack = (job: { job_id: string; attempt_id: string }, result: string, token = device.token, attemptId = job.attempt_id): Promise<ApiResponse> =>
    gw(token, `/jobs/${job.job_id}/ack`, { attempt_id: attemptId, result });
  const otpOf = (text: string): string => /([0-9]{6})/.exec(text)?.[1] as string;
  const heartbeat = (token = device.token, body: Record<string, unknown> = { app_version: '0.2.0', sms_permission: true, paused: false }) => gw(token, '/heartbeat', body);

  const requestRegisterOtp = (phone: Phone, target: AdminApp = app): Promise<ApiResponse> =>
    api(target.running.baseUrl, 'POST', '/auth/phone-verifications', { body: { phone: phone.local, purpose: 'REGISTER' } });
  const verifyRegister = (id: string, otp: string): Promise<ApiResponse> =>
    api(app.running.baseUrl, 'POST', `/auth/phone-verifications/${id}/verify`, { body: { otp } });
  const requestResetOtp = (phoneLocal: string, target: AdminApp = app, prefix = '/account-recovery'): Promise<ApiResponse> =>
    api(target.running.baseUrl, 'POST', `${prefix}/otp`, { body: { phone: phoneLocal } });
  const verifyReset = (id: string, otp: string, prefix = '/account-recovery'): Promise<ApiResponse> =>
    api(app.running.baseUrl, 'POST', `${prefix}/otp/${id}/verify`, { body: { otp } });
  const resetPassword = (token: string, password: string = NEW_PASSWORD, key: string = randomUUID(), prefix = '/account-recovery'): Promise<ApiResponse> =>
    api(app.running.baseUrl, 'POST', `${prefix}/reset`, { headers: { 'idempotency-key': key }, body: { verification_token: token, password } });
  const deliveryOf = async (id: string): Promise<string> => String(dataOf(await api(app.running.baseUrl, 'GET', `/auth/phone-verifications/${id}`)).delivery_status);

  const challenge = async (id: string) =>
    (await app.pool.query<{ status: string; attempt_count: number }>('SELECT status, attempt_count FROM app.phone_verifications WHERE verification_id = $1::uuid', [id])).rows[0];
  const jobOf = async (verificationId: string) =>
    (
      await app.pool.query<{ job_id: string; status: string; has_payload: boolean; result_code: string | null; purpose: string }>(
        'SELECT job_id, status, (payload_ciphertext IS NOT NULL) AS has_payload, result_code, purpose FROM app.sms_jobs WHERE verification_id = $1::uuid',
        [verificationId],
      )
    ).rows[0];

  async function seedUser(): Promise<{ phone: Phone; userId: string }> {
    const phone = randomPhone();
    app.track(phone.normalized);
    const userId = randomUUID();
    await app.pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, now(), 'PHONE_VERIFIED', 'ACTIVE', 1, now(), now())`,
      [userId, phone.normalized, await hasher.hash(PASSWORD)],
    );
    await grantRole(app.pool, userId, 'CUSTOMER');
    return { phone, userId };
  }

  async function wipeQueue(pool = app.pool): Promise<void> {
    await pool.query('DELETE FROM app.sms_jobs');
  }

  beforeAll(async () => {
    app = await startAdminApp({ smsGateway: OPEN, configOverride: CLIENT_AUTH_ON });
    closed = await startAdminApp({ configOverride: CLIENT_AUTH_ON });
    await wipeQueue();
    await app.pool.query('DELETE FROM app.sms_gateway_devices');
    device = await pair();
    expect((await ctl('enable')).code).toBe(0);
    expect((await heartbeat()).status).toBe(200);
  });

  afterAll(async () => {
    try {
      await wipeQueue();
      await app.pool.query('DELETE FROM app.sms_gateway_devices');
      await app.pool.query('DELETE FROM app.sms_gateway_control');
    } finally {
      await closed.close();
      await app.close();
    }
  });

  describe('pairing and device credential', () => {
    it('stores only the digest of the 256-bit credential and refuses every other credential with the same 401', async () => {
      expect(device.token).toHaveLength(43);
      const row = await app.pool.query<{ credential_digest: string }>('SELECT credential_digest FROM app.sms_gateway_devices WHERE device_id = $1::uuid', [device.deviceId]);
      expect(row.rows[0]?.credential_digest).toMatch(/^[0-9a-f]{64}$/);
      expect(row.rows[0]?.credential_digest).not.toContain(device.token);

      for (const bearer of ['A'.repeat(43), 'short', device.token.slice(0, 42), `${device.token}x`]) {
        const response = await gw(bearer, '/heartbeat');
        expect([response.status, errorCode(response)]).toEqual([401, 'GATEWAY_UNAUTHORIZED']);
      }
      const none = await api(app.running.baseUrl, 'POST', '/sms-gateway/heartbeat', { body: {} });
      expect([none.status, errorCode(none)]).toEqual([401, 'GATEWAY_UNAUTHORIZED']);
      expect((await heartbeat()).status).toBe(200);
    });

    it('does not accept a user session, and has no route that creates a job or takes a recipient or a text', async () => {
      const user = await seedUser();
      const login = await api(app.running.baseUrl, 'POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: PASSWORD, device: { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' } },
      });
      const sessionToken = String(login.body.data?.access_token ?? 'x'.repeat(43));
      expect((await gw(sessionToken, '/heartbeat')).status).toBe(401);
      for (const path of ['/jobs', '/jobs/send', '/send', '/sms']) {
        expect([404, 401]).toContain((await gw(device.token, path, { to: '+84900000000', text: 'hi' })).status);
      }
      const forged = await gw(device.token, '/jobs/claim', { to: '+84900000000', text: 'hi' });
      expect(forged.status).toBe(400);
    });

    it('a revoked credential stops working at once; pairing again gives a different credential', async () => {
      const other = await pair('Spare');
      expect((await heartbeat(other.token)).status).toBe(200);
      expect((await ctl('revoke', '--device-id', other.deviceId)).code).toBe(0);
      const refused = await heartbeat(other.token);
      expect([refused.status, errorCode(refused)]).toEqual([401, 'GATEWAY_UNAUTHORIZED']);
      expect((await ctl('revoke', '--device-id', other.deviceId)).code).toBe(1);
      expect((await heartbeat()).status).toBe(200);
      const listed = await ctl('list');
      expect(listed.out.join('\n')).not.toContain(device.token);
      expect(listed.out.join('\n')).toContain('sending ENABLED');
    });
  });

  describe('REGISTER through the queue', () => {
    it('queues first, cannot be verified until the phone reports SENT, and never keeps or logs the OTP in clear', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const requested = await requestRegisterOtp(phone);
      expect(requested.status).toBe(201);
      const data = dataOf(requested);
      expect(data.delivery_status).toBe('PENDING_DELIVERY');
      const id = String(data.verification_id);
      expect((await challenge(id))?.status).toBe('PENDING_DELIVERY');
      expect(await deliveryOf(id)).toBe('PENDING_DELIVERY');
      const queued = await jobOf(id);
      expect([queued?.status, queued?.has_payload, queued?.purpose]).toEqual(['QUEUED', true, 'REGISTER']);

      const job = await claim();
      expect(job).not.toBeNull();
      const message = job as NonNullable<typeof job>;
      expect(message.to).toBe(phone.normalized);
      expect(message.text).toMatch(/^11Food&Ship: Ma OTP cua ban la [0-9]{6}\. Hieu luc 5 phut\. Khong chia se ma nay\.$/);
      const otp = otpOf(message.text);

      const early = await verifyRegister(id, otp);
      expect([early.status, errorCode(early)]).toEqual([400, 'OTP_INVALID']);
      expect((await challenge(id))?.attempt_count).toBe(0);

      const sent = await ack(message, 'SENT');
      expect([sent.status, dataOf(sent).status]).toEqual([200, 'SENT']);
      expect((await challenge(id))?.status).toBe('PENDING');
      expect(await deliveryOf(id)).toBe('SENT');
      const done = await jobOf(id);
      expect([done?.status, done?.has_payload]).toEqual(['SENT', false]);

      const wrong = await verifyRegister(id, otp === '000000' ? '111111' : '000000');
      expect([wrong.status, errorCode(wrong)]).toEqual([400, 'OTP_INVALID']);
      const verified = await verifyRegister(id, otp);
      expect(verified.status).toBe(200);
      expect(dataOf(verified).purpose).toBe('REGISTER');
      const again = await verifyRegister(id, otp);
      expect([again.status, errorCode(again)]).toEqual([409, 'OTP_ALREADY_USED']);

      for (const table of ['sms_jobs', 'audit_logs', 'outbox_events'] as const) {
        expect([table, await tableContainsClearOtp(app.pool, table, otp)]).toEqual([table, false]);
      }
      expect(logContainsClearOtp(app.running.logs, otp)).toBe(false);
      expect(app.running.logs.join('\n')).not.toContain(phone.normalized);
    });

    it('seals the message at rest while it is waiting (no OTP, no number in the stored bytes)', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const raw = await app.pool.query<{ payload_ciphertext: Buffer; payload_iv: Buffer; payload_tag: Buffer; crypto_key_id: string }>(
        'SELECT payload_ciphertext, payload_iv, payload_tag, crypto_key_id FROM app.sms_jobs WHERE verification_id = $1::uuid',
        [id],
      );
      const row = raw.rows[0];
      expect(row?.payload_iv).toHaveLength(12);
      expect(row?.payload_tag).toHaveLength(16);
      expect(row?.payload_ciphertext.toString('latin1')).not.toContain(phone.normalized);
      expect(row?.payload_ciphertext.toString('latin1')).not.toContain('11Ship');
      expect(row?.crypto_key_id).toBe('k1');
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'FAILED');
    });

    it('hands a job out at most once, even to concurrent claims, and an acknowledgement is idempotent', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const results = await Promise.all([claim(), claim(), claim(), claim()]);
      const got = results.filter((job) => job !== null) as Array<NonNullable<(typeof results)[number]>>;
      expect(got).toHaveLength(1);
      const job = got[0] as (typeof got)[number];
      expect(await claim()).toBeNull();

      expect((await ack(job, 'SENT')).status).toBe(200);
      const repeat = await ack(job, 'SENT');
      expect([repeat.status, dataOf(repeat).status]).toEqual([200, 'SENT']);
      const contradict = await ack(job, 'FAILED');
      expect([contradict.status, errorCode(contradict)]).toEqual([409, 'GATEWAY_ACK_CONFLICT']);
      expect((await jobOf(id))?.status).toBe('SENT');
      expect((await challenge(id))?.status).toBe('PENDING');
      expect((await ack(job, 'DELIVERED')).status).toBe(200);
      expect(await count(app.pool, 'SELECT 1 FROM app.sms_jobs WHERE verification_id = $1::uuid AND delivered_at IS NOT NULL', [id])).toBe(1);
    });

    it('refuses an acknowledgement with another attempt, another job or another device (one uniform 404)', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await requestRegisterOtp(phone);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      const stranger = await pair('Stranger');
      expect((await heartbeat(stranger.token)).status).toBe(200);
      for (const response of [
        await ack(job, 'SENT', device.token, randomUUID()),
        await ack(job, 'SENT', stranger.token),
        await gw(device.token, `/jobs/${randomUUID()}/ack`, { attempt_id: job.attempt_id, result: 'SENT' }),
      ]) {
        expect([response.status, errorCode(response)]).toEqual([404, 'GATEWAY_JOB_NOT_FOUND']);
      }
      const malformed = await gw(device.token, `/jobs/${job.job_id}/ack`, { attempt_id: job.attempt_id, result: 'SENT', text: 'x' });
      expect(malformed.status).toBe(400);
      expect((await ack(job, 'FAILED')).status).toBe(200);
      await ctl('revoke', '--device-id', stranger.deviceId);
    });

    it('a lost acknowledgement becomes UNKNOWN: it is never resent, the code stays usable, and a late report refines it', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      const otp = otpOf(job.text);
      await app.pool.query(`UPDATE app.sms_jobs SET lease_expires_at = now() - interval '1 second' WHERE verification_id = $1::uuid`, [id]);

      expect(await claim()).toBeNull();
      const unknown = await jobOf(id);
      expect([unknown?.status, unknown?.has_payload, unknown?.result_code]).toEqual(['UNKNOWN', false, 'LEASE_EXPIRED']);
      expect(await claim()).toBeNull();
      expect(await deliveryOf(id)).toBe('UNCERTAIN');
      expect((await challenge(id))?.status).toBe('PENDING');

      expect((await ack(job, 'SENT')).status).toBe(200);
      expect((await jobOf(id))?.status).toBe('SENT');
      expect((await verifyRegister(id, otp)).status).toBe(200);
    });

    it('an UNKNOWN job later reported FAILED closes the challenge', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      expect((await ack(job, 'UNKNOWN')).status).toBe(200);
      expect((await challenge(id))?.status).toBe('PENDING');
      expect((await ack(job, 'FAILED')).status).toBe(200);
      expect((await challenge(id))?.status).toBe('DELIVERY_FAILED');
      expect(await deliveryOf(id)).toBe('FAILED');
    });

    it('FAILED closes the challenge so that the user can ask again at once; the new challenge supersedes nothing live', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const first = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      expect((await ack(job, 'FAILED')).status).toBe(200);
      expect((await challenge(first))?.status).toBe('DELIVERY_FAILED');
      const second = await requestRegisterOtp(phone);
      expect(second.status).toBe(201);
      const retry = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(retry, 'SENT');
      const tooSoon = await requestRegisterOtp(phone);
      expect([tooSoon.status, errorCode(tooSoon)]).toEqual([429, 'OTP_RATE_LIMITED']);
    });

    it('an expired OTP is never sent: the job expires, the ciphertext is erased and the challenge is closed', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      await app.pool.query(`UPDATE app.sms_jobs SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);
      await app.pool.query(`UPDATE app.phone_verifications SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);
      expect(await claim()).toBeNull();
      const expired = await jobOf(id);
      expect([expired?.status, expired?.has_payload, expired?.result_code]).toEqual(['EXPIRED', false, 'OTP_EXPIRED']);
      expect((await challenge(id))?.status).toBe('DELIVERY_FAILED');
      expect(await deliveryOf(id)).toBe('EXPIRED');
    });

    it('a wrong code three times locks the challenge, and a challenge verifies once', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      const otp = otpOf(job.text);
      const wrong = otp === '000000' ? '111111' : '000000';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(errorCode(await verifyRegister(id, wrong))).toBe('OTP_INVALID');
      }
      const locked = await verifyRegister(id, wrong);
      expect([locked.status, errorCode(locked)]).toEqual([429, 'OTP_LOCKED']);
      const stillLocked = await verifyRegister(id, otp);
      expect([stillLocked.status, errorCode(stillLocked)]).toEqual([429, 'OTP_LOCKED']);
    });

    it('creates no account without the proof, and the proof from the queue registers exactly once', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const noProof = await api(app.running.baseUrl, 'POST', '/client-auth/register', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: phone.local, password: PASSWORD, verification_token: 'A'.repeat(43), device: { device_id: 'dev-register-0001', platform: 'WEB', app: 'FOOD' }, full_name: 'Người dùng thử', consent: { ...CONSENT } },
      });
      expect(noProof.status).toBe(400);
      expect(await count(app.pool, 'SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(0);

      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      const token = String(dataOf(await verifyRegister(id, otpOf(job.text))).verification_token);
      const body = { phone: phone.local, password: PASSWORD, verification_token: token, device: { device_id: 'dev-register-0001', platform: 'WEB', app: 'FOOD' }, full_name: 'Người dùng thử', consent: { ...CONSENT } };
      expect((await api(app.running.baseUrl, 'POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body })).status).toBe(201);
      const reused = await api(app.running.baseUrl, 'POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body });
      expect(reused.status).toBeGreaterThanOrEqual(400);
      expect(await count(app.pool, 'SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(1);
    });
  });

  describe('the clear-OTP scan finds a code however it is written and leaves out only technical fields (support/otp-scan.ts)', () => {
    const OTP = '482913';
    const ID = randomUUID();
    const LOOKALIKE_ID = `${OTP}ab-1111-4111-8111-${OTP}${OTP}`;
    const rows = (over: { id?: string; at?: string; body?: string | null; actorId?: string; metadata?: unknown; cipherHex?: string } = {}): Promise<boolean> =>
      rowsContainClearOtp(
        app.pool,
        'SELECT $5::uuid AS id, $6::timestamptz AS created_at, $7::text AS body, $8::text AS actor_id, $9::jsonb AS metadata, decode($10::text, \'hex\') AS payload_ciphertext',
        [over.id ?? ID, over.at ?? '2026-10-24T02:03:04.123456Z', over.body ?? 'nothing here', over.actorId ?? ID, JSON.stringify(over.metadata ?? { note: 'nothing' }), over.cipherHex ?? '9fa0b1'],
        { columns: ['id', 'created_at', 'payload_ciphertext'], idColumns: ['actor_id'], jsonKeys: ['session_id', 'at_time'] },
        OTP,
      );

    it('finds the code stand-alone, glued to letters or signs, in a JSON field, in a message and next to a uuid', async () => {
      for (const body of [`plain ${OTP}`, `code${OTP}`, `${OTP}abc`, `otp-${OTP}`, `otp.${OTP}`, `${OTP}-x`, `x-${OTP}`, `Ma xac thuc la ${OTP}. Hieu luc 5 phut.`, `req ${ID} code ${OTP}`, `${ID}-${OTP}`]) {
        expect([body, await rows({ body })]).toEqual([body, true]);
      }
      for (const metadata of [{ otp: OTP }, { otp: Number(OTP) }, { nested: { list: [`code${OTP}`] } }, { id: ID, note: `otp ${OTP}` }, { id: ID, note: `${ID}-${OTP}` }]) {
        expect([JSON.stringify(metadata), await rows({ metadata })]).toEqual([JSON.stringify(metadata), true]);
      }
    });

    it('leaves out only declared technical fields: a uuid column, a timestamp column, sealed bytes, a declared id column or id key that holds a whole uuid', async () => {
      expect(await rows({ id: LOOKALIKE_ID })).toBe(false);
      expect(await rows({ at: `2026-10-24T02:03:04.${OTP}Z` })).toBe(false);
      expect(await rows({ cipherHex: `9f${Buffer.from(OTP).toString('hex')}a0` })).toBe(false);
      expect(await rows({ cipherHex: `9f${OTP}a0` })).toBe(false);
      expect(await rows({ actorId: LOOKALIKE_ID })).toBe(false);
      expect(await rows({ metadata: { session_id: LOOKALIKE_ID, at_time: `2026-10-24T02:03:04.${OTP}Z` } })).toBe(false);
    });

    it('never excuses a value because it LOOKS like a uuid or a timestamp: only the declared column / top-level key does', async () => {
      expect(await rows({ body: LOOKALIKE_ID })).toBe(true);
      expect(await rows({ body: `2026-10-24T02:03:04.${OTP}Z` })).toBe(true);
      expect(await rows({ metadata: { id: LOOKALIKE_ID } })).toBe(true);
      expect(await rows({ metadata: { note: LOOKALIKE_ID } })).toBe(true);
      expect(await rows({ metadata: { at: `2026-10-24T02:03:04.${OTP}Z` } })).toBe(true);
      expect(await rows({ metadata: { ids: [LOOKALIKE_ID] } })).toBe(true);
      expect(await rows({ metadata: { detail: { session_id: LOOKALIKE_ID } } })).toBe(true);
      expect(await rows({ metadata: { list: [{ session_id: LOOKALIKE_ID }] } })).toBe(true);
      expect(await rows({ metadata: { session_id: `${LOOKALIKE_ID} ` } })).toBe(true);
      expect(await rows({ metadata: { session_id: `code${OTP}` } })).toBe(true);
      expect(await rows({ metadata: { session_id: ID, note: `${LOOKALIKE_ID}` } })).toBe(true);
      expect(await rows({ actorId: `${LOOKALIKE_ID} ` })).toBe(true);
      expect(await rows({ actorId: `code${OTP}` })).toBe(true);
      expect(await rows({ body: `${LOOKALIKE_ID} ` })).toBe(true);
      expect(await rows({ metadata: { id: `${LOOKALIKE_ID} ` } })).toBe(true);
      expect(await rows({ metadata: { note: `${LOOKALIKE_ID} ${OTP}` } })).toBe(true);
      expect(await rows({ metadata: { ids: [LOOKALIKE_ID, `otp-${OTP}`] } })).toBe(true);
      expect(await rows({ metadata: { [`otp${OTP}`]: true } })).toBe(true);
      const declared = (metadata: unknown): Promise<boolean> =>
        rowsContainClearOtp(app.pool, 'SELECT $5::jsonb AS metadata', [JSON.stringify(metadata)], { columns: [], jsonKeys: TECHNICAL_JSON_KEYS }, OTP);
      expect(await declared({ session_id: LOOKALIKE_ID, user_id: LOOKALIKE_ID })).toBe(false);
      expect(await declared({ session: LOOKALIKE_ID })).toBe(true);
      expect(await declared({ nested: { user_id: LOOKALIKE_ID } })).toBe(true);
    });

    it('reads a log line by its fields: time, request_id and numeric technical fields are skipped, a message is searched in full, an unparsable line is searched as it is', () => {
      const line = (over: Record<string, unknown>): string => JSON.stringify({ time: '2026-10-24T02:03:04.123Z', level: 'info', event: 'request_done', request_id: ID, status: 200, duration_ms: 12, ...over });
      expect(logContainsClearOtp([line({})], OTP)).toBe(false);
      expect(logContainsClearOtp([line({ time: `2026-10-24T02:03:04.${OTP}Z`, request_id: LOOKALIKE_ID, duration_ms: Number(OTP), status: Number(OTP), port: Number(OTP) })], OTP)).toBe(false);
      for (const over of [{ event: `sent code${OTP}` }, { event: `otp-${OTP}` }, { event: `otp.${OTP}` }, { event: `${OTP}abc` }, { event: `retry ${LOOKALIKE_ID} otp ${OTP}` }, { route: `/x/${OTP}` }, { code: `x-${OTP}` }, { request_id: `req-${OTP}` }, { time: `soon ${OTP}` }, { extra_field: OTP }]) {
        expect([JSON.stringify(over), logContainsClearOtp([line(over)], OTP)]).toEqual([JSON.stringify(over), true]);
      }
      for (const raw of [`plain text ${OTP}`, `{"event":"cut off code${OTP}`, `[${OTP}]`, JSON.stringify([OTP]), JSON.stringify(OTP)]) {
        expect([raw, logContainsClearOtp([raw], OTP)]).toEqual([raw, true]);
      }
      for (const over of [{ ctx: { request_id: LOOKALIKE_ID } }, { ctx: { time: `2026-10-24T02:03:04.${OTP}Z` } }, { detail: [{ request_id: LOOKALIKE_ID }] }, { message: LOOKALIKE_ID }, { path: `2026-10-24T02:03:04.${OTP}Z` }, { request_id: `${LOOKALIKE_ID}x` }, { time: `${LOOKALIKE_ID}` }]) {
        expect([JSON.stringify(over), logContainsClearOtp([line(over)], OTP)]).toEqual([JSON.stringify(over), true]);
      }
      expect(logContainsClearOtp(['{"event":"other"}', 'plain'], OTP)).toBe(false);
    });

    it('the technical columns are real columns of the tables (a renamed column must not silently widen or narrow the scan)', async () => {
      for (const table of Object.keys(TECHNICAL_COLUMNS) as (keyof typeof TECHNICAL_COLUMNS)[]) {
        const found = await app.pool.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = $1`, [table]);
        const names = new Set(found.rows.map((row) => row.column_name));
        expect([table, [...TECHNICAL_COLUMNS[table], ...TECHNICAL_ID_COLUMNS[table]].filter((column) => !names.has(column))]).toEqual([table, []]);
      }
    });
  });

  describe('cleanup without any gateway polling (review finding B2)', () => {
    const sealedOf = async (verificationId: string) =>
      (await app.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM app.sms_jobs WHERE verification_id = $1::uuid AND payload_ciphertext IS NOT NULL', [verificationId])).rows[0]?.n;

    it('a QUEUED job whose OTP expired is closed by the sweep alone: ciphertext erased, challenge closed, nothing handed out later', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      await app.pool.query(`UPDATE app.sms_jobs SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);
      await app.pool.query(`UPDATE app.phone_verifications SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);
      expect(await sealedOf(id)).toBe('1');

      const result = await app.running.app.get(SmsQueueService).sweep();
      expect(result.closed).toBeGreaterThanOrEqual(1);
      const job = await jobOf(id);
      expect([job?.status, job?.has_payload, job?.result_code]).toEqual(['EXPIRED', false, 'OTP_EXPIRED']);
      expect(await sealedOf(id)).toBe('0');
      expect((await challenge(id))?.status).toBe('DELIVERY_FAILED');
      expect(await deliveryOf(id)).toBe('EXPIRED');
      expect((await app.running.app.get(SmsQueueService).sweep()).closed).toBe(0);
      expect(await claim()).toBeNull();
    });

    it('a CLAIMED job whose phone vanished becomes UNKNOWN by the sweep: ciphertext erased, never requeued, the code stays usable', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      const otp = otpOf(job.text);
      await app.pool.query(`UPDATE app.sms_jobs SET lease_expires_at = now() - interval '1 second' WHERE verification_id = $1::uuid`, [id]);

      await app.running.app.get(SmsQueueService).sweep();
      const closed = await jobOf(id);
      expect([closed?.status, closed?.has_payload, closed?.result_code]).toEqual(['UNKNOWN', false, 'LEASE_EXPIRED']);
      expect(await sealedOf(id)).toBe('0');
      expect(await claim()).toBeNull();
      expect((await challenge(id))?.status).toBe('PENDING');
      expect(await deliveryOf(id)).toBe('UNCERTAIN');
      expect((await ack(job, 'SENT')).status).toBe(200);
      expect((await verifyRegister(id, otp)).status).toBe(200);
    });

    it('does not touch live work: a fresh QUEUED job and a CLAIMED job inside its lease survive the sweep', async () => {
      const phoneA = randomPhone();
      const phoneB = randomPhone();
      app.track(phoneA.normalized);
      app.track(phoneB.normalized);
      const queued = String(dataOf(await requestRegisterOtp(phoneA)).verification_id);
      const claimedId = String(dataOf(await requestRegisterOtp(phoneB)).verification_id);
      const first = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await app.running.app.get(SmsQueueService).sweep();
      for (const id of [queued, claimedId]) {
        expect(await sealedOf(id)).toBe('1');
      }
      expect(['QUEUED', 'CLAIMED']).toContain((await jobOf(queued))?.status);
      expect((await ack(first, 'FAILED')).status).toBe(200);
      const second = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      expect((await ack(second, 'FAILED')).status).toBe(200);
    });

    it('runs by itself: the module timer closes expired work with no request at all, and stops cleanly', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      await app.pool.query(`UPDATE app.sms_jobs SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);
      await app.pool.query(`UPDATE app.phone_verifications SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [id]);

      const sweeper = app.running.app.get(SmsQueueSweeper);
      sweeper.start(50);
      try {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && (await jobOf(id))?.status !== 'EXPIRED') {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      } finally {
        sweeper.stop();
      }
      expect((await jobOf(id))?.status).toBe('EXPIRED');
      expect(await sealedOf(id)).toBe('0');
      sweeper.start(30_000);
    });

    it('a flag-off application has no queue, no sweeper and therefore no timer', () => {
      expect(() => closed.running.app.get(SmsQueueSweeper)).toThrow();
    });
  });

  describe('fail-closed gates: kill switch, offline gateway, caps and recipient policy', () => {
    it('answers 503 and writes NO challenge when the kill switch is off, the gateway is stale, paused or without permission', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const noChallenge = (): Promise<number> => count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [phone.normalized]);

      expect((await ctl('disable')).code).toBe(0);
      const killed = await requestRegisterOtp(phone);
      expect(killed.status).toBe(503);
      expect(await noChallenge()).toBe(0);
      expect(dataOf(await heartbeat()).sending_enabled).toBe(false);
      expect(dataOf(await gw(device.token, '/jobs/claim', { sms_permission: true, paused: false })).job).toBeNull();
      expect((await ctl('enable')).code).toBe(0);

      await app.pool.query(`UPDATE app.sms_gateway_devices SET last_seen_at = now() - interval '1 hour' WHERE device_id = $1::uuid`, [device.deviceId]);
      expect((await requestRegisterOtp(phone)).status).toBe(503);
      await heartbeat(device.token, { sms_permission: true, paused: true });
      expect((await requestRegisterOtp(phone)).status).toBe(503);
      await heartbeat(device.token, { sms_permission: false, paused: false });
      expect((await requestRegisterOtp(phone)).status).toBe(503);
      expect(await noChallenge()).toBe(0);
      await heartbeat(device.token, { sms_permission: true, paused: false });
      const back = await requestRegisterOtp(phone);
      expect(back.status).toBe(201);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'FAILED');
    });

    it('a paused or permission-less phone is handed no job even if a queued one exists', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);
      expect(dataOf(await gw(device.token, '/jobs/claim', { sms_permission: true, paused: true })).job).toBeNull();
      expect(dataOf(await gw(device.token, '/jobs/claim', { sms_permission: false, paused: false })).job).toBeNull();
      expect((await jobOf(id))?.status).toBe('QUEUED');
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'FAILED');
    });

    it('caps the challenges per phone per hour (429) with the limit SYSTEM configured, which applies at once', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await setOtpPolicy(loadIntegrationConfig().database.url, { phone_per_hour: 3 });
      try {
        for (let i = 0; i < 3; i += 1) {
          expect((await requestRegisterOtp(phone)).status).toBe(201);
          const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
          await ack(job, 'FAILED');
        }
        const capped = await requestRegisterOtp(phone);
        expect([capped.status, errorCode(capped)]).toEqual([429, 'OTP_RATE_LIMITED']);
        expect(capped.body.error?.details).toMatchObject({ reason: 'PHONE_HOUR' });
        expect(Number((capped.body.error?.details as { retry_after_seconds: number }).retry_after_seconds)).toBeGreaterThan(0);
        expect(capped.headers.get('retry-after')).not.toBeNull();
        await setOtpPolicy(loadIntegrationConfig().database.url, { phone_per_hour: 4 });
        expect((await requestRegisterOtp(phone)).status).toBe(201);
        const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
        await ack(job, 'FAILED');
      } finally {
        await setOtpPolicy(loadIntegrationConfig().database.url);
      }
    });

    it('caps the whole gateway per day and refuses outside the allowlist, with the default ALLOWLIST mode', async () => {
      const allowed = randomPhone();
      const blocked = randomPhone();
      for (const phone of [allowed, blocked]) {
        app.track(phone.normalized);
      }
      const strict = await startAdminApp({
        smsGateway: { ...OPEN, recipientMode: 'ALLOWLIST', allowlist: new Set([allowed.normalized]), limitGlobalPerDay: 2 },
        configOverride: CLIENT_AUTH_ON,
      });
      try {
        await wipeQueue(strict.pool);
        await setOtpPolicy(loadIntegrationConfig().database.url, { global_per_day: 2 });
        const outside = await requestRegisterOtp(blocked, strict);
        expect([outside.status]).toEqual([503]);
        expect(await count(strict.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [blocked.normalized])).toBe(0);
        for (let i = 0; i < 2; i += 1) {
          const response = await requestRegisterOtp(allowed, strict);
          expect(response.status).toBe(201);
          const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
          await ack(job, 'FAILED');
        }
        const globalCap = await requestRegisterOtp(allowed, strict);
        expect([globalCap.status, errorCode(globalCap)]).toEqual([429, 'OTP_RATE_LIMITED']);
      } finally {
        await setOtpPolicy(loadIntegrationConfig().database.url);
        await wipeQueue(strict.pool);
        await strict.close();
      }
    });

    it('a REGISTER flood that spends global_per_day never spends the account quota: reset and bank codes still go out, each lane has its own cap', async () => {
      const url = loadIntegrationConfig().database.url;
      await wipeQueue();
      try {
        await setOtpPolicy(url, { global_per_day: 2, account_per_day: 2 });
        for (let i = 0; i < 2; i += 1) {
          const phone = randomPhone();
          app.track(phone.normalized);
          expect((await requestRegisterOtp(phone)).status).toBe(201);
          await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
        }
        expect(app.running.logs.some((line) => line.includes('sms_register_quota_high') && line.includes('2/2'))).toBe(true);
        const flood = randomPhone();
        app.track(flood.normalized);
        const capped = await requestRegisterOtp(flood);
        expect([capped.status, errorCode(capped)]).toEqual([429, 'OTP_RATE_LIMITED']);
        expect(capped.body.error?.details).toMatchObject({ reason: 'GLOBAL_DAY' });

        const user = await seedUser();
        expect((await requestResetOtp(user.phone.local)).status).toBe(200);
        const resetJob = await claim();
        expect(resetJob?.to).toBe(user.phone.normalized);
        await ack(resetJob as NonNullable<typeof resetJob>, 'FAILED');

        const banker = randomPhone();
        app.track(banker.normalized);
        const verification = app.running.app.get(VerificationService);
        const bank = await verification.requestBankOtp(banker.normalized, '198.51.100.9', verification.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A'), 'DRIVER');
        expect(bank.delivery_status).toBe('PENDING_DELIVERY');
        const bankJob = await claim();
        expect(bankJob?.to).toBe(banker.normalized);
        await ack(bankJob as NonNullable<typeof bankJob>, 'FAILED');

        const other = await seedUser();
        const accountCapped = await requestResetOtp(other.phone.local);
        expect([accountCapped.status, errorCode(accountCapped)]).toEqual([429, 'OTP_RATE_LIMITED']);
        expect(await claim()).toBeNull();
        await setOtpPolicy(url, { global_per_day: 3, account_per_day: 2 });
        const next = randomPhone();
        app.track(next.normalized);
        expect((await requestRegisterOtp(next)).status).toBe(201);
        await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
      } finally {
        await setOtpPolicy(url);
        await wipeQueue();
      }
    });

    it('counts every address of one /24 together for REGISTER and keeps another /24 apart (forwarded by a trusted proxy)', async () => {
      const url = loadIntegrationConfig().database.url;
      const proxied = await startAdminApp({ smsGateway: OPEN, configOverride: CLIENT_AUTH_ON, trustedProxyIps: ['127.0.0.1'] });
      await wipeQueue();
      const from = (address: string) => {
        const phone = randomPhone();
        app.track(phone.normalized);
        return api(proxied.running.baseUrl, 'POST', '/auth/phone-verifications', {
          body: { phone: phone.local, purpose: 'REGISTER' },
          headers: { 'x-forwarded-for': address },
        });
      };
      try {
        await setOtpPolicy(url, { register_subnet_per_hour: 2 });
        for (const address of ['10.20.30.1', '10.20.30.2']) {
          expect((await from(address)).status).toBe(201);
          await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
        }
        const capped = await from('10.20.30.3');
        expect([capped.status, errorCode(capped)]).toEqual([429, 'OTP_RATE_LIMITED']);
        expect(capped.body.error?.details).toMatchObject({ reason: 'IP_HOUR' });
        expect((await from('10.20.31.1')).status).toBe(201);
        await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
      } finally {
        await setOtpPolicy(url);
        await wipeQueue();
        await proxied.close();
      }
    });

    it('caps REGISTER per /24 address range from the policy, apart from the per-address limit', async () => {
      const url = loadIntegrationConfig().database.url;
      await wipeQueue();
      try {
        await setOtpPolicy(url, { register_subnet_per_hour: 2 });
        for (let i = 0; i < 2; i += 1) {
          const phone = randomPhone();
          app.track(phone.normalized);
          expect((await requestRegisterOtp(phone)).status).toBe(201);
          await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
        }
        const third = randomPhone();
        app.track(third.normalized);
        const capped = await requestRegisterOtp(third);
        expect([capped.status, errorCode(capped)]).toEqual([429, 'OTP_RATE_LIMITED']);
        expect(capped.body.error?.details).toMatchObject({ reason: 'IP_HOUR' });
        expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [third.normalized])).toBe(0);
        const user = await seedUser();
        expect((await requestResetOtp(user.phone.local)).status).toBe(200);
        await ack((await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>, 'FAILED');
      } finally {
        await setOtpPolicy(url);
        await wipeQueue();
      }
    });

    it('a default application (flag off) has no gateway routes and no SMS_OTP recovery; DISABLED_TEST stays closed here', async () => {
      const off = await api(closed.running.baseUrl, 'POST', '/sms-gateway/heartbeat', { bearer: device.token, body: {} });
      expect(off.status).toBe(404);
      const user = await seedUser();
      const closedOtp = await requestResetOtp(user.phone.local, closed);
      expect(closedOtp.status).toBe(503);
      const config = await api(closed.running.baseUrl, 'GET', '/account-recovery/config');
      expect(config.body).toEqual({ data: { mode: 'UNAVAILABLE' } });

      const on = await api(app.running.baseUrl, 'GET', '/account-recovery/config');
      expect(on.body).toEqual({ data: { mode: 'SMS_OTP' } });
      const bypass = await api(app.running.baseUrl, 'POST', '/account-recovery/reset-test', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: NEW_PASSWORD },
      });
      expect(bypass.status).toBe(503);
      const row = await app.pool.query<{ password_hash: string }>('SELECT password_hash FROM app.users WHERE user_id = $1::uuid', [user.userId]);
      expect(await hasher.verify(row.rows[0]?.password_hash as string, PASSWORD)).toBe(true);
    });
  });

  async function challengeKey(id: string) {
    return (await app.pool.query<{ phone_normalized: string; purpose: string; otp_digest: string }>(
      'SELECT phone_normalized, purpose, otp_digest FROM app.phone_verifications WHERE verification_id = $1::uuid',
      [id],
    )).rows[0] as { phone_normalized: string; purpose: string; otp_digest: string };
  }

  const digestFor = (id: string, row: { phone_normalized: string; purpose: string }, otp: string): string =>
    computeOtpDigest(app.config.auth!.otpHmacKey, id, row.phone_normalized, row.purpose, otp);

  async function wrongCode(id: string): Promise<string> {
    const row = await challengeKey(id);
    const candidate = ['000000', '111111'].find((code) => digestFor(id, row, code) !== row.otp_digest);
    return candidate as string;
  }

  async function knownCode(id: string, otp = '424242'): Promise<string> {
    const row = await challengeKey(id);
    await app.pool.query('UPDATE app.phone_verifications SET otp_digest = $2 WHERE verification_id = $1::uuid', [id, digestFor(id, row, otp)]);
    return otp;
  }

  async function wrongRun(id: string): Promise<Array<[number, string | undefined, unknown]>> {
    const code = await wrongCode(id);
    const seen: Array<[number, string | undefined, unknown]> = [];
    for (let i = 0; i < 4; i += 1) {
      const guess = await verifyReset(id, code);
      seen.push([guess.status, errorCode(guess), (guess.body.error?.details as { attempts_remaining?: number } | undefined)?.attempts_remaining]);
    }
    return seen;
  }

  describe('RESET_PASSWORD through the queue', () => {
    async function deliverReset(phoneLocal: string, prefix = '/account-recovery'): Promise<{ id: string; otp: string; text: string }> {
      const requested = await requestResetOtp(phoneLocal, app, prefix);
      expect(requested.status).toBe(200);
      const id = String(dataOf(requested).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      expect(job).not.toBeNull();
      expect((await ack(job, 'SENT')).status).toBe(200);
      return { id, otp: otpOf(job.text), text: job.text };
    }

    it('resets a USER: OTP -> one-use proof -> new password; sessions die; no auto login; roles stay', async () => {
      const user = await seedUser();
      const loginWith = (password: string) =>
        api(app.running.baseUrl, 'POST', '/client-auth/login', {
          headers: { 'idempotency-key': randomUUID() },
          body: { phone: user.phone.local, password, device: { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' } },
        });
      const before = await loginWith(PASSWORD);
      expect(before.status).toBe(200);
      const oldToken = String(dataOf(before).access_token);

      const { id, otp, text } = await deliverReset(user.phone.local);
      expect(text).toMatch(/^11Food&Ship: Ma OTP cua ban la [0-9]{6}\. Hieu luc 5 phut\. Khong chia se ma nay\.$/);
      expect((await jobOf(id))?.purpose).toBe('RESET_PASSWORD');

      expect(errorCode(await verifyRegister(id, otp))).toBe('OTP_INVALID');
      expect((await challenge(id))?.attempt_count).toBe(0);
      const verified = await verifyReset(id, otp);
      expect(verified.status).toBe(200);
      expect(dataOf(verified).purpose).toBe('RESET_PASSWORD');
      const proof = String(dataOf(verified).verification_token);

      const asRegister = await api(app.running.baseUrl, 'POST', '/client-auth/register', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: NEW_PASSWORD, verification_token: proof, device: { device_id: 'dev-register-0002', platform: 'WEB', app: 'FOOD' }, full_name: 'Người dùng thử', consent: { ...CONSENT } },
      });
      expect(asRegister.status).toBeGreaterThanOrEqual(400);

      for (const outOfRange of ['1234567', 'x'.repeat(129)]) {
        const refused = await resetPassword(proof, outOfRange);
        expect([refused.status, errorCode(refused)]).toEqual([400, 'BAD_REQUEST']);
      }
      expect(await count(app.pool, 'SELECT 1 FROM app.verification_proofs WHERE token_digest = $1 AND consumed_at IS NULL', [digestToken(proof)])).toBe(1);
      expect((await loginWith(PASSWORD)).status).toBe(200);

      const key = randomUUID();
      const done = await resetPassword(proof, NEW_PASSWORD, key);
      expect([done.status, done.body]).toEqual([200, { data: { next: 'LOGIN' } }]);
      expect(done.text).not.toContain(NEW_PASSWORD);
      expect(done.body.data).not.toHaveProperty('access_token');

      const me = await api(app.running.baseUrl, 'GET', '/client-auth/me', { bearer: oldToken });
      expect(me.status).toBe(401);
      expect((await loginWith(PASSWORD)).status).toBe(401);
      expect((await loginWith(NEW_PASSWORD)).status).toBe(200);
      expect(await count(app.pool, `SELECT 1 FROM app.user_roles WHERE user_id = $1::uuid AND role = 'CUSTOMER'`, [user.userId])).toBe(1);

      const replay = await resetPassword(proof, NEW_PASSWORD, key);
      expect([replay.status, replay.body]).toEqual([200, { data: { next: 'LOGIN' } }]);
      const second = await resetPassword(proof, 'Another-Passw0rd-Entirely');
      expect([second.status, errorCode(second)]).toEqual([409, 'VERIFICATION_PROOF_USED']);
      expect(errorCode(await verifyReset(id, otp))).toBe('OTP_ALREADY_USED');
      expect((await loginWith('Another-Passw0rd-Entirely')).status).toBe(401);

      const audit = await app.pool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM app.audit_logs WHERE action = 'account.password.reset_otp.v1' AND resource_id = $1`,
        [user.userId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]?.metadata).toMatchObject({ target_kind: 'USER', verification: 'SMS_OTP' });
      const logged = JSON.stringify(audit.rows[0]) + app.running.logs.join('\n');
      for (const secret of [otp, proof, NEW_PASSWORD, user.phone.normalized, user.phone.local]) {
        expect(logged).not.toContain(secret);
      }
    });

    it.each(['common', 'phone-derived'])('resets to a %s password', async (kind) => {
      const user = await seedUser();
      const next = kind === 'common' ? '12345678' : `${user.phone.local.slice(-8)}xyz`;
      const { id, otp } = await deliverReset(user.phone.local);
      const proof = String(dataOf(await verifyReset(id, otp)).verification_token);
      expect((await resetPassword(proof, next)).status).toBe(200);
      const login = await api(app.running.baseUrl, 'POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: next, device: { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' } },
      });
      expect(login.status).toBe(200);
    });

    it('answers the same for a registered number, an unknown number and SYSTEM, queues nothing for the last two and keeps one cooldown', async () => {
      const known = await seedUser();
      const unknown = randomPhone();
      app.track(unknown.normalized);
      const system = await createSystem(app);

      const answers: ApiResponse[] = [];
      for (const phone of [known.phone.local, unknown.local, system.phone.local]) {
        answers.push(await requestResetOtp(phone));
      }
      const shapes = answers.map((response) => [response.status, Object.keys(dataOf(response)).sort(), dataOf(response).expires_in_seconds, dataOf(response).resend_after_seconds, dataOf(response).delivery_status]);
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
      expect(await count(app.pool, 'SELECT 1 FROM app.sms_jobs WHERE phone_normalized = $1', [known.phone.normalized])).toBe(1);
      expect(await count(app.pool, 'SELECT 1 FROM app.sms_jobs WHERE phone_normalized = ANY($1::text[])', [[unknown.normalized, system.phone.normalized]])).toBe(0);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      expect(job.to).toBe(known.phone.normalized);
      await ack(job, 'SENT');

      for (const phone of [known.phone.local, unknown.local, system.phone.local]) {
        const again = await requestResetOtp(phone);
        expect([again.status, errorCode(again)]).toEqual([429, 'OTP_RATE_LIMITED']);
      }
      const knownChallenge = String(dataOf(answers[0] as ApiResponse).verification_id);
      const unknownChallenge = String(dataOf(answers[1] as ApiResponse).verification_id);
      expect(await wrongRun(unknownChallenge)).toEqual(await wrongRun(knownChallenge));
      expect((await challenge(unknownChallenge))?.status).toBe('LOCKED');
      expect((await challenge(unknownChallenge))?.attempt_count).toBe((await challenge(knownChallenge))?.attempt_count);
    });

    it('a registered number and an unknown number get the same verify answers, attempts_remaining and lock, before and after the SMS is sent', async () => {
      const pair = async () => {
        const known = await seedUser();
        const unknown = randomPhone();
        app.track(unknown.normalized);
        const knownId = String(dataOf(await requestResetOtp(known.phone.local)).verification_id);
        const unknownId = String(dataOf(await requestResetOtp(unknown.local)).verification_id);
        return { knownId, unknownId };
      };

      const early = await pair();
      const earlyKnown = await wrongRun(early.knownId);
      const earlyUnknown = await wrongRun(early.unknownId);
      expect(earlyUnknown).toEqual(earlyKnown);
      expect(earlyKnown.map(([, code, remaining]) => [code, remaining])).toEqual([
        ['OTP_INVALID', 2],
        ['OTP_INVALID', 1],
        ['OTP_LOCKED', 0],
        ['OTP_LOCKED', 0],
      ]);
      expect((await challenge(early.knownId))?.status).toBe('LOCKED');
      expect((await challenge(early.unknownId))?.status).toBe('LOCKED');
      const drained = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(drained, 'SENT');

      const late = await pair();
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      expect(await wrongRun(late.unknownId)).toEqual(await wrongRun(late.knownId));
      expect((await challenge(late.knownId))?.status).toBe('LOCKED');
      expect((await challenge(late.unknownId))?.status).toBe('LOCKED');
    });

    it('a correct code on a challenge that never had an SMS sent is refused like a wrong one and issues no token; once the SMS is sent the same code verifies', async () => {
      const user = await seedUser();
      const unsentId = String(dataOf(await requestResetOtp(user.phone.local)).verification_id);
      const code = await knownCode(unsentId);
      const refused = await verifyReset(unsentId, code);
      expect([refused.status, errorCode(refused), (refused.body.error?.details as { attempts_remaining?: number }).attempts_remaining]).toEqual([400, 'OTP_INVALID', 2]);
      expect(refused.body.data).toBeUndefined();
      expect(await count(app.pool, 'SELECT 1 FROM app.verification_proofs WHERE verification_id = $1::uuid', [unsentId])).toBe(0);
      expect((await challenge(unsentId))?.attempt_count).toBe(1);

      const wrongOnUnsent = await verifyReset(unsentId, await wrongCode(unsentId));
      expect([wrongOnUnsent.status, errorCode(wrongOnUnsent), (wrongOnUnsent.body.error?.details as { attempts_remaining?: number }).attempts_remaining]).toEqual([400, 'OTP_INVALID', 1]);

      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      expect((await challenge(unsentId))?.status).toBe('PENDING');
      const accepted = await verifyReset(unsentId, code);
      expect(accepted.status).toBe(200);
      expect(String(dataOf(accepted).verification_token)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await count(app.pool, 'SELECT 1 FROM app.verification_proofs WHERE verification_id = $1::uuid', [unsentId])).toBe(1);
    });

    it('a number without an account never gets a token either, even for the stored code', async () => {
      const unknown = randomPhone();
      app.track(unknown.normalized);
      const id = String(dataOf(await requestResetOtp(unknown.local)).verification_id);
      const refused = await verifyReset(id, await knownCode(id));
      expect([refused.status, errorCode(refused)]).toEqual([400, 'OTP_INVALID']);
      expect(await count(app.pool, 'SELECT 1 FROM app.verification_proofs WHERE verification_id = $1::uuid', [id])).toBe(0);
    });

    it('a registered number and an unknown number are refused with the same status, code and reason by cooldown and by every quota window', async () => {
      const policyUrl = loadIntegrationConfig().database.url;
      const refusal = async (phoneLocal: string) => {
        const refused = await requestResetOtp(phoneLocal);
        const details = refused.body.error?.details as { reason?: string; retry_after_seconds?: number } | undefined;
        return [refused.status, errorCode(refused), details?.reason, Object.keys(details ?? {}).sort()];
      };
      const age = (normalized: string, seconds: number) =>
        app.pool.query(
          `UPDATE app.phone_verifications SET created_at = created_at - make_interval(secs => $2::double precision), expires_at = expires_at - make_interval(secs => $2::double precision), resend_not_before = resend_not_before - make_interval(secs => $2::double precision) WHERE phone_normalized = $1`,
          [normalized, seconds],
        );
      try {
        const known = await seedUser();
        const unknown = randomPhone();
        app.track(unknown.normalized);
        expect((await requestResetOtp(known.phone.local)).status).toBe(200);
        expect((await requestResetOtp(unknown.local)).status).toBe(200);
        const knownCooldown = await refusal(known.phone.local);
        expect(knownCooldown.slice(0, 3)).toEqual([429, 'OTP_RATE_LIMITED', 'COOLDOWN']);
        expect(await refusal(unknown.local)).toEqual(knownCooldown);

        await setOtpPolicy(policyUrl, { phone_per_hour: 1 });
        await age(known.phone.normalized, 300);
        await age(unknown.normalized, 300);
        const knownHour = await refusal(known.phone.local);
        expect(knownHour.slice(0, 3)).toEqual([429, 'OTP_RATE_LIMITED', 'PHONE_HOUR']);
        expect(await refusal(unknown.local)).toEqual(knownHour);

        await setOtpPolicy(policyUrl, { phone_per_hour: 1, phone_per_day: 1 });
        await age(known.phone.normalized, 7200);
        await age(unknown.normalized, 7200);
        const knownDay = await refusal(known.phone.local);
        const unknownDay = await refusal(unknown.local);
        expect(knownDay.slice(0, 3)).toEqual([429, 'OTP_RATE_LIMITED', 'PHONE_DAY']);
        expect(unknownDay).toEqual(knownDay);
        expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [known.phone.normalized])).toBe(
          await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [unknown.normalized]),
        );
      } finally {
        await setOtpPolicy(policyUrl);
        const job = await claim();
        if (job !== null) await ack(job, 'SENT');
      }
    });

    it('never resets SYSTEM, even with a perfectly valid RESET_PASSWORD proof for its number', async () => {
      const system = await createSystem(app);
      const before = await app.pool.query('SELECT password_hash, version FROM app.users WHERE user_id = $1::uuid', [system.userId]);
      const verificationId = randomUUID();
      const proofToken = 'S'.repeat(43);
      await app.pool.query(
        `INSERT INTO app.phone_verifications (verification_id, phone_normalized, purpose, otp_digest, status, attempt_count, expires_at, resend_not_before, verified_at, created_at)
         VALUES ($1::uuid, $2, 'RESET_PASSWORD', $3, 'VERIFIED', 0, now() + interval '5 minutes', now(), now(), now() - interval '1 second')`,
        [verificationId, system.phone.normalized, 'a'.repeat(64)],
      );
      await app.pool.query(
        `INSERT INTO app.verification_proofs (proof_id, verification_id, phone_normalized, purpose, token_digest, expires_at, created_at)
         VALUES ($1::uuid, $2::uuid, $3, 'RESET_PASSWORD', $4, now() + interval '5 minutes', now() - interval '1 second')`,
        [randomUUID(), verificationId, system.phone.normalized, digestToken(proofToken)],
      );
      const attempt = await resetPassword(proofToken);
      expect([attempt.status, errorCode(attempt)]).toEqual([400, 'VERIFICATION_PROOF_INVALID']);
      const after = await app.pool.query('SELECT password_hash, version FROM app.users WHERE user_id = $1::uuid', [system.userId]);
      expect(after.rows).toEqual(before.rows);
    });

    it('refuses a REGISTER proof, an expired proof and a malformed body for the reset, and writes nothing', async () => {
      const user = await seedUser();
      const phone = user.phone;
      const id = String(dataOf(await requestRegisterOtp(randomPhone())).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      const registerProof = String(dataOf(await verifyRegister(id, otpOf(job.text))).verification_token);
      const mismatch = await resetPassword(registerProof);
      expect([mismatch.status, errorCode(mismatch)]).toEqual([400, 'VERIFICATION_PURPOSE_MISMATCH']);

      const { id: resetId, otp } = await deliverReset(phone.local);
      const proof = String(dataOf(await verifyReset(resetId, otp)).verification_token);
      await app.pool.query(`UPDATE app.verification_proofs SET expires_at = created_at + interval '1 millisecond' WHERE verification_id = $1::uuid`, [resetId]);
      const expired = await resetPassword(proof);
      expect([expired.status, errorCode(expired)]).toEqual([400, 'VERIFICATION_PROOF_INVALID']);

      for (const body of [
        { verification_token: proof },
        { password: NEW_PASSWORD },
        { verification_token: proof, password: NEW_PASSWORD, phone: phone.local },
        { verification_token: proof, password: 'short' },
        { verification_token: 'not-a-token', password: NEW_PASSWORD },
      ]) {
        const response = await api(app.running.baseUrl, 'POST', '/account-recovery/reset', { headers: { 'idempotency-key': randomUUID() }, body });
        expect(response.status).toBe(400);
        expect(response.text).not.toContain(NEW_PASSWORD);
      }
      const hash = await app.pool.query<{ password_hash: string }>('SELECT password_hash FROM app.users WHERE user_id = $1::uuid', [user.userId]);
      expect(await hasher.verify(hash.rows[0]?.password_hash as string, PASSWORD)).toBe(true);
    });

    it('resets an ADMIN with the same flow: the admin session is revoked and the account is not signed in again', async () => {
      const admin = await createAdminMember(app);
      const login = await enrollAndLogin(app, admin);
      expect((await app.call('GET', '/me', { cookies: sessionCookies(login) })).status).toBe(200);
      const factorBefore = await app.pool.query('SELECT factor_id, state FROM app.admin_totp_factors WHERE user_id = $1::uuid', [admin.userId]);

      const { id, otp } = await deliverReset(admin.phone.local, '/admin-recovery');
      const proof = String(dataOf(await verifyReset(id, otp, '/admin-recovery')).verification_token);
      expect((await resetPassword(proof, NEW_PASSWORD, randomUUID(), '/admin-recovery')).status).toBe(200);

      expect((await app.call('GET', '/me', { cookies: sessionCookies(login) })).status).toBe(401);
      expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid AND revoked_at IS NULL', [admin.userId])).toBe(0);
      expect((await app.call('POST', '/login', { body: loginBody(admin) })).status).toBe(401);
      const fresh = await app.call('POST', '/login', { body: loginBody(admin, { password: NEW_PASSWORD }) });
      expect(fresh.status).toBe(200);
      expect(String(fresh.body.data?.next_step)).toBe('VERIFY_TOTP');
      expect((await app.pool.query('SELECT factor_id, state FROM app.admin_totp_factors WHERE user_id = $1::uuid', [admin.userId])).rows).toEqual(factorBefore.rows);
      const audit = await app.pool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM app.audit_logs WHERE action = 'account.password.reset_otp.v1' AND resource_id = $1`,
        [admin.userId],
      );
      expect(audit.rows[0]?.metadata).toMatchObject({ target_kind: 'ADMIN', admin_credentials_revoked: true, verification: 'SMS_OTP' });
    });

    it('stays generic when the gateway is down: the same 503 for every number, and no challenge', async () => {
      const known = await seedUser();
      const unknown = randomPhone();
      app.track(unknown.normalized);
      expect((await ctl('disable')).code).toBe(0);
      try {
        const a = await requestResetOtp(known.phone.local);
        const b = await requestResetOtp(unknown.local);
        expect([a.status, b.status]).toEqual([503, 503]);
        expect(errorCode(a)).toBe(errorCode(b));
        expect(a.body.error?.message).toBe(b.body.error?.message);
        expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = ANY($1::text[])', [[known.phone.normalized, unknown.normalized]])).toBe(0);
      } finally {
        expect((await ctl('enable')).code).toBe(0);
      }
    });
  });

  describe('issue #117 shared OTP limits', () => {
    const url = (): string => loadIntegrationConfig().database.url;
    let trusted: AdminApp;
    const requestRecoveryOtp = (phoneLocal: string, target: AdminApp = app, headers: Record<string, string> = {}): Promise<ApiResponse> =>
      api(target.running.baseUrl, 'POST', '/account-recovery/locked/otp', { headers, body: { phone: phoneLocal } });
    const requestOn = (target: AdminApp, kind: 'register' | 'reset' | 'admin' | 'recover', phoneLocal: string, headers: Record<string, string> = {}): Promise<ApiResponse> => {
      if (kind === 'register') {
        return api(target.running.baseUrl, 'POST', '/auth/phone-verifications', { headers, body: { phone: phoneLocal, purpose: 'REGISTER' } });
      }
      if (kind === 'recover') {
        return requestRecoveryOtp(phoneLocal, target, headers);
      }
      return api(target.running.baseUrl, 'POST', `${kind === 'admin' ? '/admin-recovery' : '/account-recovery'}/otp`, { headers, body: { phone: phoneLocal } });
    };
    const accepted = (response: ApiResponse): boolean => response.status === 200 || response.status === 201;
    const reasonOf = (response: ApiResponse): unknown => (response.body.error?.details as { reason?: string } | undefined)?.reason;
    const loopbackSubnetHmac = (): string =>
      app.config.auth!.otpHmacKey.hmacSha256Hex(JSON.stringify([OTP_REGISTER_SUBNET_HMAC_DOMAIN, registerSubnetOf('127.0.0.1')]));
    const ipRows = async (): Promise<number> => count(app.pool, 'SELECT 1 FROM app.otp_ip_requests WHERE ip_hmac <> $1', [loopbackSubnetHmac()]);
    const subnetRows = async (): Promise<number> => count(app.pool, 'SELECT 1 FROM app.otp_ip_requests WHERE ip_hmac = $1', [loopbackSubnetHmac()]);

    beforeAll(async () => {
      trusted = await startAdminApp({ smsGateway: OPEN, trustedProxyIps: ['127.0.0.1'] });
    });
    beforeEach(async () => {
      await setOtpPolicy(url());
      await wipeQueue();
    });
    afterAll(async () => {
      await setOtpPolicy(url());
      await trusted.close();
    });

    it('REGISTER, RESET_PASSWORD, the admin reset and the account recovery share ONE cooldown per phone, whatever the app or the flow', async () => {
      const user = await seedUser();
      const first = await requestOn(app, 'register', user.phone.local);
      expect(first.status).toBe(201);
      const again = await requestOn(app, 'register', user.phone.local);
      expect([again.status, errorCode(again), reasonOf(again)]).toEqual([429, 'OTP_RATE_LIMITED', 'COOLDOWN']);
      expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [user.phone.normalized])).toBe(1);

      const unknown = randomPhone();
      app.track(unknown.normalized);
      expect((await requestOn(app, 'register', unknown.local)).status).toBe(201);
      for (const kind of ['reset', 'admin', 'recover', 'register'] as const) {
        const refused = await requestOn(app, kind, unknown.local);
        expect([kind, refused.status, errorCode(refused), reasonOf(refused)]).toEqual([kind, 429, 'OTP_RATE_LIMITED', 'COOLDOWN']);
        const details = refused.body.error?.details as { retry_after_seconds: number };
        expect(details.retry_after_seconds).toBeGreaterThanOrEqual(1);
        expect(details.retry_after_seconds).toBeLessThanOrEqual(60);
        expect(Number(refused.headers.get('retry-after'))).toBe(details.retry_after_seconds);
      }
      expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [unknown.normalized])).toBe(1);

      await app.pool.query(`UPDATE app.phone_verifications SET created_at = created_at - interval '20 seconds', expires_at = expires_at - interval '20 seconds', resend_not_before = resend_not_before - interval '20 seconds' WHERE phone_normalized = $1`, [unknown.normalized]);
      expect((await requestOn(app, 'reset', unknown.local)).status).toBe(429);
      await setOtpPolicy(url(), { cooldown_seconds: 15 });
      expect((await requestOn(app, 'reset', unknown.local)).status).toBe(200);
    });

    it('a locked challenge keeps the cooldown (going back to the first step is no bypass) and never touches an existing account', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestOn(app, 'register', phone.local)).verification_id);
      const job = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(job, 'SENT');
      const wrong = otpOf(job.text) === '000000' ? '111111' : '000000';
      const seen: Array<[string | undefined, unknown]> = [];
      for (let i = 0; i < 3; i += 1) {
        const response = await verifyRegister(id, wrong);
        seen.push([errorCode(response), (response.body.error?.details as { attempts_remaining?: number }).attempts_remaining]);
      }
      expect(seen).toEqual([['OTP_INVALID', 2], ['OTP_INVALID', 1], ['OTP_LOCKED', 0]]);
      expect((await challenge(id))?.status).toBe('LOCKED');
      const again = await requestOn(app, 'register', phone.local);
      expect([again.status, errorCode(again), reasonOf(again)]).toEqual([429, 'OTP_RATE_LIMITED', 'COOLDOWN']);
      expect(reasonOf(await requestOn(app, 'reset', phone.local))).toBe('COOLDOWN');

      const user = await seedUser();
      const before = (await app.pool.query('SELECT status, version, password_hash FROM app.users WHERE user_id = $1::uuid', [user.userId])).rows[0];
      const resetId = String(dataOf(await requestOn(app, 'reset', user.phone.local)).verification_id);
      await app.pool.query(`UPDATE app.phone_verifications SET status = 'PENDING' WHERE verification_id = $1::uuid`, [resetId]);
      for (let i = 0; i < 3; i += 1) {
        await api(app.running.baseUrl, 'POST', `/account-recovery/otp/${resetId}/verify`, { body: { otp: await wrongCode(resetId) } });
      }
      expect((await challenge(resetId))?.status).toBe('LOCKED');
      expect((await app.pool.query('SELECT status, version, password_hash FROM app.users WHERE user_id = $1::uuid', [user.userId])).rows[0]).toEqual(before);
      const login = await api(app.running.baseUrl, 'POST', '/client-auth/login', {
        headers: { 'idempotency-key': randomUUID() },
        body: { phone: user.phone.local, password: PASSWORD, device: { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' } },
      });
      expect(login.status).toBe(200);
    });

    it('requests of different purposes for one phone, sent at the same moment, pass the check one at a time: exactly one is accepted', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const kinds = ['register', 'reset', 'admin', 'recover', 'register', 'reset', 'admin', 'recover'] as const;
      const results = await Promise.all(kinds.map((kind) => requestOn(app, kind, phone.local)));
      expect(results.filter(accepted)).toHaveLength(1);
      expect(results.filter((r) => !accepted(r)).map((r) => [r.status, errorCode(r)])).toEqual(Array(7).fill([429, 'OTP_RATE_LIMITED']));
      expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = $1', [phone.normalized])).toBe(1);
    });

    it('caps a phone per rolling hour and per rolling day (with the retry time), counting every purpose except sign-up; the window slides', async () => {
      await setOtpPolicy(url(), { phone_per_hour: 2, phone_per_day: 3, cooldown_seconds: 10 });
      const phone = randomPhone();
      app.track(phone.normalized);
      const age = async (seconds: number): Promise<void> => {
        await app.pool.query(
          `UPDATE app.phone_verifications SET created_at = created_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2), resend_not_before = resend_not_before - make_interval(secs => $2) WHERE phone_normalized = $1`,
          [phone.normalized, seconds],
        );
      };
      expect((await requestOn(app, 'admin', phone.local)).status).toBe(200);
      await age(30);
      expect((await requestOn(app, 'reset', phone.local)).status).toBe(200);
      await age(30);
      const hour = await requestOn(app, 'recover', phone.local);
      expect([hour.status, reasonOf(hour)]).toEqual([429, 'PHONE_HOUR']);
      const retry = (hour.body.error?.details as { retry_after_seconds: number }).retry_after_seconds;
      expect(retry).toBeGreaterThan(3000);
      expect(retry).toBeLessThanOrEqual(3600);
      await age(3545);
      expect((await requestOn(app, 'admin', phone.local)).status).toBe(200);
      await age(3700);
      const day = await requestOn(app, 'reset', phone.local);
      expect([day.status, reasonOf(day)]).toEqual([429, 'PHONE_DAY']);
      expect((day.body.error?.details as { retry_after_seconds: number }).retry_after_seconds).toBeGreaterThan(3600);
    });

    it('sign-up codes and the other purposes are counted apart, so one never uses up the other for the same phone', async () => {
      await setOtpPolicy(url(), { phone_per_hour: 1, phone_per_day: 5, cooldown_seconds: 10 });
      const phone = randomPhone();
      app.track(phone.normalized);
      const age = async (seconds: number): Promise<void> => {
        await app.pool.query(
          `UPDATE app.phone_verifications SET created_at = created_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2), resend_not_before = resend_not_before - make_interval(secs => $2) WHERE phone_normalized = $1`,
          [phone.normalized, seconds],
        );
      };
      expect((await requestOn(app, 'register', phone.local)).status).toBe(201);
      await age(30);
      expect((await requestOn(app, 'reset', phone.local)).status).toBe(200);
      await age(30);
      const secondReset = await requestOn(app, 'reset', phone.local);
      expect([secondReset.status, reasonOf(secondReset)]).toEqual([429, 'PHONE_HOUR']);
      const secondRegister = await requestOn(app, 'register', phone.local);
      expect([secondRegister.status, reasonOf(secondRegister)]).toEqual([429, 'PHONE_HOUR']);
    });

    it('caps the client address per rolling hour across numbers, apps and flows; the counter holds an HMAC, never the address', async () => {
      await setOtpPolicy(url(), { ip_per_hour: 3 });
      const phones = Array.from({ length: 5 }, () => randomPhone());
      phones.forEach((phone) => app.track(phone.normalized));
      const kinds = ['register', 'reset', 'admin', 'register', 'reset'] as const;
      const statuses: number[] = [];
      for (const [index, phone] of phones.entries()) {
        statuses.push((await requestOn(app, kinds[index] as (typeof kinds)[number], phone.local)).status);
      }
      expect(statuses.map((status) => status === 200 || status === 201)).toEqual([true, true, true, false, false]);
      const refused = await requestOn(app, 'register', randomPhone().local);
      expect([refused.status, reasonOf(refused)]).toEqual([429, 'IP_HOUR']);
      expect(await ipRows()).toBe(3);
      expect(await subnetRows()).toBe(1);
      const stored = (await app.pool.query<{ ip_hmac: string }>('SELECT ip_hmac FROM app.otp_ip_requests')).rows;
      for (const row of stored) {
        expect(row.ip_hmac).toMatch(/^[0-9a-f]{64}$/);
        expect(row.ip_hmac).not.toContain('127');
      }
      expect(await count(app.pool, 'SELECT 1 FROM app.sms_jobs')).toBe(1);
      await app.pool.query(
        `UPDATE app.otp_ip_requests SET created_at = created_at - interval '61 minutes' WHERE request_id = (SELECT request_id FROM app.otp_ip_requests WHERE ip_hmac <> $1 ORDER BY created_at LIMIT 1)`,
        [loopbackSubnetHmac()],
      );
      expect((await requestOn(app, 'register', randomPhone().local)).status).toBe(201);
    });

    it('concurrent requests from one address and different phones: exactly the limit is accepted, none more', async () => {
      await setOtpPolicy(url(), { ip_per_hour: 4 });
      const phones = Array.from({ length: 12 }, () => randomPhone());
      phones.forEach((phone) => app.track(phone.normalized));
      const results = await Promise.all(phones.map((phone, index) => requestOn(app, index % 2 === 0 ? 'register' : 'reset', phone.local)));
      expect(results.filter(accepted)).toHaveLength(4);
      expect(results.filter((r) => !accepted(r)).every((r) => r.status === 429 && reasonOf(r) === 'IP_HOUR')).toBe(true);
      expect(await ipRows()).toBe(4);
      expect(await subnetRows()).toBe(results.filter((r, index) => index % 2 === 0 && accepted(r)).length);
    });

    it('does not believe X-Forwarded-For from an untrusted peer: rotating the header gives no new budget', async () => {
      await setOtpPolicy(url(), { ip_per_hour: 2 });
      const statuses: number[] = [];
      for (const forged of ['198.51.100.1', '198.51.100.2', '198.51.100.3', '2001:db8::1']) {
        const phone = randomPhone();
        app.track(phone.normalized);
        statuses.push((await requestOn(app, 'register', phone.local, { 'x-forwarded-for': forged })).status);
      }
      expect(statuses).toEqual([201, 201, 429, 429]);
    });

    it('behind a trusted proxy the forwarded address is the identity: users behind one NAT share a budget, others keep theirs, IPv6 counts as its /64', async () => {
      await setOtpPolicy(url(), { ip_per_hour: 2 });
      const call = async (forwarded: string | undefined): Promise<number> => {
        const phone = randomPhone();
        trusted.track(phone.normalized);
        return (await requestOn(trusted, 'register', phone.local, forwarded === undefined ? {} : { 'x-forwarded-for': forwarded })).status;
      };
      expect([await call('203.0.113.10'), await call('203.0.113.10'), await call('203.0.113.10'), await call('203.0.113.11')]).toEqual([201, 201, 429, 201]);
      expect([await call('2001:db8:aa:1::1'), await call('2001:db8:aa:1:ffff:ffff:ffff:ffff'), await call('2001:db8:aa:1::77'), await call('2001:db8:aa:2::1')]).toEqual([201, 201, 429, 201]);
      expect(await call(undefined)).toBe(400);
      expect(await call('203.0.113.12, 198.51.100.9')).toBe(400);
    });

    it('an invalid or unallocated mobile number creates no challenge, no queue row and uses no quota, in every OTP flow', async () => {
      const before = [
        await count(app.pool, 'SELECT 1 FROM app.phone_verifications'),
        await count(app.pool, 'SELECT 1 FROM app.sms_jobs'),
        await ipRows(),
      ];
      const bad = ['0301234567', '0501234567', '0241234567', '091234567', '09123456789', '+14155550123', '01201234567'];
      for (const number of bad) {
        for (const kind of ['register', 'reset', 'admin', 'recover'] as const) {
          const response = await requestOn(app, kind, number);
          expect([number, kind, response.status, errorCode(response)]).toEqual([number, kind, 400, 'INVALID_PHONE']);
        }
      }
      expect([
        await count(app.pool, 'SELECT 1 FROM app.phone_verifications'),
        await count(app.pool, 'SELECT 1 FROM app.sms_jobs'),
        await ipRows(),
      ]).toEqual(before);
    });

    it('RESET never shows whether an account exists: the same answer, the same quota use and the same refusals for a registered and an unknown number', async () => {
      const known = await seedUser();
      const unknown = randomPhone();
      app.track(unknown.normalized);
      const [a, b] = [await requestOn(app, 'reset', known.phone.local), await requestOn(app, 'reset', unknown.local)];
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(Object.keys(dataOf(a)).sort()).toEqual(Object.keys(dataOf(b)).sort());
      const [a2, b2] = [await requestOn(app, 'reset', known.phone.local), await requestOn(app, 'reset', unknown.local)];
      expect([a2.status, errorCode(a2), reasonOf(a2)]).toEqual([b2.status, errorCode(b2), reasonOf(b2)]);
      expect(await count(app.pool, 'SELECT 1 FROM app.sms_jobs')).toBe(1);
      expect(await count(app.pool, 'SELECT 1 FROM app.phone_verifications WHERE phone_normalized = ANY($1::text[])', [[known.phone.normalized, unknown.normalized]])).toBe(2);
      expect(await ipRows()).toBe(2);
    });
  });

  describe('OD-2 item 5: SMS jobs/claim idempotency and lost response protection', () => {
    beforeAll(async () => {
      await wipeQueue();
    });
    it('(a) lost claim response retry returns the exact same job and attempt_id, and does not claim the next queued job', async () => {
      const phone1 = randomPhone();
      const phone2 = randomPhone();
      app.track(phone1.normalized);
      app.track(phone2.normalized);

      await requestRegisterOtp(phone1);
      const id2 = String(dataOf(await requestRegisterOtp(phone2)).verification_id);

      const claimReqId = randomUUID();
      const firstRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: false,
      });
      expect(firstRes.status).toBe(200);
      const job1 = dataOf(firstRes).job as { job_id: string; attempt_id: string; to: string; text: string };
      expect(job1).not.toBeNull();
      expect(job1.attempt_id).toBe(claimReqId);

      const j2Before = await jobOf(id2);
      expect(j2Before?.status).toBe('QUEUED');

      const retryRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: false,
      });
      expect(retryRes.status).toBe(200);
      const retryJob = dataOf(retryRes).job as { job_id: string; attempt_id: string; to: string; text: string };
      expect(retryJob).not.toBeNull();
      expect(retryJob.job_id).toBe(job1.job_id);
      expect(retryJob.attempt_id).toBe(claimReqId);
      expect(retryJob.text).toBe(job1.text);

      const j2After = await jobOf(id2);
      expect(j2After?.status).toBe('QUEUED');

      await ack(job1, 'SENT');
      const j2Claim = (await claim()) as NonNullable<Awaited<ReturnType<typeof claim>>>;
      await ack(j2Claim, 'SENT');
    });

    it('(b) same claim_request_id from a different device is rejected with 409 conflict, and changed paused/permission does not return the job', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await requestRegisterOtp(phone);

      const claimReqId = randomUUID();
      const firstRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: false,
      });
      expect(firstRes.status).toBe(200);
      const job = dataOf(firstRes).job as { job_id: string; attempt_id: string };

      const otherDevice = await pair('Second phone for conflict test');
      const conflictRes = await gw(otherDevice.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: false,
      });
      expect(conflictRes.status).toBe(409);
      expect(errorCode(conflictRes)).toBe('GATEWAY_CLAIM_CONFLICT');

      const pausedRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: true,
      });
      expect(pausedRes.status).toBe(200);
      expect(dataOf(pausedRes).job).toBeNull();

      await ack(job, 'SENT');
      await ctl('revoke', '--device-id', otherDevice.deviceId);
      await heartbeat(device.token, { sms_permission: true, paused: false });
    });

    it('(c) concurrent claims with the same claim_request_id create only one attempt and return the same job', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await requestRegisterOtp(phone);

      const concurrentReqId = randomUUID();
      const [res1, res2] = await Promise.all([
        gw(device.token, '/jobs/claim', {
          claim_request_id: concurrentReqId,
          sms_permission: true,
          paused: false,
        }),
        gw(device.token, '/jobs/claim', {
          claim_request_id: concurrentReqId,
          sms_permission: true,
          paused: false,
        }),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      const j1 = dataOf(res1).job as { job_id: string; attempt_id: string };
      const j2 = dataOf(res2).job as { job_id: string; attempt_id: string };
      expect(j1.job_id).toBe(j2.job_id);
      expect(j1.attempt_id).toBe(concurrentReqId);
      expect(j2.attempt_id).toBe(concurrentReqId);

      const attemptCount = await count(
        app.pool,
        'SELECT 1 FROM app.sms_jobs WHERE attempt_id = $1::uuid',
        [concurrentReqId],
      );
      expect(attemptCount).toBe(1);

      await ack(j1, 'SENT');
    });

    it('(d) retrying after lease expired returns null and does not resend the expired attempt', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      const id = String(dataOf(await requestRegisterOtp(phone)).verification_id);

      const expiredReqId = randomUUID();
      const firstRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: expiredReqId,
        sms_permission: true,
        paused: false,
      });
      expect(firstRes.status).toBe(200);
      expect(dataOf(firstRes).job).not.toBeNull();

      await app.pool.query(
        `UPDATE app.sms_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE attempt_id = $1::uuid`,
        [expiredReqId],
      );
      await app.running.app.get(SmsQueueService).sweep();

      const closed = await jobOf(id);
      expect(closed?.status).toBe('UNKNOWN');
      expect(closed?.result_code).toBe('LEASE_EXPIRED');

      const retryRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: expiredReqId,
        sms_permission: true,
        paused: false,
      });
      expect(retryRes.status).toBe(200);
      expect(dataOf(retryRes).job).toBeNull();
    });

    it('(e) a fresh claim_request_id claims the next queued job normally', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await requestRegisterOtp(phone);

      const freshReqId = randomUUID();
      const freshRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: freshReqId,
        sms_permission: true,
        paused: false,
      });
      expect(freshRes.status).toBe(200);
      const freshJob = dataOf(freshRes).job as { job_id: string; attempt_id: string };
      expect(freshJob).not.toBeNull();
      expect(freshJob.attempt_id).toBe(freshReqId);

      await ack(freshJob, 'SENT');
    });

    it('(f) SMS plaintext/OTP content does NOT appear in app.idempotency_records', async () => {
      const phone = randomPhone();
      app.track(phone.normalized);
      await requestRegisterOtp(phone);

      const claimReqId = randomUUID();
      const claimRes = await gw(device.token, '/jobs/claim', {
        claim_request_id: claimReqId,
        sms_permission: true,
        paused: false,
      });
      const job = dataOf(claimRes).job as { job_id: string; attempt_id: string; text: string };
      const otp = otpOf(job.text);

      const recordsCount = await count(
        app.pool,
        `SELECT 1 FROM app.idempotency_records t
          WHERE t::text LIKE '%' || $1 || '%'
             OR t::text LIKE '%' || $2 || '%'
             OR t::text LIKE '%' || $3 || '%'
             OR scope_id LIKE '%' || $1 || '%'
             OR operation_id LIKE '%' || $1 || '%'
             OR idempotency_key LIKE '%' || $1 || '%'
             OR replay_guard::text LIKE '%' || $1 || '%'
             OR replay_guard::text LIKE '%' || $2 || '%'
             OR replay_guard::text LIKE '%' || $3 || '%'`,
        [claimReqId, otp, phone.normalized],
      );
      expect(recordsCount).toBe(0);

      await ack(job, 'SENT');
    });
  });
});
