import { UniqueRecovery } from '../../platform/transaction/transaction-context';

// One bank transaction has ONE owner in the system (app.wallet_bank_transaction_claims). The claim function raises a unique violation whose message starts with this
// fixed code when the identity already belongs to another wallet owner (a Shipper record against a shop top-up or payout, and the reverse). That violation carries no
// constraint name, so it is recovered by its message, and read everywhere as "already recorded": a valid duplicate, never an internal error.
export const BANK_CLAIM_CONFLICT_MESSAGE = 'BANK_TRANSACTION_ALREADY_CLAIMED';

/** The statement option that turns the two unique conflicts of a bank record insert (its own registry key, or the shared claim) into "zero rows" without aborting the transaction. */
export const BANK_RECORD_RECOVERY: UniqueRecovery = { recoverUniqueConstraint: 'business_bank_receipts_pkey', recoverUniqueMessage: BANK_CLAIM_CONFLICT_MESSAGE };

/** True for the unique violation the shared claim raises (SQLSTATE 23505 and the fixed message). */
export function isBankClaimConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === '23505' && typeof message === 'string' && message.startsWith(BANK_CLAIM_CONFLICT_MESSAGE);
}
