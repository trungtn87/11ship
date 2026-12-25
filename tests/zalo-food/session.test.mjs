import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearSession, deviceId, loadSession, loginBody, parseLogin, saveSession, SESSION_KEY, SESSION_MARGIN_MS } from '../../apps/zalo-food/src/session.ts';

const memory = () => {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
};

describe('zalo food session', () => {
  it('keeps a live session and forgets an expired or near-expired one', () => {
    const store = memory();
    saveSession(store, { token: 't1', expiresAtMs: 10_000_000 });
    assert.deepEqual(loadSession(store, 1_000), { token: 't1', expiresAtMs: 10_000_000 });
    assert.equal(loadSession(store, 10_000_000 - SESSION_MARGIN_MS), undefined);
    assert.equal(loadSession(store, 20_000_000), undefined);
  });

  it('ignores damaged storage and clears on sign out', () => {
    const store = memory();
    store.setItem(SESSION_KEY, '{bad');
    assert.equal(loadSession(store, 0), undefined);
    store.setItem(SESSION_KEY, JSON.stringify({ token: '', expiresAtMs: 5 }));
    assert.equal(loadSession(store, 0), undefined);
    saveSession(store, { token: 'x', expiresAtMs: 9_999_999_999 });
    clearSession(store);
    assert.equal(store.getItem(SESSION_KEY), null);
  });

  it('survives a store that throws', () => {
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); } };
    assert.equal(loadSession(broken, 0), undefined);
    saveSession(broken, { token: 'x', expiresAtMs: 1 });
    clearSession(broken);
    assert.match(deviceId(broken, () => 'abcdef0123456789abcdef'), /^zalo-[A-Za-z0-9_-]{16,}$/);
  });

  it('creates one stable device id of the length the server accepts', () => {
    const store = memory();
    const first = deviceId(store, () => 'abcdef0123456789abcdef');
    assert.match(first, /^[A-Za-z0-9_-]{16,64}$/);
    assert.equal(deviceId(store, () => 'zzzzzzzzzzzzzzzzzzzzzzzz'), first);
    assert.ok(deviceId(memory(), () => 'a'.repeat(200)).length <= 64);
  });

  it('builds the login body with consent and an optional trimmed name', () => {
    const body = loginBody({ accessToken: 'a', phoneToken: 'p', deviceId: 'zalo-0123456789abcdef', fullName: '  Khách Thử  ' });
    assert.equal(body.access_token, 'a');
    assert.equal(body.phone_token, 'p');
    assert.equal(body.full_name, 'Khách Thử');
    assert.ok(body.consent.terms_version && body.consent.privacy_version);
    assert.equal('full_name' in loginBody({ accessToken: 'a', phoneToken: 'p', deviceId: 'd', fullName: '   ' }), false);
    assert.equal('full_name' in loginBody({ accessToken: 'a', phoneToken: 'p', deviceId: 'd', fullName: undefined }), false);
  });

  it('parses only a complete login answer', () => {
    assert.deepEqual(parseLogin({ data: { access_token: 'tok', expires_at: '2026-12-25T00:00:00.000Z', account: 'CREATED' } }), { token: 'tok', expiresAtMs: Date.parse('2026-12-25T00:00:00.000Z') });
    assert.equal(parseLogin({ data: { access_token: 'tok', expires_at: 'nope' } }), undefined);
    assert.equal(parseLogin({ data: { access_token: '', expires_at: '2026-12-25T00:00:00.000Z' } }), undefined);
    assert.equal(parseLogin(undefined), undefined);
    assert.equal(parseLogin({}), undefined);
  });
});
