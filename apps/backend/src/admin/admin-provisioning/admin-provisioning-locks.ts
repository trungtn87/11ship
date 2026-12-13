import { AdminLimiterKey } from '../../platform/config/admin-auth-config';
import { deriveLockKey } from '../../platform/shared/lock-key';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { PHONE_LOCK_DOMAIN, PHONE_LOCK_LIMITER_KIND } from './admin-provisioning-constants';

export async function setBusinessLockTimeout(context: TransactionContext, businessLockTimeoutMs: number): Promise<void> {
  if (!Number.isSafeInteger(businessLockTimeoutMs) || businessLockTimeoutMs < 1) {
    throw new RangeError('businessLockTimeoutMs must be a positive integer');
  }
  await context.query("SELECT set_config('lock_timeout', $1, true)", [`${businessLockTimeoutMs}ms`]);
}

export function phoneLockKey(limiterKey: AdminLimiterKey, phoneNormalized: string): readonly [number, number] {
  return deriveLockKey(PHONE_LOCK_DOMAIN, [limiterKey.bucketKey(PHONE_LOCK_LIMITER_KIND, phoneNormalized)]);
}

export async function lockPhone(context: TransactionContext, limiterKey: AdminLimiterKey, phoneNormalized: string): Promise<void> {
  const [first, second] = phoneLockKey(limiterKey, phoneNormalized);
  await context.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [first, second]);
}
