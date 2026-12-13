import { Inject, Injectable } from '@nestjs/common';
import { requireAuthConfig } from '../auth/auth-config.provider';
import { AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AccountDeletionQuota, DEFAULT_ACCOUNT_DELETION_CONFIG } from '../../platform/config/account-deletion-config';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

@Injectable()
export class AccountDeletionLimiter {
  constructor(
    private readonly transactions: TransactionManager,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async reserve(clientIdentity: string, phoneNormalized: string): Promise<void> {
    const quotas = this.config.accountDeletion ?? DEFAULT_ACCOUNT_DELETION_CONFIG;
    const ipKey = this.#key('ip', clientIdentity);
    const phoneKey = this.#key('phone', phoneNormalized);
    const allowed = await this.transactions.withTransaction(async (context) => {
      const byIp = await bump(context, ipKey, quotas.ip);
      const byPhone = await bump(context, phoneKey, quotas.phone);
      return byIp <= quotas.ip.limit && byPhone <= quotas.phone.limit;
    });
    if (!allowed) {
      throw new AppError('ACCOUNT_DELETE_RATE_LIMITED');
    }
  }

  #key(kind: 'ip' | 'phone', value: string): string {
    return requireAuthConfig(this.config).otpHmacKey.hmacSha256Hex(JSON.stringify(['11ship.account-delete.v1', kind, value]));
  }
}

async function bump(context: TransactionContext, bucketKey: string, quota: AccountDeletionQuota): Promise<number> {
  const result = await context.query<{ attempts: number }>(
    `INSERT INTO app.account_delete_limits AS l (bucket_key, window_started_at, attempts)
     VALUES ($1, clock_timestamp(), 1)
     ON CONFLICT (bucket_key) DO UPDATE SET
       attempts = CASE WHEN l.window_started_at + make_interval(secs => $2::int) <= EXCLUDED.window_started_at
         THEN 1 ELSE LEAST(l.attempts + 1, $3::int + 1) END,
       window_started_at = CASE WHEN l.window_started_at + make_interval(secs => $2::int) <= EXCLUDED.window_started_at
         THEN EXCLUDED.window_started_at ELSE l.window_started_at END
     RETURNING attempts`,
    [bucketKey, quota.windowSeconds, quota.limit],
  );
  return result.rows[0]?.attempts ?? quota.limit + 1;
}
