import { describe, expect, it, jest } from '@jest/globals';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionHoldService } from './commission-hold-service';
import { WalletRepository } from './wallet-repository';
import { WalletHoldRow } from './wallet-types';

const activeHold: WalletHoldRow = {
  holdId: 'hold',
  walletId: 'wallet',
  purpose: 'COMMISSION',
  amountVnd: 1_253n,
  status: 'ACTIVE',
  commissionAssignmentId: 'assignment',
  withdrawalId: null,
  version: 1n,
  createdAtMs: 1000,
  resolvedAtMs: null,
};

function fixture() {
  const query = jest.fn<(...args: Parameters<TransactionContext['query']>) => Promise<{ rows: object[]; rowCount: number }>>();
  const context = { query: query as TransactionContext['query'], isActive: true };
  const findHoldBySource = jest.fn<WalletRepository['findHoldBySource']>();
  const service = new CommissionHoldService({ findHoldBySource } as unknown as WalletRepository);
  return { query, context, findHoldBySource, service };
}

describe('Commission amount at settlement', () => {
  it('debits the assignment hold exactly and preserves funds held for other assignments', async () => {
    const { query, context, findHoldBySource, service } = fixture();
    const captured: WalletHoldRow = { ...activeHold, status: 'CAPTURED', version: 2n, resolvedAtMs: 2000 };
    findHoldBySource.mockResolvedValueOnce(activeHold).mockResolvedValueOnce(captured);
    query.mockResolvedValue({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ hold_id: 'hold' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ wallet_id: 'wallet', balance_vnd: '10000', held_vnd: '3253', version: '4' }], rowCount: 1 });

    await expect(service.captureCommission(context, 'assignment')).resolves.toEqual({ kind: 'done', hold: captured });

    const ledgerEntries = query.mock.calls.filter(([sql]) => /INSERT INTO app\.wallet_ledger_entries/i.test(sql));
    expect(ledgerEntries).toEqual([
      [expect.stringContaining("'COMMISSION_DEBIT', -$3::bigint"), [expect.any(String), 'wallet', '1253', '8747', 'assignment']],
    ]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE app.driver_wallets'), ['wallet', '-1253', '-1253', '4']);
  });

  it.each([
    { status: 'RELEASED', kind: 'already' },
    { status: 'CAPTURED', kind: 'conflict' },
  ] as const)('does not move money when asked to release a $status hold', async ({ status, kind }) => {
    const { query, context, findHoldBySource, service } = fixture();
    findHoldBySource.mockResolvedValue({ ...activeHold, status, version: 2n, resolvedAtMs: 2000 });
    query.mockResolvedValue({ rows: [{ hold_id: 'hold' }], rowCount: 1 });

    await expect(service.releaseCommission(context, 'assignment')).resolves.toMatchObject({ kind });
    expect(query.mock.calls).toEqual([[expect.stringMatching(/^SELECT\b.*\bFOR UPDATE$/i), ['assignment']]]);
  });
});

describe('Commission-free assignments (SHIPPER_FREE_UNTIL): no hold, nothing written', () => {
  it('capture and release of a commission-0 assignment without a hold answer "free" and write nothing', async () => {
    for (const settle of ['captureCommission', 'releaseCommission'] as const) {
      const { query, context, findHoldBySource, service } = fixture();
      findHoldBySource.mockResolvedValue(undefined);
      query.mockResolvedValue({ rows: [{ commission_vnd: '0' }], rowCount: 1 });

      await expect(service[settle](context, 'assignment')).resolves.toEqual({ kind: 'free' });
      const writes = query.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE)/i.test(sql));
      expect(writes).toEqual([]);
    }
  });

  it('regression: an assignment with a positive commission and no hold is still a conflict, never "free"', async () => {
    const { query, context, findHoldBySource, service } = fixture();
    findHoldBySource.mockResolvedValue(undefined);
    query.mockResolvedValue({ rows: [{ commission_vnd: '1000' }], rowCount: 1 });

    await expect(service.captureCommission(context, 'assignment')).resolves.toEqual({ kind: 'conflict' });
    await expect(service.releaseCommission(context, 'assignment')).resolves.toEqual({ kind: 'conflict' });
  });
});
