import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { generateToken } from '../../apps/backend/src/accounts/auth/tokens';
import { AuthApp, errorCode, startAuthApp } from './support/auth-fixtures';
import { Customer, newCustomer } from './support/m10-fixtures';

describe('client logout and Zalo sessions', () => {
  let app: AuthApp;
  let customer: Customer;

  beforeAll(async () => {
    app = await startAuthApp({}, { relaxTimeouts: true });
    customer = await newCustomer(app, 'Khách');
  });

  afterAll(async () => {
    await app.close();
  });

  const zaloSession = async (expiresSql: string, revoked: boolean): Promise<string> => {
    const { token, digest } = generateToken();
    await app.pool.query(
      `INSERT INTO app.sessions (session_id, user_id, token_digest, device_id, platform, app, active_role, auth_method, expires_at, revoked_at, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, 'zalo-logout', 'ZALO', 'FOOD', NULL, 'ZALO_MINIAPP', ${expiresSql}, ${revoked ? 'clock_timestamp()' : 'NULL'}, clock_timestamp() - interval '2 days', clock_timestamp())`,
      [randomUUID(), customer.userId, digest],
    );
    return token;
  };

  it('the phone logout refuses a live, an expired and a revoked Zalo session the same way and leaves the live one untouched', async () => {
    const live = await zaloSession("clock_timestamp() + interval '1 day'", false);
    const expired = await zaloSession("clock_timestamp() - interval '1 minute'", false);
    const revoked = await zaloSession("clock_timestamp() + interval '1 day'", true);
    for (const token of [live, expired, revoked]) {
      const response = await app.call('POST', '/client-auth/logout', { bearer: token, body: {} });
      expect([response.status, errorCode(response)]).toEqual([403, 'ZALO_SESSION_FORBIDDEN']);
    }
    const rows = await app.pool.query(`SELECT revoked_at FROM app.sessions WHERE user_id = $1::uuid AND auth_method = 'ZALO_MINIAPP' ORDER BY created_at LIMIT 1`, [customer.userId]);
    expect(rows.rows[0]?.revoked_at).toBeNull();
  });

  it('the phone logout still works and stays idempotent for a phone session', async () => {
    expect((await app.call('POST', '/client-auth/logout', { bearer: customer.token, body: {} })).status).toBe(204);
    expect((await app.call('POST', '/client-auth/logout', { bearer: customer.token, body: {} })).status).toBe(204);
  });
});
