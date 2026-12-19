import { describe, expect, it } from '@jest/globals';
import { ShopFeeFreeWindow } from '../../platform/config/shop-fee-free-window';
import { OutboxEventInput } from '../../platform/outbox/outbox-event';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeeParameters } from '../wallet/wallet-fee-parameters-repository';
import { ShopDebtReminderState } from './shop-debt-reminder-repository';
import { ordersBlocked, reminderLevel, ShopDebtReminderService } from './shop-debt-reminder-service';
import { ShopWalletRow } from './shop-wallet-repository';

const MAX = 9_007_199_254_740_991n;
const context = {} as TransactionContext;
const wallet = (over: Partial<ShopWalletRow> = {}): ShopWalletRow => ({ walletId: '11111111-1111-4111-8111-111111111111', shopId: '22222222-2222-4222-8222-222222222222', balanceVnd: 0n, arrearsVnd: 0n, version: 1n, ...over });
const params = (over: Partial<FeeParameters> = {}): FeeParameters => ({
  shipperMonthlyPromoVnd: 0n,
  shopMonthlyPromoVnd: 0n,
  shopFeePerOrderVnd: 10_000n,
  shopTopupMinVnd: 100_000n,
  shopWithdrawalMinVnd: 50_000n,
  shopDebtCapVnd: 0n,
  shopDebtReminderEnabled: true,
  shopDebtReminderLevelsVnd: [30_000n, 60_000n, 90_000n],
  shipperPromoRefundMinOrders: 100n,
  shipperPromoRefundPercent: 10n,
  ...over,
});

function rig(window = new ShopFeeFreeWindow({ shopFeeEnabled: true } as never)) {
  let state: ShopDebtReminderState | undefined;
  const events: OutboxEventInput[] = [];
  const writes: { state: ShopDebtReminderState; notified: boolean }[] = [];
  const service = new ShopDebtReminderService(
    {
      lock: async () => state,
      write: async (_c: unknown, _w: string, next: ShopDebtReminderState, notified: boolean) => {
        state = next;
        writes.push({ state: next, notified });
      },
    } as never,
    window,
    {
      append: async (_c: unknown, event: OutboxEventInput) => {
        events.push(event);
        return 'event';
      },
    } as never,
  );
  return { service, events, writes, state: () => state, seed: (value: ShopDebtReminderState) => { state = value; } };
}

