import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { ZALO_IDENTITY_PORT } from '../../apps/backend/src/accounts/zalo-auth/zalo-identity-port';
import { ZaloGraphIdentityPort } from '../../apps/backend/src/accounts/zalo-auth/zalo-graph-identity-port';
import { ZALO_MAX_ACTIVE_SESSIONS } from '../../apps/backend/src/accounts/zalo-auth/zalo-auth-service';
import { ApiResponse, AuthApp, countRows, dataOf, errorCode, Phone, randomPhone, registerUser, startAuthApp } from './support/auth-fixtures';

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const CONSENT = { terms_version: TERMS, privacy_version: PRIVACY };

describe('Zalo Mini App login through the real adapter against a fake Zalo server', () => {
  let app: AuthApp;
  let graph: http.Server;
  let operator: string;
  let counter = 0;
  let idCalls = 0;
  let phoneCalls = 0;
  const usedCodes = new Set<string>();

  beforeAll(async () => {
    graph = http.createServer((request, response) => {
      const send = (status: number, body: string): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(body);
      };
      const token = String(request.headers.access_token ?? '');
      if (request.url?.startsWith('/v2.0/me?')) {
        idCalls += 1;
        if (token.startsWith('bad-')) return send(200, JSON.stringify({ error: -124, message: 'invalid' }));
        if (token.startsWith('down-')) return send(500, '{}');
        if (token.startsWith('denied-')) return send(401, JSON.stringify({ error: -124, message: 'invalid' }));
        if (token.startsWith('junk-')) return send(200, '{"id":');
        return send(200, JSON.stringify({ id: token.replace(/^id-/, ''), error: 0, message: 'Success' }));
      }
      phoneCalls += 1;
      const code = String(request.headers.code ?? '');
      if (code.startsWith('phone-down')) return send(500, '{}');
      if (usedCodes.has(code)) return send(200, JSON.stringify({ error: -1401, message: 'used' }));
      usedCodes.add(code);
      if (code === 'phone-empty') return send(200, JSON.stringify({ data: { number: '' }, error: 0 }));
      if (code === 'phone-foreign') return send(200, JSON.stringify({ data: { number: '14155550123' }, error: 0 }));
      const local = code.replace(/^phone-/, '').split('-')[0] as string;
      return send(200, JSON.stringify({ data: { number: `84${local.slice(1)}` }, error: 0, message: 'Success' }));
    });
    await new Promise<void>((resolve) => graph.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(graph.address() as AddressInfo).port}`;
    app = await startAuthApp(
      {},
      {
        relaxTimeouts: true,
        configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } },
        overrides: [{ provide: ZALO_IDENTITY_PORT, useValue: new ZaloGraphIdentityPort('app-secret', { origin, timeoutMs: 2000 }) }],
      },
    );
    operator = (await registerUser(app)).userId;
    await app.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('zalo_ordering_enabled', true, 1, $1::uuid, now())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = true, version = app.system_settings.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [operator],
    );
  });

  beforeEach(async () => {
    idCalls = 0;
    phoneCalls = 0;
    await app.pool.query('DELETE FROM app.client_login_failures');
    await app.pool.query('DELETE FROM app.client_login_limits');
  });

  afterAll(async () => {
    await app.pool.query("DELETE FROM app.system_settings WHERE setting_key = 'zalo_ordering_enabled'");
    graph.closeAllConnections();
    await new Promise<void>((resolve) => graph.close(() => resolve()));
    await app.close();
  });

  function uid(): string {
    counter += 1;
    return `r${Date.now().toString(36)}${counter}`;
  }

  function login(accessToken: string, phoneToken: string, phone: Phone | undefined, extra: Record<string, unknown> = {}, deviceId = 'zalo-device-0001'): Promise<ApiResponse> {
    if (phone !== undefined) app.track(phone.normalized);
    return app.call('POST', '/zalo/auth/login', { body: { access_token: accessToken, phone_token: phoneToken, device_id: deviceId, consent: CONSENT, ...extra } });
  }

  const rows = (sql: string, values: unknown[] = []): Promise<number> => countRows(app.pool, sql, values);

  it('creates the account from the real id and phone answers, with one id call and one phone call', async () => {
    const phone = randomPhone();
    const id = uid();
    const response = await login(`id-${id}`, `phone-${phone.local}`, phone);
    expect(response.status).toBe(200);
    expect(dataOf(response).account).toBe('CREATED');
    expect([idCalls, phoneCalls]).toEqual([1, 1]);
    expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(1);
  });

  it('an already linked id logs in without asking Zalo for the phone, even with a spent phone token', async () => {
    const phone = randomPhone();
    const id = uid();
    expect((await login(`id-${id}`, `phone-${phone.local}`, phone)).status).toBe(200);
    idCalls = 0;
    phoneCalls = 0;
    const again = await login(`id-${id}`, 'phone-spent', phone, {}, 'zalo-device-0002');
    expect(again.status).toBe(200);
    expect(dataOf(again).account).toBe('EXISTING');
    expect([idCalls, phoneCalls]).toEqual([1, 0]);
  });

  it('a phone token that was already used is refused and creates nothing', async () => {
    const phone = randomPhone();
    const first = uid();
    expect((await login(`id-${first}`, `phone-${phone.local}`, phone)).status).toBe(200);
    const other = randomPhone();
    const replay = await login(`id-${uid()}`, `phone-${phone.local}`, other);
    expect(replay.status).toBe(401);
    expect(errorCode(replay)).toBe('ZALO_TOKEN_INVALID');
    expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [other.normalized])).toBe(0);
  });

  it('someone else\'s Zalo id cannot take over a phone that already has an account: the password is required and no session is made', async () => {
    const existing = await registerUser(app);
    const before = await rows(`SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND auth_method = 'ZALO_MINIAPP'`, [existing.userId]);
    const response = await login(`id-${uid()}`, `phone-${existing.phone.local}`, existing.phone);
    expect(response.status).toBe(409);
    expect(errorCode(response)).toBe('ZALO_LINK_PASSWORD_REQUIRED');
    expect(await rows(`SELECT 1 FROM app.sessions WHERE user_id = $1::uuid AND auth_method = 'ZALO_MINIAPP'`, [existing.userId])).toBe(before);
    expect(await rows('SELECT 1 FROM app.zalo_identities WHERE user_id = $1::uuid', [existing.userId])).toBe(0);
  });

  it.each([
    ['an empty number', 'phone-empty'],
    ['a foreign number', 'phone-foreign'],
  ])('%s from Zalo is refused and creates nothing', async (_name, phoneToken) => {
    const users = await rows('SELECT 1 FROM app.users');
    const response = await login(`id-${uid()}`, phoneToken, undefined);
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('ZALO_TOKEN_INVALID');
    expect(await rows('SELECT 1 FROM app.users')).toBe(users);
  });

  it.each([
    ['a rejected access token', 'bad-1', 401, 'ZALO_TOKEN_INVALID'],
    ['a 401 carrying a Zalo error code on the id call', 'denied-1', 401, 'ZALO_TOKEN_INVALID'],
    ['Zalo answering 500 to the id call', 'down-1', 503, 'ZALO_UNAVAILABLE'],
    ['Zalo answering broken JSON to the id call', 'junk-1', 503, 'ZALO_UNAVAILABLE'],
  ])('%s makes no account and no session', async (_name, token, status, code) => {
    const users = await rows('SELECT 1 FROM app.users');
    const sessions = await rows(`SELECT 1 FROM app.sessions WHERE auth_method = 'ZALO_MINIAPP'`);
    const response = await login(`${token}-${uid()}`, 'phone-0912345678', undefined);
    expect([response.status, errorCode(response)]).toEqual([status, code]);
    expect(phoneCalls).toBe(0);
    expect(await rows('SELECT 1 FROM app.users')).toBe(users);
    expect(await rows(`SELECT 1 FROM app.sessions WHERE auth_method = 'ZALO_MINIAPP'`)).toBe(sessions);
  });

  it('Zalo failing on the phone call gives 503, is called once, and writes nothing', async () => {
    const users = await rows('SELECT 1 FROM app.users');
    const response = await login(`id-${uid()}`, 'phone-down', undefined);
    expect([response.status, errorCode(response)]).toEqual([503, 'ZALO_UNAVAILABLE']);
    expect([idCalls, phoneCalls]).toEqual([1, 1]);
    expect(await rows('SELECT 1 FROM app.users')).toBe(users);
  });

  it('two simultaneous first logins for one Zalo id leave one account and one identity', async () => {
    const phone = randomPhone();
    const id = uid();
    const results = await Promise.all([
      login(`id-${id}`, `phone-${phone.local}-first`, phone),
      login(`id-${id}`, `phone-${phone.local}-second`, phone),
    ]);
    expect(results.some((response) => response.status === 200)).toBe(true);
    for (const response of results) {
      expect([200, 401, 409]).toContain(response.status);
    }
    expect(await rows('SELECT 1 FROM app.users WHERE phone_normalized = $1', [phone.normalized])).toBe(1);
    expect(await rows('SELECT 1 FROM app.zalo_identities z JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1', [phone.normalized])).toBe(1);
  });

  it('keeps at most the allowed number of live Zalo sessions per account, newest first', async () => {
    const phone = randomPhone();
    const id = uid();
    expect((await login(`id-${id}`, `phone-${phone.local}`, phone, {}, 'zalo-device-cap-0')).status).toBe(200);
    const tokens: string[] = [];
    for (let i = 1; i <= ZALO_MAX_ACTIVE_SESSIONS + 2; i += 1) {
      const response = await login(`id-${id}`, 'phone-spent', phone, {}, `zalo-device-cap-${i}`);
      expect(response.status).toBe(200);
      tokens.push(String(dataOf(response).access_token));
    }
    const live = await app.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.sessions s JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1 AND s.auth_method = 'ZALO_MINIAPP' AND s.revoked_at IS NULL`,
      [phone.normalized],
    );
    expect(live.rows[0]?.n).toBe(ZALO_MAX_ACTIVE_SESSIONS);
    const newest = await app.call('GET', '/zalo/session/me', { bearer: tokens[tokens.length - 1] as string });
    expect(newest.status).toBe(200);
    const oldest = await app.call('GET', '/zalo/session/me', { bearer: tokens[0] as string });
    expect(oldest.status).toBe(401);
  });

  it('keeps the session cap when two logins from new devices race on an account that is already full', async () => {
    const phone = randomPhone();
    const id = uid();
    expect((await login(`id-${id}`, `phone-${phone.local}`, phone, {}, 'zalo-device-race-0')).status).toBe(200);
    for (let i = 1; i < ZALO_MAX_ACTIVE_SESSIONS; i += 1) {
      expect((await login(`id-${id}`, 'phone-spent', phone, {}, `zalo-device-race-${i}`)).status).toBe(200);
    }
    const results = await Promise.all([
      login(`id-${id}`, 'phone-spent', phone, {}, 'zalo-device-race-a'),
      login(`id-${id}`, 'phone-spent', phone, {}, 'zalo-device-race-b'),
    ]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    const live = await app.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.sessions s JOIN app.users u USING (user_id) WHERE u.phone_normalized = $1 AND s.auth_method = 'ZALO_MINIAPP' AND s.revoked_at IS NULL`,
      [phone.normalized],
    );
    expect(live.rows[0]?.n).toBe(ZALO_MAX_ACTIVE_SESSIONS);
  });

  it('limits logins per IP before Zalo is asked, so a flood does not reach Zalo', async () => {
    const results: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      results.push((await login(`bad-${uid()}`, 'phone-0912345678', undefined)).status);
    }
    expect(results.filter((status) => status === 429)).not.toHaveLength(0);
    expect(idCalls).toBeLessThanOrEqual(30);
  });
});
