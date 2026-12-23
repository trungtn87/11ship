import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { ClientDeviceProofJanitor } from '../../apps/backend/src/accounts/client-device/client-device-proof-janitor';
import { ClientDeviceRepository } from '../../apps/backend/src/accounts/client-device/client-device-repository';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { AuthApp, countRows, startAuthApp } from './support/auth-fixtures';

describe('expired device challenges and request nonces are removed', () => {
  let app: AuthApp;
  const keyId = randomUUID();

  beforeAll(async () => {
    app = await startAuthApp();
    await app.pool.query(
      `INSERT INTO app.client_device_keys (key_id, public_key_spki, app, signer_sha256, package_name, attestation_level, attestation_chain, verified_at)
       VALUES ($1::uuid, $2::bytea, 'FOOD', $3::bytea, 'vn.test.food', 'TEE', ARRAY[$2::bytea], now())`,
      [keyId, randomBytes(64), randomBytes(32)],
    );
  });

  afterAll(async () => {
    await app.pool.query('DELETE FROM app.client_device_request_nonces WHERE key_id = $1::uuid', [keyId]);
    await app.pool.query('DELETE FROM app.client_device_challenges WHERE key_id = $1::uuid', [keyId]);
    await app.pool.query('DELETE FROM app.client_device_keys WHERE key_id = $1::uuid', [keyId]);
    await app.close();
  });

  async function challenge(ageMinutes: number): Promise<string> {
    const id = randomUUID();
    await app.pool.query(
      `INSERT INTO app.client_device_challenges (challenge_id, nonce, app, purpose, key_id, expires_at, created_at)
       VALUES ($1::uuid, $2::bytea, 'FOOD', 'AUTH', $3::uuid, now() - make_interval(mins => $4), now() - make_interval(mins => $4 + 2))`,
      [id, randomBytes(32), keyId, ageMinutes],
    );
    return id;
  }

  const nonce = (ageMinutes: number): Promise<unknown> =>
    app.pool.query(
      `INSERT INTO app.client_device_request_nonces (key_id, nonce_digest, expires_at) VALUES ($1::uuid, $2::bytea, now() - make_interval(mins => $3))`,
      [keyId, randomBytes(32), ageMinutes],
    );

  const challenges = (): Promise<number> => countRows(app.pool, 'SELECT 1 FROM app.client_device_challenges WHERE key_id = $1::uuid', [keyId]);
  const nonces = (): Promise<number> => countRows(app.pool, 'SELECT 1 FROM app.client_device_request_nonces WHERE key_id = $1::uuid', [keyId]);

  it('removes only rows expired for more than one hour, keeps a live nonce that still blocks a replay, and a second run removes nothing more', async () => {
    await challenge(90);
    const kept = await challenge(30);
    const live = randomBytes(32);
    await app.pool.query(`INSERT INTO app.client_device_request_nonces (key_id, nonce_digest, expires_at) VALUES ($1::uuid, $2::bytea, now() + interval '2 minutes')`, [keyId, live]);
    await nonce(90);

    const janitor = app.running.app.get(ClientDeviceProofJanitor);
    await janitor.runOnce();
    expect([await challenges(), await nonces()]).toEqual([1, 1]);
    expect(await countRows(app.pool, 'SELECT 1 FROM app.client_device_challenges WHERE challenge_id = $1::uuid', [kept])).toBe(1);
    await janitor.runOnce();
    expect([await challenges(), await nonces()]).toEqual([1, 1]);
    const replay = await app.running.app.get(TransactionManager).withTransaction((context) => app.running.app.get(ClientDeviceRepository).insertRequestNonce(context, keyId, live));
    expect(replay).toBe(false);
  });

  it('the function takes a bounded batch, refuses a batch out of range, and only the application role may call it', async () => {
    await challenge(90);
    await challenge(90);
    const before = await challenges();
    await app.pool.query('SELECT app.purge_expired_client_device_proofs(1)');
    expect(await challenges()).toBe(before - 1);
    await expect(app.pool.query('SELECT app.purge_expired_client_device_proofs(0)')).rejects.toThrow('PURGE_BATCH_OUT_OF_RANGE');
    await expect(app.pool.query('SELECT app.purge_expired_client_device_proofs(5001)')).rejects.toThrow('PURGE_BATCH_OUT_OF_RANGE');
    const grants = await app.pool.query<{ public_exec: boolean }>(`SELECT has_function_privilege('public', 'app.purge_expired_client_device_proofs(integer)', 'EXECUTE') AS public_exec`);
    expect(grants.rows[0]?.public_exec).toBe(false);
  });

  it('the runtime role, which may not delete rows, can still run the cleanup with exactly the grants of the self-hosted files', async () => {
    await challenge(90);
    const grants = (file: string, pattern: RegExp): string[] =>
      readFileSync(path.resolve(__dirname, '..', '..', '..', 'ops', 'selfhosted', file), 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => pattern.test(line))
        .map((line) => line.replace('ship11_app', 'ship11_runtime_probe'));
    const tables = grants('02-runtime-grants.sql', /ON app\.client_device_(challenges|request_nonces) TO ship11_app;$/);
    const functions = grants('03-runtime-function-grants.sql', /ON FUNCTION app\.purge_expired_client_device_proofs\(integer\) TO ship11_app;$/);
    expect([tables.length, functions.length]).toEqual([2, 1]);
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('GRANT USAGE ON SCHEMA app TO ship11_runtime_probe');
      for (const grant of [...tables, ...functions]) await client.query(grant);
      await client.query('SET LOCAL ROLE ship11_runtime_probe');
      const context = { query: (text: string, values?: unknown[]) => client.query(text, values) } as unknown as TransactionContext;
      expect(await app.running.app.get(ClientDeviceRepository).purgeExpired(context, 1000)).toBeGreaterThanOrEqual(1);
      await expect(client.query('DELETE FROM app.client_device_challenges')).rejects.toThrow('permission denied');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});
