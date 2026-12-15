import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { describeStartupFailure } from '../../platform/config/startup-failure';
import { JsonLogger } from '../../platform/logging/json-logger';
import { TransactionClient, TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminLimitConfigRepository } from './admin-limit-config-repository';
import { AdminLimitConfigService } from './admin-limit-config-service';
import { AdminLimitConfigVerifier } from './admin-limit-config-verifier';

const STORED = { limiter_key_id: 'k1', key_check: 'check-1' };
const limiter = { keyId: 'k1', key: { keyCheck: () => 'check-1' } };

function dbError(code: string): Error {
  return Object.assign(new Error('db failure'), { code });
}

interface Attempt {
  readonly connect?: Error;
  readonly read?: Error;
  readonly row?: typeof STORED;
}

function setup(attempts: readonly Attempt[]) {
  let calls = 0;
  const lines: string[] = [];
  const transactions = new TransactionManager(
    {
      acquire: async (): Promise<TransactionClient> => {
        const attempt = attempts[Math.min(calls, attempts.length - 1)] as Attempt;
        calls += 1;
        if (attempt.connect !== undefined) {
          throw attempt.connect;
        }
        return {
          query: async (text) => {
            if (text.startsWith('SELECT limiter_key_id')) {
              if (attempt.read !== undefined) {
                throw attempt.read;
              }
              return { rows: attempt.row === undefined ? [] : [attempt.row], rowCount: 1 };
            }
            return { rows: [], rowCount: 0, ...(text === 'COMMIT' ? { command: 'COMMIT' } : {}) };
          },
          release: () => undefined,
          onError: () => () => undefined,
        };
      },
    },
    { timeoutMs: 5_000, idleInTransactionTimeoutMs: 5_000 },
  );
  const verifier = new AdminLimitConfigVerifier(
    new AdminLimitConfigService(transactions, new AdminLimitConfigRepository()),
    { limiter } as unknown as AdminAuthConfig,
    new JsonLogger((line) => lines.push(line)),
  );
  let failure: unknown;
  let done = false;
  const run = verifier.onApplicationBootstrap().then(
    () => {
      done = true;
    },
    (error: unknown) => {
      done = true;
      failure = error;
    },
  );
  return { run, lines, calls: () => calls, done: () => done, failure: () => failure };
}

describe('AdminLimitConfigVerifier startup', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['ECONNREFUSED', { connect: dbError('ECONNREFUSED') }],
    ['ECONNRESET', { connect: dbError('ECONNRESET') }],
    ['ETIMEDOUT', { connect: dbError('ETIMEDOUT') }],
    ['ENOTFOUND', { connect: dbError('ENOTFOUND') }],
    ['server starting up', { connect: dbError('57P03') }],
    ['too many connections', { connect: dbError('53300') }],
    ['pool connect timeout', { connect: new Error('timeout exceeded when trying to connect') }],
    ['client connect timeout', { connect: new Error('Connection terminated due to connection timeout') }],
    ['socket closed while connecting', { connect: new Error('Connection terminated unexpectedly') }],
    ['reset during the check', { read: dbError('ECONNRESET') }],
    ['query read timeout', { read: new Error('Query read timeout') }],
  ] as ReadonlyArray<readonly [string, Attempt]>)('retries while the database is not ready (%s) and then starts', async (_label, attempt) => {
    const state = setup([attempt, attempt, { row: STORED }]);
    await jest.advanceTimersByTimeAsync(3_000);
    await state.run;
    expect(state.calls()).toBe(3);
    expect(state.failure()).toBeUndefined();
    expect(state.lines.filter((line) => line.includes('startup_database_unavailable'))).toHaveLength(2);
  });

  it('gives up after a few minutes on a lasting transient error and names it', async () => {
    const state = setup([{ connect: dbError('ECONNREFUSED') }]);
    await jest.advanceTimersByTimeAsync(240_000);
    expect(state.done()).toBe(false);
    await jest.advanceTimersByTimeAsync(60_000);
    await state.run;
    expect(state.failure()).not.toBeInstanceOf(StartupConfigError);
    expect(describeStartupFailure(state.failure())).toBe('Startup failed: database unavailable (ECONNREFUSED).');
    expect(state.calls()).toBeGreaterThan(5);
    expect(state.calls()).toBeLessThan(20);
  });

  it.each([
    ['28P01', 'Check the DATABASE_URL user and password.'],
    ['28000', 'Check the DATABASE_URL user and password.'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'Check DB_SSL_CA_FILE and the server certificate.'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'Check DB_SSL_CA_FILE and the server certificate.'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'Check DB_SSL_CA_FILE and the server certificate.'],
    ['3D000', 'Check the database configuration.'],
  ])('exits at once when the connection is refused for %s', async (code, hint) => {
    const state = setup([{ connect: dbError(code) }]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(state.lines).toHaveLength(0);
    expect(describeStartupFailure(state.failure())).toBe(`Startup failed: database connection failed (${code}). ${hint}`);
  });

  it('exits at once on a connection error it cannot identify', async () => {
    const state = setup([{ connect: new Error('The server does not support SSL connections') }]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(describeStartupFailure(state.failure())).toBe('Startup failed: database connection failed (ACQUIRE_FAILED). Check the database configuration.');
  });

  it.each([
    ['MISSING', {}],
    ['MISMATCH', { row: { limiter_key_id: 'k1', key_check: 'other' } }],
  ] as ReadonlyArray<readonly [string, Attempt]>)('exits at once on a %s limiter configuration', async (_label, attempt) => {
    const state = setup([attempt]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(state.failure()).toBeInstanceOf(StartupConfigError);
    expect(describeStartupFailure(state.failure())).toContain('ADMIN_RATE_LIMIT_HMAC_KEY');
  });

  it.each(['42P01', '42501'])('exits at once on a schema or permission error (%s)', async (code) => {
    const state = setup([{ read: dbError(code) }]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(describeStartupFailure(state.failure())).toBe(`Startup failed (${code}).`);
  });
});
