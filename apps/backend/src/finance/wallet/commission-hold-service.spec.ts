import { describe, expect, it, jest } from '@jest/globals';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionHoldService } from './commission-hold-service';
import { ShipperPromoService } from './shipper-promo-service';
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

const NOW = Date.UTC(2026, 11, 15, 5, 0, 0);

function fixture(promoVnd = 0n) {
  const query = jest.fn<(...args: Parameters<TransactionContext['query']>) => Promise<{ rows: object[]; rowCount: number }>>();
  const context = { query: query as TransactionContext['query'], isActive: true };
  const findHoldBySource = jest.fn<WalletRepository['findHoldBySource']>();
  const useForCommission = jest.fn<ShipperPromoService['useForCommission']>().mockResolvedValue(promoVnd);
  const service = new CommissionHoldService({ findHoldBySource } as unknown as WalletRepository, { useForCommission } as unknown as ShipperPromoService);
  return { query, context, findHoldBySource, service, useForCommission };
}

describe('Commission amount at settlement', () => {
  it('debits the assignment hold exactly and preserves funds held for other assignments', async () => {
    const { query, context, findHoldBySource, service } = fixture();
    const captured: WalletHoldRow = { ...activeHold, status: 'CAPTURED', version: 2n, resolvedAtMs: 2000 };
    findHoldBySource.mockResolvedValueOnce(activeHold).mockResolvedValueOnce(captured);
    query.mockResolvedValue({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ hold_id: 'hold' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ wallet_id: 'wallet', driver_id: 'driver', balance_vnd: '10000', held_vnd: '3253', version: '4' }], rowCount: 1 });

    await expect(service.captureCommission(context, 'assignment', NOW)).resolves.toEqual({ kind: 'done', hold: captured });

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

      await expect(service[settle](context, 'assignment', NOW)).resolves.toEqual({ kind: 'free' });
      const writes = query.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE)/i.test(sql));
      expect(writes).toEqual([]);
    }
  });

  it('regression: an assignment with a positive commission and no hold is still a conflict, never "free"', async () => {
    const { query, context, findHoldBySource, service } = fixture();
    findHoldBySource.mockResolvedValue(undefined);
    query.mockResolvedValue({ rows: [{ commission_vnd: '1000' }], rowCount: 1 });

    await expect(service.captureCommission(context, 'assignment', NOW)).resolves.toEqual({ kind: 'conflict' });
    await expect(service.releaseCommission(context, 'assignment')).resolves.toEqual({ kind: 'conflict' });
  });
});

describe('Shipper monthly promotion at capture (Owner 2026-12-06): promotion first, the rest from the hold', () => {
  function arrange(promoVnd: bigint) {
    const f = fixture(promoVnd);
    const captured: WalletHoldRow = { ...activeHold, status: 'CAPTURED', version: 2n, resolvedAtMs: 2000 };
    f.findHoldBySource.mockResolvedValueOnce(activeHold).mockResolvedValueOnce(captured);
    f.query
      .mockResolvedValue({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ hold_id: 'hold' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ wallet_id: 'wallet', driver_id: 'driver', balance_vnd: '10000', held_vnd: '3253', version: '4' }], rowCount: 1 });
    return f;
  }

  it('asks the promotion for the whole commission of the assignment, in the month of the completion', async () => {
    const { context, service, useForCommission } = arrange(0n);
    await service.captureCommission(context, 'assignment', NOW);
    expect(useForCommission).toHaveBeenCalledWith(context, { driverId: 'driver', assignmentId: 'assignment', amountVnd: 1_253n, nowMs: NOW });
  });

  it('a partly covering promotion lowers the ledger debit and the balance, while the whole hold is released from held', async () => {
    const { query, context, service } = arrange(500n);
    await service.captureCommission(context, 'assignment', NOW);
    const ledger = query.mock.calls.filter(([sql]) => /INSERT INTO app.wallet_ledger_entries/i.test(sql));
    expect(ledger).toEqual([[expect.any(String), [expect.any(String), 'wallet', '753', '9247', 'assignment']]]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE app.driver_wallets'), ['wallet', '-753', '-1253', '4']);
  });

  it('a promotion that covers everything writes no ledger row and leaves the balance, only the held amount goes down', async () => {
    const { query, context, service } = arrange(1_253n);
    await expect(service.captureCommission(context, 'assignment', NOW)).resolves.toMatchObject({ kind: 'done' });
    expect(query.mock.calls.filter(([sql]) => /INSERT INTO app.wallet_ledger_entries/i.test(sql))).toEqual([]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE app.driver_wallets'), ['wallet', '0', '-1253', '4']);
  });

  it('a repeat of capture on a CAPTURED hold touches no promotion', async () => {
    const { query, context, findHoldBySource, service, useForCommission } = fixture(500n);
    findHoldBySource.mockResolvedValue({ ...activeHold, status: 'CAPTURED', version: 2n, resolvedAtMs: 2000 });
    query.mockResolvedValue({ rows: [{ hold_id: 'hold' }], rowCount: 1 });
    await expect(service.captureCommission(context, 'assignment', NOW)).resolves.toMatchObject({ kind: 'already' });
    expect(useForCommission).not.toHaveBeenCalled();
  });
});
