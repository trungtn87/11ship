import { describe, expect, it } from '@jest/globals';
import { ClientLoginLimiter, LOGIN_PHONE_FAILURE_RULE } from './client-login-limiter';

describe('ClientLoginLimiter.clearPhoneFailures', () => {
  const config = { otpHmacKey: { hmacSha256Hex: (value: string) => `h:${value}` } };
  const limiter = new ClientLoginLimiter({} as never, config as never);

  it('deletes only the phone bucket the login attempt uses, so the IP bucket stays', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const context = { query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rows: [], rowCount: 1 }) };
    await limiter.clearPhoneFailures(context as never, '+84912345678');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain('DELETE FROM app.client_login_failures WHERE bucket_key = $1');
    expect(calls[0]?.params).toEqual([`h:${JSON.stringify([LOGIN_PHONE_FAILURE_RULE.domain, '+84912345678'])}`]);
  });

  it('is safe to run twice', async () => {
    const context = { query: async () => ({ rows: [], rowCount: 0 }) };
    await limiter.clearPhoneFailures(context as never, '+84912345678');
    await limiter.clearPhoneFailures(context as never, '+84912345678');
  });
});
