import { UniqueRecovery } from '../../platform/transaction/transaction-context';

export const BANK_CLAIM_CONFLICT_MESSAGE = 'BANK_TRANSACTION_ALREADY_CLAIMED';

export const BANK_RECORD_RECOVERY: UniqueRecovery = { recoverUniqueConstraint: 'business_bank_receipts_pkey', recoverUniqueMessage: BANK_CLAIM_CONFLICT_MESSAGE };

export function isBankClaimConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === '23505' && typeof message === 'string' && message.startsWith(BANK_CLAIM_CONFLICT_MESSAGE);
}
