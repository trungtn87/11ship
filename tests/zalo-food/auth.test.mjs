import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { currentSession, signIn, signOut } from '../../apps/zalo-food/src/auth.ts';

const memory = () => {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
};
const deps = (over = {}) => {
  const calls = { credentials: 0, send: [] };
  return {
    calls,
    deps: {
      store: memory(),
      now: () => 1_000,
      random: () => 'abcdef0123456789abcdef',
      credentials: async () => { calls.credentials += 1; return { accessToken: 'a', phoneToken: 'p' }; },
      send: async (request) => { calls.send.push(request); return { status: 200, body: { data: { access_token: 'tok', expires_at: '2026-12-30T00:00:00.000Z' } } }; },
      ...over,
    },
  };
};

describe('zalo food sign in', () => {
  it('signs in once, stores the session and reuses it without asking Zalo again', async () => {
    const { deps: d, calls } = deps();
    const first = await signIn(d, 'Khách');
    assert.equal(first.kind, 'ok');
    assert.equal(JSON.parse(calls.send[0].body).full_name, 'Khách');
    assert.equal(currentSession(d)?.token, 'tok');
    const second = await signIn(d, undefined);
    assert.equal(second.kind, 'ok');
    assert.equal(calls.credentials, 1);
    assert.equal(calls.send.length, 1);
  });

  it('reports a declined permission and sends nothing', async () => {
    const { deps: d, calls } = deps({ credentials: async () => undefined });
    assert.equal((await signIn(d, undefined)).kind, 'declined');
    assert.equal(calls.send.length, 0);
    assert.equal(currentSession(d), undefined);
  });

  it('reports ordering switched off and stores nothing', async () => {
    const { deps: d } = deps({ send: async () => ({ status: 403, body: { error: { code: 'ZALO_ORDERING_DISABLED' } } }) });
    const result = await signIn(d, undefined);
    assert.equal(result.kind, 'failed');
    assert.equal(result.error.failure, 'ordering-off');
    assert.equal(currentSession(d), undefined);
  });

  it('treats a network error and an unreadable answer as failures', async () => {
    const down = deps({ send: async () => { throw new Error('offline'); } });
    assert.equal((await signIn(down.deps, undefined)).error.failure, 'network');
    const odd = deps({ send: async () => ({ status: 200, body: { data: {} } }) });
    assert.equal((await signIn(odd.deps, undefined)).error.failure, 'invalid');
  });

  it('signs out by forgetting the session', async () => {
    const { deps: d } = deps();
    await signIn(d, undefined);
    signOut(d.store);
    assert.equal(currentSession(d), undefined);
  });
});

describe('zalo food sign in with a link password and fresh tokens', () => {
  it('sends the link password only when one is supplied', async () => {
    const without = deps();
    await signIn(without.deps, undefined);
    assert.equal('link_password' in JSON.parse(without.calls.send[0].body), false);
    const withPassword = deps({ linkPassword: () => 'Mật-khẩu-1' });
    await signIn(withPassword.deps, undefined);
    assert.equal(JSON.parse(withPassword.calls.send[0].body).link_password, 'Mật-khẩu-1');
    const empty = deps({ linkPassword: () => '' });
    await signIn(empty.deps, undefined);
    assert.equal('link_password' in JSON.parse(empty.calls.send[0].body), false);
  });

  it('asks Zalo for new tokens on every attempt, so a retry never reuses a spent phone token', async () => {
    let n = 0;
    const answers = [{ status: 409, body: { error: { code: 'ZALO_LINK_PASSWORD_REQUIRED' } } }, { status: 200, body: { data: { access_token: 'tok', expires_at: '2026-12-30T00:00:00.000Z' } } }];
    const { deps: d, calls } = deps({
      credentials: async () => { n += 1; return { accessToken: `a${n}`, phoneToken: `p${n}` }; },
      send: async (request) => { calls.send.push(request); return answers.shift(); },
    });
    const first = await signIn(d, undefined);
    assert.equal(first.kind, 'failed');
    assert.equal(first.error.code, 'ZALO_LINK_PASSWORD_REQUIRED');
    const second = await signIn({ ...d, linkPassword: () => 'x' }, undefined);
    assert.equal(second.kind, 'ok');
    assert.deepEqual(calls.send.map((r) => JSON.parse(r.body).phone_token), ['p1', 'p2']);
  });
});
