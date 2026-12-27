import { describe, expect, it } from '@jest/globals';
import { ClientLoginLimiter, LOGIN_PHONE_FAILURE_RULE, type LoginAttempt } from './client-login-limiter';

const config = { otpHmacKey: { hmacSha256Hex: (value: string) => `h:${value}` } };

describe('ClientLoginLimiter.clearPhoneFailures', () => {
  const limiter = new ClientLoginLimiter({} as never, config as never);

  it('deletes the phone bucket and its in-flight places, so the IP bucket stays', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const row = { failures: 0, lock_rounds: 0, window_age: 0, locked: false };
    const context = { query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rows: sql.includes('FOR UPDATE') ? [row] : [], rowCount: 1 }) };
    await limiter.clearPhoneFailures(context as never, '+84912345678');
    expect(calls).toHaveLength(4);
    expect(calls[0]?.sql).toContain('INSERT INTO app.client_login_failures');
    expect(calls[1]?.sql).toContain('FOR UPDATE');
    expect(calls[2]?.sql).toContain('DELETE FROM app.client_login_failures WHERE bucket_key = $1');
    expect(calls[2]?.params).toEqual([`h:${JSON.stringify([LOGIN_PHONE_FAILURE_RULE.domain, '+84912345678'])}`]);
    expect(calls[0]?.params).toEqual(calls[2]?.params);
    expect(calls[3]?.sql).toContain('bucket_key >= $1 AND bucket_key <= $2');
    expect((calls[3]?.params as string[]).map((value) => value.length)).toEqual([64, 64]);
  });

  it('is safe to run twice', async () => {
    const context = { query: async () => ({ rows: [{ failures: 0, lock_rounds: 0, window_age: 0, locked: false }], rowCount: 0 }) };
    await limiter.clearPhoneFailures(context as never, '+84912345678');
    await limiter.clearPhoneFailures(context as never, '+84912345678');
  });
});

describe('ClientLoginLimiter.settle after a password reset', () => {
  function run(places: Record<string, 'live' | 'expired' | 'gone'>) {
    const failures: string[] = [];
    const context = {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes('FOR UPDATE') || sql.includes('FOR SHARE')) {
          return { rows: [{ failures: 0, lock_rounds: 0, window_age: 0, locked: false }] };
        }
        if (sql.startsWith('DELETE FROM app.client_login_failures WHERE bucket_key = $1\n        RETURNING') || sql.includes('RETURNING window_started_at')) {
          const state = places[params[0] as string];
          return { rows: state === 'gone' || state === undefined ? [] : [{ live: state === 'live' }] };
        }
        if (sql.includes('UPDATE app.client_login_failures')) failures.push(String(params[0]));
        if (sql.includes('INSERT INTO app.client_login_failures') && params[0] !== 'p' && params[0] !== 'i') failures.push(`slot:${String(params[0])}`);
        if (sql.includes('SELECT window_started_at > clock_timestamp()')) return { rows: [{ recent: false }] };
        return { rows: [], rowCount: 0 };
      },
    };
    const limiter = new ClientLoginLimiter({ withTransaction: async (work: (c: unknown) => unknown) => work(context) } as never, config as never);
    const attempt: LoginAttempt = { phoneKey: 'p', ipKey: 'i', places: ['place-p', 'place-i'] };
    return { failures, outcome: (kind: 'FAILURE' | 'SUCCESS') => limiter.settle(attempt, kind) };
  }

  it('counts a wrong password from an attempt that is still live', async () => {
    const live = run({ 'place-p': 'live', 'place-i': 'live' });
    expect(await live.outcome('FAILURE')).toBe(true);
    expect(live.failures).toContain('p');
  });

  it('does not count a failure on a phone whose bucket the reset cleared, and still reports the wrong password', async () => {
    const reset = run({ 'place-p': 'gone', 'place-i': 'live' });
    expect(await reset.outcome('FAILURE')).toBe(true);
    expect(reset.failures).not.toContain('p');
    expect(reset.failures.some((key) => key.startsWith('slot:'))).toBe(true);
  });

  it('keeps counting a slow attempt whose place only expired', async () => {
    const slow = run({ 'place-p': 'expired', 'place-i': 'live' });
    expect(await slow.outcome('FAILURE')).toBe(false);
    expect(slow.failures).toContain('p');
  });

  it('refuses a success that was admitted before the reset', async () => {
    expect(await run({ 'place-p': 'gone', 'place-i': 'live' }).outcome('SUCCESS')).toBe(false);
  });
});
