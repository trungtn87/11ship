import { describe, expect, it, jest } from '@jest/globals';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WithdrawalMoneyService } from './withdrawal-money-service';
import { WithdrawalRepository, WithdrawalRow } from './withdrawal-repository';

const withdrawal = {
  walletId: 'wallet',
  withdrawalId: 'withdrawal',
  holdId: 'hold',
  amountVnd: 30_000n,
} as WithdrawalRow;

describe('Withdrawal debit consistency guards', () => {
  it.each([
    { name: 'a resolved hold', status: 'RELEASED', holdAmount: '30000', error: 'Withdrawal hold is missing or not active' },
    { name: 'a mismatched hold', status: 'ACTIVE', holdAmount: '30001', error: 'Withdrawal hold is missing or not active' },
    { name: 'a wallet balance that differs from its ledger', status: 'ACTIVE', holdAmount: '30000', error: 'Wallet balance differs from its ledger' },
  ])('refuses to debit $name before any financial write', async ({ status, holdAmount, error }) => {
    const query = jest.fn<(...args: Parameters<TransactionContext['query']>) => Promise<{ rows: object[]; rowCount: number }>>()
      .mockResolvedValueOnce({ rows: [{ wallet_id: 'wallet', balance_vnd: '80000', held_vnd: '30000', version: '7' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ hold_id: 'hold', amount_vnd: holdAmount, status, version: '1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ sequence_no: '5', balance_after_vnd: '79999' }], rowCount: 1 });
    const context = { isActive: true, query: query as TransactionContext['query'] };
    const service = new WithdrawalMoneyService({} as WithdrawalRepository);

    await expect(service.capture(context, withdrawal)).rejects.toThrow(new TechnicalError('internal', error));
    expect(query.mock.calls.every(([sql]) => /^SELECT\b/i.test(sql))).toBe(true);
  });
});
