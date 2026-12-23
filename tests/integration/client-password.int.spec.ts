import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AuthApp, dataOf, errorCode, obtainProof, PASSWORD, OTHER_PASSWORD, randomPhone, startAuthApp } from './support/auth-fixtures';

const terms = 'terms-20261114-v3';
const privacy = 'privacy-20261114-v3';

describe('Client own password change through HTTP and PostgreSQL', () => {
  let app: AuthApp;
  beforeAll(async () => { app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: terms, privacyVersion: privacy } } }); });
  afterAll(async () => { await app.close(); });

  it.each(['common', 'phone-derived'])('accepts a %s password when changing it and logs in with it', async (kind) => {
    const device = { device_id: 'food-weak-0001', platform: 'WEB', app: 'FOOD' };
    const phone = randomPhone();
    const next = kind === 'common' ? '12345678' : `pass${phone.local.slice(-8)}`;
    const proof = await obtainProof(app, phone);
    const registered = await app.call('POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body: {
      phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device,
      full_name: 'Nguyễn Văn An', consent: { terms_version: terms, privacy_version: privacy },
    } });
    expect(registered.status).toBe(201);
    const changed = await app.call('POST', '/client-auth/change-password', {
      headers: { authorization: `Bearer ${String(dataOf(registered).access_token)}`, 'idempotency-key': randomUUID() },
      body: { current_password: PASSWORD, new_password: next },
    });
    expect(changed.status).toBe(200);
    const login = await app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: next, device } });
    expect(login.status).toBe(200);
  });

  it('stops guessing the current password after five wrong tries, without touching login', async () => {
    const device = { device_id: 'food-guess-0001', platform: 'WEB', app: 'FOOD' };
    const phone = randomPhone();
    const proof = await obtainProof(app, phone);
    const registered = await app.call('POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body: {
      phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device,
      full_name: 'Nguyễn Văn An', consent: { terms_version: terms, privacy_version: privacy },
    } });
    const token = String(dataOf(registered).access_token);
    const change = (current: string, next: string, key: string = randomUUID()) => app.call('POST', '/client-auth/change-password', {
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key }, body: { current_password: current, new_password: next },
    });
    const key = randomUUID();
    expect((await change(PASSWORD, OTHER_PASSWORD, key)).status).toBe(200);
    for (let replay = 0; replay < 6; replay += 1) expect((await change(PASSWORD, OTHER_PASSWORD, key)).status).toBe(200);
    for (let guess = 0; guess < 5; guess += 1) expect(errorCode(await change(`wrong-guess-${guess}`, PASSWORD))).toBe('CURRENT_PASSWORD_INVALID');
    expect(errorCode(await change(OTHER_PASSWORD, PASSWORD))).toBe('LOGIN_RATE_LIMITED');
    const login = await app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: OTHER_PASSWORD, device } });
    expect(login.status).toBe(200);
  });

  it.each(['FOOD', 'SHIP'])('%s: rejects wrong/invalid passwords, persists new credentials, replays once and revokes other sessions', async (clientApp) => {
    const device = { device_id: `${clientApp.toLowerCase()}-password-0001`, platform: 'WEB', app: clientApp };
    const phone = randomPhone();
    const proof = await obtainProof(app, phone);
    const registered = await app.call('POST', '/client-auth/register', { headers: { 'idempotency-key': randomUUID() }, body: {
      phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device,
      full_name: 'Nguyễn Văn An', consent: { terms_version: terms, privacy_version: privacy },
    } });
    expect(registered.status).toBe(201);
    const token = String(dataOf(registered).access_token);
    const login = (password: string, appName = clientApp) => app.call('POST', '/client-auth/login', {
      headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password, device: { ...device, app: appName } },
    });
    const other = await login(PASSWORD, clientApp === 'FOOD' ? 'SHIP' : 'FOOD');
    expect(other.status).toBe(200);
    const change = (current: string, next: string, key = randomUUID(), extra = {}) => app.call('POST', '/client-auth/change-password', {
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key }, body: { current_password: current, new_password: next, ...extra },
    });
    expect(errorCode(await change('wrong', OTHER_PASSWORD))).toBe('CURRENT_PASSWORD_INVALID');
    expect((await app.call('GET', '/client-auth/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await change(PASSWORD, 'short')).status).toBe(400);
    for (const outOfRange of ['1234567', 'x'.repeat(129)]) {
      const refused = await change(PASSWORD, outOfRange);
      expect([refused.status, errorCode(refused)]).toEqual([400, 'BAD_REQUEST']);
    }
    expect((await login(PASSWORD)).status).toBe(200);
    expect((await change(PASSWORD, OTHER_PASSWORD, randomUUID(), { user_id: randomUUID() })).status).toBe(400);
    expect((await app.call('POST', '/client-auth/change-password', { body: { current_password: PASSWORD, new_password: OTHER_PASSWORD } })).status).toBe(401);
    const key = randomUUID();
    expect((await change(PASSWORD, OTHER_PASSWORD, key)).status).toBe(200);
    expect((await change(PASSWORD, OTHER_PASSWORD, key)).status).toBe(200);
    expect((await app.call('GET', '/client-auth/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(OTHER_PASSWORD)).status).toBe(200);
    expect((await app.call('GET', '/client-auth/me', { headers: { authorization: `Bearer ${String(dataOf(other).access_token)}` } })).status).toBe(401);
  });
});
