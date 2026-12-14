import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { describeStartupFailure } from '../../platform/config/startup-failure';
import { JsonLogger } from '../../platform/logging/json-logger';
import { TransactionError } from '../../platform/transaction/transaction-error';
import { AdminLimitConfigService, LimitConfigState } from './admin-limit-config-service';
import { AdminLimitConfigVerifier } from './admin-limit-config-verifier';

function dbError(code: string): Error {
  return Object.assign(new Error('db failure'), { code });
}

function setup(outcomes: ReadonlyArray<LimitConfigState | Error>) {
  let calls = 0;
  const lines: string[] = [];
  const service = {
    check: async (): Promise<LimitConfigState> => {
      const outcome = outcomes[Math.min(calls, outcomes.length - 1)] as LimitConfigState | Error;
      calls += 1;
      if (outcome instanceof Error) {
        throw outcome;
      }
      return outcome;
    },
  } as unknown as AdminLimitConfigService;
  const verifier = new AdminLimitConfigVerifier(service, { limiter: {} } as AdminAuthConfig, new JsonLogger((line) => lines.push(line)));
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
    ['connection not available', new TransactionError('ACQUIRE_FAILED')],
    ['connection lost', new TransactionError('CONNECTION_LOST', '57P01')],
    ['server still starting', dbError('57P03')],
    ['connection refused', dbError('ECONNREFUSED')],
    ['query timeout', new Error('Query read timeout')],
    ['commit outcome unknown', new AppError('TRANSACTION_OUTCOME_UNKNOWN')],
  ])('retries while the database is unavailable (%s) and then starts', async (_label, error) => {
    const state = setup([error, error, 'MATCHES']);
    await jest.advanceTimersByTimeAsync(3_000);
    await state.run;
    expect(state.calls()).toBe(3);
    expect(state.failure()).toBeUndefined();
    expect(state.lines.filter((line) => line.includes('startup_database_unavailable'))).toHaveLength(2);
  });

  it('gives up after a few minutes and names the database as the cause, not the limiter variables', async () => {
    const state = setup([new TransactionError('ACQUIRE_FAILED')]);
    await jest.advanceTimersByTimeAsync(240_000);
    expect(state.done()).toBe(false);
    await jest.advanceTimersByTimeAsync(60_000);
    await state.run;
    expect(state.failure()).not.toBeInstanceOf(StartupConfigError);
    const message = describeStartupFailure(state.failure());
    expect(message).toBe('Startup failed: database unavailable (ACQUIRE_FAILED).');
    expect(state.calls()).toBeGreaterThan(5);
    expect(state.calls()).toBeLessThan(20);
  });

  it.each(['MISMATCH', 'MISSING'] as const)('exits at once on a %s limiter configuration', async (result) => {
    const state = setup([result]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(state.failure()).toBeInstanceOf(StartupConfigError);
    expect(describeStartupFailure(state.failure())).toContain('ADMIN_RATE_LIMIT_HMAC_KEY');
  });

  it.each(['42P01', '42501'])('exits at once on a schema or permission error (%s)', async (code) => {
    const state = setup([dbError(code)]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(describeStartupFailure(state.failure())).toBe(`Startup failed (${code}).`);
  });

  it('exits at once on an error that does not come from the database', async () => {
    const state = setup([new TypeError('broken')]);
    await state.run;
    expect(state.calls()).toBe(1);
    expect(state.failure()).toBeInstanceOf(TypeError);
  });
});