describe('reminderLevel', () => {
  it('picks the highest used level that the uncovered debt has reached, counting the level itself', () => {
    const levels = [30_000n, 60_000n, 90_000n];
    expect([0n, 29_999n, 30_000n, 59_999n, 60_000n, 89_999n, 90_000n, 10_000_000n].map((u) => reminderLevel(u, levels))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it('ignores a level of 0, and returns 0 when no level is used', () => {
    expect(reminderLevel(MAX, [0n, 0n, 0n])).toBe(0);
    expect(reminderLevel(5_000n, [0n, 5_000n, 0n])).toBe(2);
    expect(reminderLevel(0n, [0n, 0n, 1n])).toBe(0);
  });

  it('survives debt and levels at the edge of the safe integer range', () => {
    expect(reminderLevel(MAX * 2n, [1_000_000_000n, 1_000_000_000n + 1n, 1_000_000_000n + 2n])).toBe(3);
    expect(reminderLevel(999_999_999n, [1_000_000_000n, 0n, 0n])).toBe(0);
  });
});

describe('ShopDebtReminderService', () => {
  it('is active only with the reminder switch on and outside the fee-free windows', () => {
    const now = Date.now();
    expect(rig().service.isActive(params(), now)).toBe(true);
    expect(rig().service.isActive(params({ shopDebtReminderEnabled: false }), now)).toBe(false);
    expect(rig(new ShopFeeFreeWindow({ shopFeeEnabled: false } as never)).service.isActive(params(), now)).toBe(false);
    expect(rig(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: now + 1_000 } } as never)).service.isActive(params(), now)).toBe(false);
    expect(rig(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: now + 1_000 } } as never)).service.isActive(params(), now + 1_000)).toBe(true);
  });

  it('writes nothing and sends nothing while the level stays 0 without a state row', async () => {
    const { service, events, writes } = rig();
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 29_999n, params: params() });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 0n, params: params({ shopDebtReminderLevelsVnd: [0n, 0n, 0n] }) });
    expect([events, writes]).toEqual([[], []]);
  });

  it('sends one event per upward move, only for the highest level, and none for the same level again', async () => {
    const { service, events, state } = rig();
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 100_000n, params: params() });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 120_000n, params: params() });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ kind: 'LEVEL', level: 3, seq: 1, amount_vnd: 100_000, blocked: false });
    expect(state()).toEqual({ lastLevel: 3, notifySeq: 1n });
  });

  it('lowers the stored level without a push when the debt falls, then reminds again when it rises', async () => {
    const { service, events, state, seed } = rig();
    seed({ lastLevel: 3, notifySeq: 4n });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 35_000n, params: params() });
    expect([events.length, state()]).toEqual([0, { lastLevel: 1, notifySeq: 4n }]);
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 61_000n, params: params() });
    expect(events.map((e) => e.payload)).toEqual([expect.objectContaining({ level: 2, seq: 5, amount_vnd: 61_000 })]);
    expect(state()).toEqual({ lastLevel: 2, notifySeq: 5n });
  });

  it('reminds again when the debt was lowered by another path before the fee pushed it back up', async () => {
    const { service, events, state, seed } = rig();
    seed({ lastLevel: 1, notifySeq: 2n });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 30_000n, priorUnbackedVnd: 0n, params: params() });
    expect(events.map((e) => e.payload)).toEqual([expect.objectContaining({ kind: 'LEVEL', level: 1, seq: 3, amount_vnd: 30_000 })]);
    expect(state()).toEqual({ lastLevel: 1, notifySeq: 3n });
  });

  it('does not remind again when the debt was already at that level before the fee', async () => {
    const { service, events, state, seed } = rig();
    seed({ lastLevel: 1, notifySeq: 2n });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 40_000n, priorUnbackedVnd: 30_000n, params: params() });
    expect([events.length, state()]).toEqual([0, { lastLevel: 1, notifySeq: 2n }]);
  });

  it('keeps the sequence when the stored level is lowered without a push', async () => {
    const { service, events, state, seed } = rig();
    seed({ lastLevel: 2, notifySeq: 7n });
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: 10_000n, priorUnbackedVnd: 0n, params: params() });
    expect([events.length, state()]).toEqual([0, { lastLevel: 0, notifySeq: 7n }]);
  });

  it('flags the push as blocked only when the cap is on and reached', async () => {
    const reached = rig();
    await reached.service.evaluate(context, { wallet: wallet(), unbackedVnd: 60_000n, params: params({ shopDebtCapVnd: 60_000n }) });
    const under = rig();
    await under.service.evaluate(context, { wallet: wallet(), unbackedVnd: 60_000n, params: params({ shopDebtCapVnd: 60_001n }) });
    const noCap = rig();
    await noCap.service.evaluate(context, { wallet: wallet(), unbackedVnd: 60_000n, params: params({ shopDebtCapVnd: 0n }) });
    expect([reached, under, noCap].map((r) => r.events[0]?.payload.blocked)).toEqual([true, false, false]);
  });

  it('clamps an uncovered debt beyond the safe integer range into the payload', async () => {
    const { service, events } = rig();
    await service.evaluate(context, { wallet: wallet(), unbackedVnd: MAX * 3n, params: params({ shopDebtCapVnd: 1_000_000_000n }) });
    expect(events[0]?.payload).toMatchObject({ amount_vnd: Number(MAX), level: 3, blocked: true });
    expect(Number.isSafeInteger(events[0]?.payload.amount_vnd)).toBe(true);
  });

  it('after a settlement with carried debt it sends the settlement push and moves the level silently', async () => {
    const { service, events, state } = rig();
    await service.afterSettlement(context, { wallet: wallet({ arrearsVnd: 70_000n }), unbackedVnd: 70_000n, params: params(), monthKey: '2030-05-01' });
    expect(events.map((e) => e.payload)).toEqual([expect.objectContaining({ kind: 'SETTLEMENT', amount_vnd: 70_000, month_key: '2030-05-01' })]);
    expect(state()).toEqual({ lastLevel: 2, notifySeq: 0n });
  });

  it('marks the settlement push as blocked only when the uncovered debt has reached the cap', async () => {
    const reached = rig();
    await reached.service.afterSettlement(context, { wallet: wallet({ arrearsVnd: 60_000n }), unbackedVnd: 60_000n, params: params({ shopDebtCapVnd: 60_000n }), monthKey: '2030-05-01' });
    const covered = rig();
    await covered.service.afterSettlement(context, { wallet: wallet({ arrearsVnd: 60_000n }), unbackedVnd: 50_000n, params: params({ shopDebtCapVnd: 60_000n }), monthKey: '2030-05-01' });
    expect([reached, covered].map((r) => [r.events.length, r.events[0]?.payload.amount_vnd, r.events[0]?.payload.blocked])).toEqual([[1, 60_000, true], [1, 60_000, false]]);
  });

  it('never marks a push as blocked when the fee per order is 0, even with the debt at the cap', async () => {
    const settlement = rig();
    await settlement.service.afterSettlement(context, { wallet: wallet({ arrearsVnd: 60_000n }), unbackedVnd: 60_000n, params: params({ shopFeePerOrderVnd: 0n, shopDebtCapVnd: 60_000n }), monthKey: '2030-05-01' });
    const level = rig();
    await level.service.evaluate(context, { wallet: wallet(), unbackedVnd: 60_000n, params: params({ shopFeePerOrderVnd: 0n, shopDebtCapVnd: 60_000n }) });
    expect([settlement, level].map((r) => [r.events[0]?.payload.amount_vnd, r.events[0]?.payload.blocked])).toEqual([[60_000, false], [60_000, false]]);
  });

  it('ordersBlocked is true only when the fee, the cap and the uncovered debt all call for blocking', () => {
    expect([[10_000n, 60_000n, 60_000n], [10_000n, 60_000n, 59_999n], [0n, 60_000n, 60_000n], [10_000n, 0n, 60_000n]].map(([fee, cap, unbacked]) => ordersBlocked(fee!, cap!, unbacked!))).toEqual([true, false, false, false]);
  });

  it('after a settlement without carried debt it sends nothing, and lowers an old level', async () => {
    const { service, events, state, seed } = rig();
    seed({ lastLevel: 2, notifySeq: 3n });
    await service.afterSettlement(context, { wallet: wallet(), unbackedVnd: 0n, params: params(), monthKey: '2030-05-01' });
    expect([events.length, state()]).toEqual([0, { lastLevel: 0, notifySeq: 3n }]);
  });
});
