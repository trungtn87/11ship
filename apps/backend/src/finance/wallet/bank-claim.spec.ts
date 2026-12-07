import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopWalletRepository } from '../shop-wallet/shop-wallet-repository';
import { ShopWithdrawalRepository } from '../shop-wallet/shop-withdrawal-repository';
import { BANK_CLAIM_CONFLICT_MESSAGE, BANK_RECORD_RECOVERY, isBankClaimConflict } from './bank-claim';
import { TopupSettlementRepository } from './topup-settlement-repository';
import { WithdrawalRepository } from './withdrawal-repository';

// One bank transaction, one owner: the claim function raises a unique violation without a constraint name when the identity belongs to the other kind of wallet owner.
// Every path that writes a bank record reads it as a valid duplicate (BANK_TRANSACTION_ALREADY_RECORDED / "bank_record_exists"), never as an internal error.

const claimError = Object.assign(new Error(`${BANK_CLAIM_CONFLICT_MESSAGE}: this bank transaction already belongs to another wallet owner`), { code: '23505' });

type Call = { text: string; options: unknown };
function context(behaviour: () => { rowCount: number } | Error): { context: TransactionContext; calls: Call[] } {
  const calls: Call[] = [];
  const fake = {
    isActive: true,
    query: async (text: string, _values?: unknown, options?: unknown) => {
      calls.push({ text, options });
      const outcome = behaviour();
      if (outcome instanceof Error) {
        throw outcome;
      }
      return { rows: [], rowCount: outcome.rowCount };
    },
  };
  return { context: fake as unknown as TransactionContext, calls };
}

const OUT = { bankRecordId: 'r', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 1n, occurredAtIso: '2026-12-07T00:00:00Z', withdrawalId: 'w' };

describe('The shared bank-transaction claim', () => {
  it('is recognised by its SQLSTATE and its fixed message only', () => {
    expect(isBankClaimConflict(claimError)).toBe(true);
    expect(isBankClaimConflict(Object.assign(new Error('duplicate key value'), { code: '23505' }))).toBe(false);
    expect(isBankClaimConflict(Object.assign(new Error(BANK_CLAIM_CONFLICT_MESSAGE), { code: '23503' }))).toBe(false);
    expect(isBankClaimConflict(undefined)).toBe(false);
    expect(isBankClaimConflict('x')).toBe(false);
  });

  it('Shipper top-up path (Admin confirmation and SePay): the record insert recovers both unique conflicts, and a refused insert is "false"', async () => {
    const { context: ctx, calls } = context(() => ({ rowCount: 0 }));
    const recorded = await new TopupSettlementRepository().insertBankRecord(ctx, { bankRecordId: 'r', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 1n, occurredAtIso: '2026-12-07T00:00:00Z', topupId: 'u' });
    expect(recorded).toBe(false);
    expect(calls[0]?.options).toBe(BANK_RECORD_RECOVERY);
    expect(BANK_RECORD_RECOVERY).toEqual({ recoverUniqueConstraint: 'business_bank_receipts_pkey', recoverUniqueMessage: BANK_CLAIM_CONFLICT_MESSAGE });
  });

  it('Shop top-up path (SePay): the topup insert recovers the claim conflict, so the credit answers "already recorded" and the event is linked, not failed', async () => {
    const { context: ctx, calls } = context(() => ({ rowCount: 0 }));
    const inserted = await new ShopWalletRepository().insertTopup(ctx, { topupId: 'u', walletId: 'w', requestId: 'q', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 1n, receivedAtIso: '2026-12-07T00:00:00Z' });
    expect(inserted).toBe(false);
    expect(calls[0]?.options).toEqual({ recoverUniqueConstraint: 'shop_wallet_topups_identity_uq', recoverUniqueMessage: BANK_CLAIM_CONFLICT_MESSAGE });
  });

  it('Admin payout of a Shipper withdrawal: a claim conflict is BANK_TRANSACTION_ALREADY_RECORDED, any other error is untouched', async () => {
    const claimed = context(() => claimError);
    await expect(new WithdrawalRepository().insertOutgoingRecord(claimed.context, OUT)).rejects.toMatchObject({ code: 'BANK_TRANSACTION_ALREADY_RECORDED' });
    await expect(new WithdrawalRepository().insertOutgoingRecord(claimed.context, OUT)).rejects.toBeInstanceOf(AppError);
    const other = new Error('boom');
    await expect(new WithdrawalRepository().insertOutgoingRecord(context(() => other).context, OUT)).rejects.toBe(other);
    await expect(new WithdrawalRepository().insertOutgoingRecord(context(() => ({ rowCount: 1 })).context, OUT)).resolves.toBe(true);
  });

  it('Admin payout of a shop withdrawal: the same mapping', async () => {
    const input = { payoutId: 'p', withdrawalId: 'w', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 1n, occurredAtIso: '2026-12-07T00:00:00Z' };
    await expect(new ShopWithdrawalRepository().insertPayout(context(() => claimError).context, input)).rejects.toMatchObject({ code: 'BANK_TRANSACTION_ALREADY_RECORDED' });
    await expect(new ShopWithdrawalRepository().insertPayout(context(() => ({ rowCount: 0 })).context, input)).resolves.toBe(false);
  });
});
