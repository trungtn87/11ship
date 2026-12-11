import { Inject, Injectable } from '@nestjs/common';
import { AUTH_CONFIG } from '../auth/auth-config.provider';
import { AuthConfig } from '../../platform/config/auth-config';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

export interface LoginFailureRule {
  readonly domain: string;
  readonly threshold: number;
  readonly windowSeconds: number;
  readonly baseLockSeconds: number;
  readonly maxLockSeconds: number;
}

export const LOGIN_PHONE_FAILURE_RULE: LoginFailureRule = Object.freeze({
  domain: '11ship.client-login.phone-failures.v1',
  threshold: 5,
  windowSeconds: 86_400,
  baseLockSeconds: 900,
  maxLockSeconds: 14_400,
});

export const LOGIN_IP_FAILURE_RULE: LoginFailureRule = Object.freeze({
  domain: '11ship.client-login.ip-failures.v1',
  threshold: 30,
  windowSeconds: 900,
  baseLockSeconds: 900,
  maxLockSeconds: 900,
});

export function loginLockSeconds(rule: LoginFailureRule, round: number): number {
  return Math.min(rule.maxLockSeconds, rule.baseLockSeconds * 2 ** Math.min(Math.max(round, 1) - 1, 20));
}

interface FailureBucket {
  readonly key: string;
  readonly rule: LoginFailureRule;
}

@Injectable()
export class ClientLoginLimiter {
  constructor(private readonly transactions: TransactionManager, @Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  async reserve(phoneNormalized: string): Promise<void> {
    const bucket = this.config.otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.client-login.v1', phoneNormalized]));
    const allowed = await this.transactions.withTransaction(async (context) => {
      const result = await context.query<{ attempts: number }>(
        `INSERT INTO app.client_login_limits AS l (bucket_key, window_started_at, attempts)
         VALUES ($1, clock_timestamp(), 1)
         ON CONFLICT (bucket_key) DO UPDATE SET
           attempts = CASE WHEN l.window_started_at + interval '1 minute' <= EXCLUDED.window_started_at
             THEN 1 ELSE LEAST(l.attempts + 1, 31) END,
           window_started_at = CASE WHEN l.window_started_at + interval '1 minute' <= EXCLUDED.window_started_at
             THEN EXCLUDED.window_started_at ELSE l.window_started_at END
         RETURNING attempts`, [bucket],
      );
      return (result.rows[0]?.attempts ?? 31) <= 30;
    });
    if (!allowed) throw new AppError('LOGIN_RATE_LIMITED');
  }

  async assertNotLocked(phoneNormalized: string, clientIp: string | undefined): Promise<void> {
    const keys = this.#buckets(phoneNormalized, clientIp).map((bucket) => bucket.key);
    const locked = await this.transactions.withTransaction(async (context) => {
      const result = await context.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM app.client_login_failures
          WHERE bucket_key = ANY($1::varchar[]) AND locked_until IS NOT NULL AND locked_until > clock_timestamp()`,
        [keys],
      );
      return Number(result.rows[0]?.n ?? '0') > 0;
    });
    if (locked) throw new AppError('LOGIN_RATE_LIMITED');
  }

  async recordFailure(phoneNormalized: string, clientIp: string | undefined): Promise<void> {
    await this.transactions.withTransaction(async (context) => {
      for (const bucket of this.#buckets(phoneNormalized, clientIp)) {
        await this.#bump(context, bucket);
      }
      await context.query(
        `DELETE FROM app.client_login_failures
          WHERE bucket_key IN (
            SELECT bucket_key FROM app.client_login_failures
             WHERE updated_at < clock_timestamp() - interval '2 days'
               AND (locked_until IS NULL OR locked_until < clock_timestamp())
             ORDER BY updated_at LIMIT 100
          )`,
      );
    });
  }

  async clearFailures(phoneNormalized: string): Promise<void> {
    const key = this.#key(LOGIN_PHONE_FAILURE_RULE, phoneNormalized);
    await this.transactions.withTransaction((context) =>
      context.query('DELETE FROM app.client_login_failures WHERE bucket_key = $1', [key]),
    );
  }

  async #bump(context: TransactionContext, bucket: FailureBucket): Promise<void> {
    await context.query(
      `INSERT INTO app.client_login_failures (bucket_key, failures, lock_rounds, window_started_at, locked_until, updated_at)
       VALUES ($1, 0, 0, clock_timestamp(), NULL, clock_timestamp())
       ON CONFLICT (bucket_key) DO NOTHING`,
      [bucket.key],
    );
    const result = await context.query<{ failures: number; lock_rounds: number; window_age: number; locked: boolean }>(
      `SELECT failures, lock_rounds, extract(epoch FROM clock_timestamp() - window_started_at)::float8 AS window_age,
              (locked_until IS NOT NULL AND locked_until > clock_timestamp()) AS locked
         FROM app.client_login_failures WHERE bucket_key = $1 FOR UPDATE`,
      [bucket.key],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return;
    }
    const fresh = !row.locked && Number(row.window_age) >= bucket.rule.windowSeconds;
    const failures = (fresh ? 0 : row.failures) + 1;
    const rounds = fresh ? 0 : row.lock_rounds;
    if (failures >= bucket.rule.threshold) {
      const round = rounds + 1;
      await context.query(
        `UPDATE app.client_login_failures
            SET failures = 0, lock_rounds = $2::int,
                window_started_at = CASE WHEN $4::boolean THEN clock_timestamp() ELSE window_started_at END,
                locked_until = clock_timestamp() + make_interval(secs => $3::double precision), updated_at = clock_timestamp()
          WHERE bucket_key = $1`,
        [bucket.key, round, loginLockSeconds(bucket.rule, round), fresh],
      );
      return;
    }
    await context.query(
      `UPDATE app.client_login_failures
          SET failures = $2::int, lock_rounds = $3::int,
              window_started_at = CASE WHEN $4::boolean THEN clock_timestamp() ELSE window_started_at END,
              updated_at = clock_timestamp()
        WHERE bucket_key = $1`,
      [bucket.key, failures, rounds, fresh],
    );
  }

  #buckets(phoneNormalized: string, clientIp: string | undefined): FailureBucket[] {
    const buckets: FailureBucket[] = [{ key: this.#key(LOGIN_PHONE_FAILURE_RULE, phoneNormalized), rule: LOGIN_PHONE_FAILURE_RULE }];
    if (clientIp !== undefined) {
      buckets.push({ key: this.#key(LOGIN_IP_FAILURE_RULE, clientIp), rule: LOGIN_IP_FAILURE_RULE });
    }
    return buckets;
  }

  #key(rule: LoginFailureRule, subject: string): string {
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([rule.domain, subject]));
  }
}
