import { createHash, randomInt } from 'node:crypto';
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

export const LOGIN_PLACE_TTL_SECONDS = 120;

const LOGIN_PLACE_OWNER_LIMIT = 2_147_483_647;

export type LoginAttemptOutcome = 'FAILURE' | 'SUCCESS' | 'ABORTED';

export interface LoginPlace {
  readonly key: string;
  readonly owner: number;
}

export interface LoginAttempt {
  readonly phoneKey: string;
  readonly ipKey: string | undefined;
  readonly places: readonly LoginPlace[];
}

export function loginLockSeconds(rule: LoginFailureRule, round: number): number {
  return Math.min(rule.maxLockSeconds, rule.baseLockSeconds * 2 ** Math.min(Math.max(round, 1) - 1, 20));
}

export function loginPlaceKey(bucketKey: string, place: number): string {
  return createHash('sha256').update(`${bucketKey}:place:${place}`).digest('hex');
}

export function loginFailureSlotKey(bucketKey: string, slot: number): string {
  return createHash('sha256').update(`${bucketKey}:slot:${slot}`).digest('hex');
}

interface BucketRow {
  readonly failures: number;
  readonly lock_rounds: number;
  readonly window_age: number;
  readonly locked: boolean;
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

  async admit(phoneNormalized: string, clientIp: string | undefined): Promise<LoginAttempt> {
    const phoneKey = this.#key(LOGIN_PHONE_FAILURE_RULE, phoneNormalized);
    const ipKey = clientIp === undefined ? undefined : this.#key(LOGIN_IP_FAILURE_RULE, clientIp);
    const places = await this.transactions.withTransaction(async (context) => {
      const phone = await this.#lockRow(context, phoneKey);
      const ip = ipKey === undefined ? undefined : await this.#lockRow(context, ipKey);
      if (phone.locked || ip?.locked === true) {
        return undefined;
      }
      const phoneConfirmed = phone.window_age >= LOGIN_PHONE_FAILURE_RULE.windowSeconds ? 0 : phone.failures;
      const phonePlaces = await this.#heldPlaces(context, phoneKey, LOGIN_PHONE_FAILURE_RULE);
      if (phoneConfirmed + phonePlaces.size >= LOGIN_PHONE_FAILURE_RULE.threshold) {
        return undefined;
      }
      let ipPlaces: ReadonlySet<string> | undefined;
      if (ipKey !== undefined) {
        const ipConfirmed = await this.#recentIpFailures(context, ipKey);
        ipPlaces = await this.#heldPlaces(context, ipKey, LOGIN_IP_FAILURE_RULE);
        if (ipConfirmed + ipPlaces.size >= LOGIN_IP_FAILURE_RULE.threshold) {
          return undefined;
        }
      }
      const taken = [await this.#takePlace(context, phoneKey, LOGIN_PHONE_FAILURE_RULE, phonePlaces)];
      if (ipKey !== undefined && ipPlaces !== undefined) {
        taken.push(await this.#takePlace(context, ipKey, LOGIN_IP_FAILURE_RULE, ipPlaces));
      }
      return taken;
    });
    if (places === undefined) throw new AppError('LOGIN_RATE_LIMITED');
    return { phoneKey, ipKey, places };
  }

  async settle(attempt: LoginAttempt, outcome: LoginAttemptOutcome): Promise<boolean> {
    return this.transactions.withTransaction(async (context) => {
      const phone = await this.#lockRow(context, attempt.phoneKey);
      const ip = attempt.ipKey === undefined ? undefined : await this.#lockRow(context, attempt.ipKey);
      let held = true;
      for (const place of attempt.places) {
        held = (await this.#releasePlace(context, place)) && held;
      }
      if (outcome === 'SUCCESS') {
        if (held && !phone.locked) {
          await context.query('DELETE FROM app.client_login_failures WHERE bucket_key = $1', [attempt.phoneKey]);
        }
        return held;
      }
      if (outcome !== 'FAILURE') {
        return held;
      }
      if (!phone.locked) {
        await this.#phoneFailure(context, attempt.phoneKey, phone);
      }
      if (attempt.ipKey !== undefined && ip !== undefined && !ip.locked) {
        await this.#ipFailure(context, attempt.ipKey, ip);
      }
      await context.query(
        `DELETE FROM app.client_login_failures
          WHERE bucket_key IN (
            SELECT bucket_key FROM app.client_login_failures
             WHERE updated_at < clock_timestamp() - interval '2 days'
               AND (locked_until IS NULL OR locked_until < clock_timestamp())
             ORDER BY updated_at LIMIT 100
               FOR UPDATE SKIP LOCKED
          )`,
      );
      return held;
    });
  }

  async #phoneFailure(context: TransactionContext, key: string, row: BucketRow): Promise<void> {
    const rule = LOGIN_PHONE_FAILURE_RULE;
    const fresh = row.window_age >= rule.windowSeconds;
    const failures = (fresh ? 0 : row.failures) + 1;
    const rounds = fresh ? 0 : row.lock_rounds;
    const lockRound = failures >= rule.threshold ? rounds + 1 : undefined;
    await context.query(
      `UPDATE app.client_login_failures
          SET failures = $2::int, lock_rounds = $3::int,
              window_started_at = CASE WHEN $4::boolean THEN clock_timestamp() ELSE window_started_at END,
              locked_until = CASE WHEN $5::double precision IS NULL THEN locked_until
                ELSE clock_timestamp() + make_interval(secs => $5::double precision) END,
              updated_at = clock_timestamp()
        WHERE bucket_key = $1`,
      [key, lockRound === undefined ? failures : 0, lockRound ?? rounds, fresh, lockRound === undefined ? null : loginLockSeconds(rule, lockRound)],
    );
  }

  async #ipFailure(context: TransactionContext, key: string, row: BucketRow): Promise<void> {
    const rule = LOGIN_IP_FAILURE_RULE;
    const position = (row.failures + 1) % rule.threshold;
    await context.query(
      `INSERT INTO app.client_login_failures (bucket_key, failures, lock_rounds, window_started_at, locked_until, updated_at)
       VALUES ($1, 0, 0, clock_timestamp(), NULL, clock_timestamp())
       ON CONFLICT (bucket_key) DO UPDATE SET window_started_at = clock_timestamp(), updated_at = clock_timestamp()`,
      [loginFailureSlotKey(key, position)],
    );
    const oldest = await context.query<{ recent: boolean }>(
      `SELECT window_started_at > clock_timestamp() - make_interval(secs => $2::double precision) AS recent
         FROM app.client_login_failures WHERE bucket_key = $1`,
      [loginFailureSlotKey(key, (position + 1) % rule.threshold), rule.windowSeconds],
    );
    if (oldest.rows[0]?.recent !== true) {
      await context.query('UPDATE app.client_login_failures SET failures = $2::int, updated_at = clock_timestamp() WHERE bucket_key = $1', [key, position]);
      return;
    }
    const round = row.lock_rounds + 1;
    await context.query(
      `UPDATE app.client_login_failures
          SET failures = 0, lock_rounds = $2::int,
              locked_until = clock_timestamp() + make_interval(secs => $3::double precision), updated_at = clock_timestamp()
        WHERE bucket_key = $1`,
      [key, round, loginLockSeconds(rule, round)],
    );
    await context.query('DELETE FROM app.client_login_failures WHERE bucket_key = ANY($1::varchar[])', [this.#slotKeys(key)]);
  }

  async #recentIpFailures(context: TransactionContext, key: string): Promise<number> {
    const result = await context.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.client_login_failures
        WHERE bucket_key = ANY($1::varchar[]) AND window_started_at > clock_timestamp() - make_interval(secs => $2::double precision)`,
      [this.#slotKeys(key), LOGIN_IP_FAILURE_RULE.windowSeconds],
    );
    return result.rows[0]?.n ?? 0;
  }

  async #lockRow(context: TransactionContext, key: string): Promise<BucketRow> {
    for (let tries = 0; tries < 3; tries += 1) {
      await context.query(
        `INSERT INTO app.client_login_failures (bucket_key, failures, lock_rounds, window_started_at, locked_until, updated_at)
         VALUES ($1, 0, 0, clock_timestamp(), NULL, clock_timestamp())
         ON CONFLICT (bucket_key) DO NOTHING`,
        [key],
      );
      const result = await context.query<BucketRow>(
        `SELECT failures, lock_rounds,
                extract(epoch FROM clock_timestamp() - window_started_at)::float8 AS window_age,
                (locked_until IS NOT NULL AND locked_until > clock_timestamp()) AS locked
           FROM app.client_login_failures WHERE bucket_key = $1 FOR UPDATE`,
        [key],
      );
      const row = result.rows[0];
      if (row !== undefined) {
        return { ...row, window_age: Number(row.window_age) };
      }
    }
    throw new Error('login failure bucket missing');
  }

  async #heldPlaces(context: TransactionContext, bucketKey: string, rule: LoginFailureRule): Promise<ReadonlySet<string>> {
    const result = await context.query<{ bucket_key: string }>(
      `SELECT bucket_key FROM app.client_login_failures
        WHERE bucket_key = ANY($1::varchar[]) AND failures > 0 AND window_started_at > clock_timestamp() - make_interval(secs => $2::double precision)`,
      [this.#placeKeys(bucketKey, rule), LOGIN_PLACE_TTL_SECONDS],
    );
    return new Set(result.rows.map((row) => row.bucket_key));
  }

  async #takePlace(context: TransactionContext, bucketKey: string, rule: LoginFailureRule, held: ReadonlySet<string>): Promise<LoginPlace> {
    const key = this.#placeKeys(bucketKey, rule).find((candidate) => !held.has(candidate));
    if (key === undefined) {
      throw new Error('login place missing');
    }
    const owner = randomInt(1, LOGIN_PLACE_OWNER_LIMIT);
    await context.query(
      `INSERT INTO app.client_login_failures (bucket_key, failures, lock_rounds, window_started_at, locked_until, updated_at)
       VALUES ($1, $2::int, 0, clock_timestamp(), NULL, clock_timestamp())
       ON CONFLICT (bucket_key) DO UPDATE SET failures = $2::int, window_started_at = clock_timestamp(), updated_at = clock_timestamp()`,
      [key, owner],
    );
    return { key, owner };
  }

  async #releasePlace(context: TransactionContext, place: LoginPlace): Promise<boolean> {
    const result = await context.query<{ live: boolean }>(
      `UPDATE app.client_login_failures SET failures = 0, updated_at = clock_timestamp()
        WHERE bucket_key = $1 AND failures = $2::int
        RETURNING window_started_at > clock_timestamp() - make_interval(secs => $3::double precision) AS live`,
      [place.key, place.owner, LOGIN_PLACE_TTL_SECONDS],
    );
    return result.rows[0]?.live === true;
  }

  #placeKeys(bucketKey: string, rule: LoginFailureRule): string[] {
    return Array.from({ length: rule.threshold }, (_, place) => loginPlaceKey(bucketKey, place));
  }

  #slotKeys(key: string): string[] {
    return Array.from({ length: LOGIN_IP_FAILURE_RULE.threshold }, (_, slot) => loginFailureSlotKey(key, slot));
  }

  #key(rule: LoginFailureRule, subject: string): string {
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([rule.domain, subject]));
  }
}
