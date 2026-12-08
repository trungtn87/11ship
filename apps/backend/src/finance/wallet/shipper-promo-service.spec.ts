import { describe, expect, it } from '@jest/globals';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeeParameters, WalletFeeParametersRepository } from './wallet-fee-parameters-repository';
import { ShipperPromoService } from './shipper-promo-service';

// The Shipper's monthly bucket is fixed at the first capture of the month, a level of zero included.

const DRIVER = 'driver-1';
const NOW = Date.UTC(2026, 11, 10, 5, 0, 0);

function rig(promo: bigint) {
  const params: FeeParameters = { shipperMonthlyPromoVnd: promo, shopMonthlyPromoVnd: 0n, shopFeePerOrderVnd: 0n, shopTopupMinVnd: 100_000n, shopWithdrawalMinVnd: 50_000n, shipperPromoRefundMinOrders: 100n, shipperPromoRefundPercent: 10n };
  const state = { params, buckets: new Map<string, { granted: bigint; used: bigint; version: bigint }>(), usages: [] as { assignment: string; amount: bigint }[], refunds: new Map<string, bigint>() };
  const context = {
    query: async (text: string, values: readonly unknown[] = []) => {
      if (text.includes('FROM app.shipper_promo_buckets') && text.includes('FOR UPDATE')) {
        const b = state.buckets.get(String(values[1]));
        return { rows: b === undefined ? [] : [{ granted_vnd: String(b.granted), used_vnd: String(b.used), version: String(b.version) }], rowCount: b === undefined ? 0 : 1 };
      }
      if (text.includes('INSERT INTO app.shipper_promo_buckets')) {
        state.buckets.set(String(values[1]), { granted: BigInt(String(values[2])), used: 0n, version: 1n });
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('INSERT INTO app.driver_promo_usages')) {
        state.usages.push({ assignment: String(values[0]), amount: BigInt(String(values[3])) });
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('UPDATE app.shipper_promo_buckets')) {
        const b = state.buckets.get(String(values[1]))!;
        b.used += BigInt(String(values[2]));
        b.version += 1n;
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('SELECT (SELECT COUNT(*)')) {
        return { rows: [{ orders: '0', commission: '0' }], rowCount: 1 };
      }
      if (text.includes('INSERT INTO app.shipper_promo_refunds')) {
        state.refunds.set(String(values[1]), 0n);
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('FROM app.shipper_promo_refunds')) {
        return { rows: [{ refund_vnd: String(state.refunds.get(String(values[1])) ?? 0n) }], rowCount: 1 };
      }
      throw new Error(`unexpected statement: ${text.slice(0, 60)}`);
    },
  } as unknown as TransactionContext;
  const service = new ShipperPromoService({ feeParameters: async () => state.params } as unknown as WalletFeeParametersRepository);
  const use = (assignmentId: string, amountVnd: bigint, nowMs = NOW) => service.useForCommission(context, { driverId: DRIVER, assignmentId, amountVnd, nowMs });
  return { state, use };
}

describe('Shipper monthly promotion bucket', () => {
  it('a month first used at level 0 keeps a bucket granted 0: a later raise of the level changes nothing in that month', async () => {
    const { state, use } = rig(0n);
    await expect(use('a1', 1_000n)).resolves.toBe(0n);
    expect(state.buckets.get('2026-12-01')).toMatchObject({ granted: 0n, used: 0n });
    state.params = { ...state.params, shipperMonthlyPromoVnd: 50_000n };
    await expect(use('a2', 1_000n)).resolves.toBe(0n);
    expect(state.usages).toEqual([]);
    expect(state.buckets.get('2026-12-01')).toMatchObject({ granted: 0n });
    // The next month takes the level configured then.
    await expect(use('a3', 1_000n, Date.UTC(2027, 0, 5))).resolves.toBe(1_000n);
    expect(state.buckets.get('2027-01-01')).toMatchObject({ granted: 50_000n, used: 1_000n });
  });

  it('a positive level is spent once, at most the bucket', async () => {
    const { state, use } = rig(1_500n);
    await expect(use('a1', 1_000n)).resolves.toBe(1_000n);
    await expect(use('a2', 1_000n)).resolves.toBe(500n);
    await expect(use('a3', 1_000n)).resolves.toBe(0n);
    expect(state.buckets.get('2026-12-01')).toMatchObject({ granted: 1_500n, used: 1_500n });
    expect(state.usages.map((u) => u.amount)).toEqual([1_000n, 500n]);
  });
});
