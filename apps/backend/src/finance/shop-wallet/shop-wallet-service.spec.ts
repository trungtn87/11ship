import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { codeOf } from '../../platform/shared/source-scan.fixture';
import { ShopEligibilityReader } from '../../merchants/shop/shop-eligibility-reader';
import { ShopFeeFreeWindow } from '../../platform/config/shop-fee-free-window';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { monthKeyOf } from '../wallet/wallet-month';
import { FeeParameters, WalletFeeParametersRepository } from '../wallet/wallet-fee-parameters-repository';
import { TopupAutoLookupRepository } from '../wallet/topup-auto-lookup-repository';
import { PromoBucketRow, ShopWalletRepository, ShopWalletRow } from './shop-wallet-repository';
import { ShopDebtReminderService } from './shop-debt-reminder-service';
import { ShopWalletService } from './shop-wallet-service';

const vn = (year: number, month: number, day: number, hour = 12, minute = 0, second = 0, ms = 0): number => Date.UTC(year, month - 1, day, hour - 7, minute, second, ms);
const context = {} as TransactionContext;
const SHOP = 'shop-1';
const idleReminders = (window: ShopFeeFreeWindow): ShopDebtReminderService => new ShopDebtReminderService({} as never, window, {} as never);

interface Settlement { accrued: bigint; arrearsIn: bigint; fromMain: bigint; fromPromo: bigint; arrearsOut: bigint }

class MemoryShopWallets {
  params: FeeParameters = { shipperMonthlyPromoVnd: 0n, shopMonthlyPromoVnd: 0n, shopFeePerOrderVnd: 0n, shopTopupMinVnd: 100_000n, shopWithdrawalMinVnd: 50_000n, shopDebtCapVnd: 0n, shopDebtReminderEnabled: false, shopDebtReminderLevelsVnd: [0n, 0n, 0n], shipperPromoRefundMinOrders: 100n, shipperPromoRefundPercent: 10n };
  wallet: ShopWalletRow | undefined;
  request: unknown;
  accruals = new Map<string, { month: string; amount: bigint }>();
  settlements = new Map<string, Settlement>();
  buckets = new Map<string, { granted: bigint; used: bigint; version: bigint }>();
  ledger: { kind: string; delta: bigint; after: bigint }[] = [];
  log: string[] = [];
  payments: { amount: bigint; before: bigint; after: bigint }[] = [];
  seenTransactions = new Set<string>();
  failOn: string | undefined;

  snapshot(): unknown {
    return structuredClone({ wallet: this.wallet, request: this.request, ledger: this.ledger, payments: this.payments, seen: [...this.seenTransactions], accruals: [...this.accruals], settlements: [...this.settlements] });
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    const saved = { wallet: this.wallet, request: structuredClone(this.request), ledger: [...this.ledger], payments: [...this.payments], seen: new Set(this.seenTransactions) };
    try {
      return await work();
    } catch (error) {
      this.wallet = saved.wallet;
      this.request = saved.request;
      this.ledger = saved.ledger;
      this.payments = saved.payments;
      this.seenTransactions = saved.seen;
      throw error;
    }
  }

  asRepository(): ShopWalletRepository {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the fake repository is an object literal whose methods close over this state
    const self = this;
    return {
      ensureWallet: async () => {
        self.wallet ??= { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 0n, arrearsVnd: 0n, version: 1n };
      },
      lockByShop: async () => {
        self.log.push('wallet');
        return self.wallet;
      },
      lockById: async () => {
        self.log.push('wallet');
        return self.wallet;
      },
      accruedInMonth: async (_c: unknown, _w: string, month: string) => [...self.accruals.values()].filter((a) => a.month === month).reduce((sum, a) => sum + a.amount, 0n),
      unsettledMonths: async (_c: unknown, _w: string, current: string) =>
        [...new Set([...self.accruals.values()].map((a) => a.month))].filter((m) => m < current && !self.settlements.has(m)).sort(),
      hasSettlement: async (_c: unknown, _w: string, month: string) => self.settlements.has(month),
      lastSettledMonth: async () => [...self.settlements.keys()].sort().at(-1),
      lockBucket: async (_c: unknown, _s: string, month: string): Promise<PromoBucketRow | undefined> => {
        self.log.push('bucket');
        const b = self.buckets.get(month);
        return b === undefined ? undefined : { grantedVnd: b.granted, usedVnd: b.used, version: b.version };
      },
      insertBucket: async (_c: unknown, _s: string, month: string, granted: bigint) => {
        if (!self.buckets.has(month)) self.buckets.set(month, { granted, used: 0n, version: 1n });
      },
      useBucket: async (_c: unknown, _s: string, month: string, _b: PromoBucketRow, taken: bigint) => {
        const b = self.buckets.get(month)!;
        if (b.used + taken > b.granted) throw new Error('bucket overdrawn');
        b.used += taken;
        b.version += 1n;
      },
      insertAccrual: async (_c: unknown, input: { orderId: string; monthKey: string; amountVnd: bigint }) => {
        if (self.accruals.has(input.orderId)) return false;
        self.accruals.set(input.orderId, { month: input.monthKey, amount: input.amountVnd });
        return true;
      },
      insertSettlement: async (_c: unknown, i: { monthKey: string; accruedVnd: bigint; arrearsInVnd: bigint; fromMainVnd: bigint; fromPromoVnd: bigint; arrearsOutVnd: bigint }) => {
        if (self.settlements.has(i.monthKey)) throw new Error('second settlement of a month');
        if (i.accruedVnd + i.arrearsInVnd !== i.fromMainVnd + i.fromPromoVnd + i.arrearsOutVnd) throw new Error('settlement does not add up');
        self.settlements.set(i.monthKey, { accrued: i.accruedVnd, arrearsIn: i.arrearsInVnd, fromMain: i.fromMainVnd, fromPromo: i.fromPromoVnd, arrearsOut: i.arrearsOutVnd });
      },
      insertRequest: async () => {
        self.log.push('request');
        return { requestId: 'request-1' };
      },
      lockRequest: async () => {
        self.log.push('request');
        return self.request;
      },
      topupExists: async (_c: unknown, _b: string, _a: string, txid: string) => self.seenTransactions.has(txid),
      bankReceiptExists: async () => false,
      insertTopup: async (_c: unknown, input: { canonicalTransactionId: string }) => {
        self.log.push('topup');
        if (self.seenTransactions.has(input.canonicalTransactionId)) return false;
        self.seenTransactions.add(input.canonicalTransactionId);
        return true;
      },
      confirmRequest: async () => {
        (self.request as { state: string }).state = 'CONFIRMED';
      },
      insertArrearsPayment: async (_c: unknown, i: { amountVnd: bigint; arrearsBeforeVnd: bigint; arrearsAfterVnd: bigint }) => {
        if (i.amountVnd <= 0n || i.arrearsBeforeVnd - i.amountVnd !== i.arrearsAfterVnd) throw new Error('arrears payment does not add up');
        self.payments.push({ amount: i.amountVnd, before: i.arrearsBeforeVnd, after: i.arrearsAfterVnd });
      },
      lastLedger: async () => (self.ledger.length === 0 ? undefined : { sequenceNo: BigInt(self.ledger.length), balanceAfterVnd: self.ledger[self.ledger.length - 1]!.after }),
      insertLedger: async (_c: unknown, i: { kind: string; deltaVnd: bigint; balanceAfterVnd: bigint }) => {
        if (self.failOn === i.kind) throw new Error('forced failure');
        self.ledger.push({ kind: i.kind, delta: i.deltaVnd, after: i.balanceAfterVnd });
      },
      updateWallet: async (_c: unknown, w: ShopWalletRow, balance: bigint, arrears: bigint) => {
        if (balance < 0n) throw new Error('negative balance');
        self.wallet = { ...w, balanceVnd: balance, arrearsVnd: arrears, version: w.version + 1n };
        return self.wallet;
      },
    } as unknown as ShopWalletRepository;
  }

  fund(amount: bigint): void {
    this.wallet = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: (this.wallet?.balanceVnd ?? 0n) + amount, arrearsVnd: this.wallet?.arrearsVnd ?? 0n, version: (this.wallet?.version ?? 0n) + 1n };
    this.ledger.push({ kind: 'TOPUP', delta: amount, after: this.wallet.balanceVnd });
  }
}

function clockContext(memory: MemoryShopWallets, nowMs: number): TransactionContext {
  return {
    query: async () => {
      memory.log.push('clock');
      return { rows: [{ now_ms: String(nowMs) }], rowCount: 1 };
    },
  } as unknown as TransactionContext;
}

function setup(params: Partial<FeeParameters> = {}, freeUntilMs?: number, feeEnabled = true) {
  const memory = new MemoryShopWallets();
  memory.params = { ...memory.params, shopFeePerOrderVnd: 10_000n, ...params };
  const window = new ShopFeeFreeWindow(freeUntilMs === undefined ? ({ shopFeeEnabled: feeEnabled } as never) : ({ shopFeeEnabled: feeEnabled, shopFeeFree: { untilMs: freeUntilMs } } as never));
  const parameters = { feeParameters: async () => memory.params } as unknown as WalletFeeParametersRepository;
  const registry = { bankRecordExists: async () => false, receivingAccountSharedLock: async () => true } as unknown as TopupAutoLookupRepository;
  const service = new ShopWalletService(memory.asRepository(), window, parameters, registry, { hasReachableOwner: async () => true } as unknown as ShopEligibilityReader, idleReminders(window));
  const complete = (orderId: string, nowMs: number) => service.accrueForCompletedOrder(context, { shopId: SHOP, orderId, nowMs });
  const can = (nowMs: number) => service.canAcceptOrders(context, SHOP, nowMs);
  return { memory, service, complete, can };
}

const DEC = (d: number, h = 12, m = 0) => vn(2026, 12, d, h, m);
const JAN = (d: number, h = 12, m = 0) => vn(2027, 1, d, h, m);

describe('Fee accrual: a debit of the month, only for completed orders', () => {
  it('one completed order owes the fee of the month; nothing is taken from the wallet yet', async () => {
    const { memory, complete } = setup();
    memory.fund(50_000n);
    await expect(complete('o1', DEC(5))).resolves.toBe(10_000n);
    expect(memory.wallet?.balanceVnd).toBe(50_000n);
    expect(memory.ledger).toHaveLength(1);
    expect(memory.accruals.get('o1')).toEqual({ month: '2026-12-01', amount: 10_000n });
  });

  it('a repeat of the completion cannot charge the order twice', async () => {
    const { memory, complete } = setup();
    expect(await complete('o1', DEC(5))).toBe(10_000n);
    expect(await complete('o1', DEC(5, 13))).toBe(0n);
    expect(memory.accruals.size).toBe(1);
  });

  it('a cancelled or failed order never reaches accrual, so no debt exists (nothing is called for it)', async () => {
    const { memory, can } = setup();
    memory.fund(1n);
    await can(DEC(5));
    expect(memory.accruals.size).toBe(0);
  });

  it('fee 0 writes nothing and creates no wallet', async () => {
    const { memory, complete } = setup({ shopFeePerOrderVnd: 0n });
    await expect(complete('o1', DEC(5))).resolves.toBe(0n);
    expect(memory.wallet).toBeUndefined();
    expect(memory.accruals.size).toBe(0);
  });

  it('inside the SHOP_FEE_FREE_UNTIL window no fee accrues; after it, it does (the end instant itself counts as ended)', async () => {
    const until = DEC(10);
    const { memory, complete } = setup({}, until);
    await expect(complete('in', until - 1)).resolves.toBe(0n);
    await expect(complete('at', until)).resolves.toBe(10_000n);
    expect(memory.accruals.has('in')).toBe(false);
    expect(memory.accruals.has('at')).toBe(true);
  });
});

describe('Accepting orders: only a debt cap blocks, and 0 means no cap', () => {
  const owe = async (complete: (id: string, at: number) => Promise<bigint>, count: number, day = 5) => {
    for (let i = 0; i < count; i += 1) await complete(`o${day}-${i}`, DEC(day));
  };

  it('with cap 0 a shop that owes more than it has and has no promotion still accepts', async () => {
    const { memory, complete, can } = setup({ shopDebtCapVnd: 0n });
    expect(await can(DEC(5))).toBe(true);
    await owe(complete, 30);
    expect(memory.wallet?.balanceVnd ?? 0n).toBe(0n);
    expect(await can(DEC(6))).toBe(true);
  });

  it('with cap 50000, fee 1000 and promotion 30000 the shop accepts up to unbacked 49000 and is blocked from 50000', async () => {
    const { complete, can } = setup({ shopDebtCapVnd: 50_000n, shopFeePerOrderVnd: 1_000n, shopMonthlyPromoVnd: 30_000n });
    await owe(complete, 79);
    expect(await can(DEC(6))).toBe(true);
    await complete('last', DEC(7));
    expect(await can(DEC(8))).toBe(false);
  });

  it('the main wallet and the promotion both count as cover, so a top-up reopens a blocked shop', async () => {
    const { memory, complete, can } = setup({ shopDebtCapVnd: 50_000n, shopFeePerOrderVnd: 1_000n, shopMonthlyPromoVnd: 30_000n });
    await owe(complete, 80);
    expect(await can(DEC(8))).toBe(false);
    memory.fund(1_000n);
    expect(await can(DEC(8))).toBe(true);
  });

  it('arrears of a closed month count as debt: blocked at the cap, accepted again once a top-up pays them', async () => {
    const { memory, complete, can, service } = setup({ shopDebtCapVnd: 20_000n });
    for (const id of ['a', 'b', 'c']) await complete(id, DEC(5));
    expect(await can(JAN(2))).toBe(false);
    expect(memory.wallet?.arrearsVnd).toBe(30_000n);
    memory.request = { requestId: 'request-1', walletId: 'wallet-1', amountRequestedVnd: 100_000n, state: 'PENDING', version: 1n };
    await service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: 'request-1', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't1', amountVnd: 100_000n, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: JAN(2) });
    expect(await can(JAN(3))).toBe(true);
  });

  it('a debt cap far above the safe integer range and an arrears near it never overflow or throw', async () => {
    const { memory, can, service } = setup({ shopDebtCapVnd: 1_000_000_000n });
    memory.wallet = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 0n, arrearsVnd: 9_007_199_254_740_991n, version: 1n };
    expect(await can(DEC(5))).toBe(false);
    const overview = await service.overview(context, SHOP, DEC(5));
    expect(overview.owedVnd).toBe(9_007_199_254_740_991n);
    expect(overview.availableAfterDebtVnd).toBe(-9_007_199_254_740_991n);
  });

  it('fee 0 and an open free window always accept, even with no money and a debt', async () => {
    const zero = setup({ shopFeePerOrderVnd: 0n, shopDebtCapVnd: 1n });
    expect(await zero.can(DEC(5))).toBe(true);
    const free = setup({ shopDebtCapVnd: 1n }, DEC(20));
    free.memory.wallet = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 0n, arrearsVnd: 50_000n, version: 1n };
    expect(await free.can(DEC(5))).toBe(true);
    expect(await free.can(DEC(20))).toBe(false);
  });

  it('an empty shop (no wallet, no order) with cap 0 accepts and with a cap is not blocked at unbacked 0', async () => {
    const empty = setup({ shopDebtCapVnd: 0n });
    expect(await empty.can(DEC(5))).toBe(true);
    const capped = setup({ shopDebtCapVnd: 1n });
    expect(await capped.can(DEC(5))).toBe(true);
  });

  it('the overview carries the cap, owed = arrears + fees of the month and available_after_debt = balance - owed', async () => {
    const { memory, complete, service } = setup({ shopDebtCapVnd: 50_000n });
    memory.fund(25_000n);
    await complete('a', DEC(5));
    await complete('b', DEC(6));
    const overview = await service.overview(context, SHOP, DEC(7));
    expect(overview).toMatchObject({ debtCapVnd: 50_000n, owedVnd: 20_000n, availableAfterDebtVnd: 5_000n, canAcceptOrders: true });
  });
});

describe('A top-up pays the arrears at once, in the same transaction, and never the fees of the open month', () => {
  const credit = (service: ShopWalletService, memory: MemoryShopWallets, amount: bigint, tx: string, at = JAN(2)) => {
    memory.request = { requestId: `r-${tx}`, walletId: 'wallet-1', amountRequestedVnd: amount, state: 'PENDING', version: 1n };
    return service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: `r-${tx}`, bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: tx, amountVnd: amount, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: at });
  };
  const indebted = async (arrears: bigint) => {
    const setupResult = setup({ shopFeePerOrderVnd: 10_000n });
    const orders = Number(arrears / 10_000n);
    for (let i = 0; i < orders; i += 1) await setupResult.complete(`d${i}`, DEC(5));
    await setupResult.service.overview(context, SHOP, JAN(1, 0));
    return setupResult;
  };

  it('top-up 100000 with arrears 20000 leaves 80000 and arrears 0, with a payment row and a ledger debit after the credit', async () => {
    const { memory, service } = await indebted(20_000n);
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 20_000n });
    await expect(credit(service, memory, 100_000n, 't1')).resolves.toMatchObject({ kind: 'credited' });
    expect(memory.wallet).toMatchObject({ balanceVnd: 80_000n, arrearsVnd: 0n });
    expect(memory.ledger.slice(-2)).toEqual([{ kind: 'TOPUP', delta: 100_000n, after: 100_000n }, { kind: 'ARREARS_DEBIT', delta: -20_000n, after: 80_000n }]);
    expect(memory.payments).toEqual([{ amount: 20_000n, before: 20_000n, after: 0n }]);
  });

  it('top-up 10000 with arrears 20000 leaves 0 and arrears 10000', async () => {
    const { memory, service } = await indebted(20_000n);
    await credit(service, memory, 10_000n, 't1');
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 10_000n });
    expect(memory.payments).toEqual([{ amount: 10_000n, before: 20_000n, after: 10_000n }]);
  });

  it('the next settlement uses the reduced arrears: nothing is collected twice', async () => {
    const { memory, service, complete } = await indebted(20_000n);
    await credit(service, memory, 100_000n, 't1');
    await complete('feb', vn(2027, 2, 5));
    await service.overview(context, SHOP, vn(2027, 3, 1, 0));
    expect(memory.settlements.get('2027-02-01')).toEqual({ accrued: 10_000n, arrearsIn: 0n, fromMain: 10_000n, fromPromo: 0n, arrearsOut: 0n });
    expect(memory.wallet).toMatchObject({ balanceVnd: 70_000n, arrearsVnd: 0n });
  });

  it('does not touch the fees of the open month: they stay owed until the month closes', async () => {
    const { memory, service, complete } = await indebted(20_000n);
    await complete('jan1', JAN(3));
    await complete('jan2', JAN(4));
    await credit(service, memory, 100_000n, 't1', JAN(5));
    expect(memory.wallet).toMatchObject({ balanceVnd: 80_000n, arrearsVnd: 0n });
    expect((await service.overview(context, SHOP, JAN(6))).currentMonthFeesVnd).toBe(20_000n);
  });

  it('no arrears and an empty wallet: the credit writes exactly one ledger row and no payment', async () => {
    const { memory, service } = setup({ shopFeePerOrderVnd: 10_000n });
    await service.lockWalletOnly(context, SHOP);
    await credit(service, memory, 100_000n, 't1');
    expect(memory.ledger).toEqual([{ kind: 'TOPUP', delta: 100_000n, after: 100_000n }]);
    expect(memory.payments).toEqual([]);
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: 0n });
  });

  it('a repeated bank notification for the same transaction pays the arrears once', async () => {
    const { memory, service } = await indebted(20_000n);
    const first = await credit(service, memory, 100_000n, 't1');
    const again = await service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: 'r-t1', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't1', amountVnd: 100_000n, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: JAN(2) });
    const resent = await credit(service, memory, 100_000n, 't1');
    expect(first.kind).toBe('credited');
    expect(again.kind).toBe('not_pending');
    expect(resent.kind).toBe('bank_record_exists');
    expect(memory.payments).toHaveLength(1);
    expect(memory.wallet).toMatchObject({ balanceVnd: 80_000n, arrearsVnd: 0n });
  });

  it('a failure after the credit rolls the whole transaction back: no balance without the arrears payment', async () => {
    const { memory, service } = await indebted(20_000n);
    memory.failOn = 'ARREARS_DEBIT';
    const before = memory.snapshot();
    await expect(memory.transaction(() => credit(service, memory, 100_000n, 't1'))).rejects.toThrow('forced failure');
    expect(memory.snapshot()).toEqual(before);
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 20_000n });
  });

  it('a top-up with arrears near the safe integer limit pays at most the balance and keeps every amount exact', async () => {
    const { memory, service } = setup({ shopFeePerOrderVnd: 10_000n });
    memory.wallet = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 0n, arrearsVnd: 9_007_199_254_740_991n - 1n, version: 1n };
    await credit(service, memory, 100_000n, 't1');
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 9_007_199_254_740_991n - 1n - 100_000n });
    expect(memory.payments).toEqual([{ amount: 100_000n, before: 9_007_199_254_740_991n - 1n, after: 9_007_199_254_740_991n - 1n - 100_000n }]);
  });
});

describe('Monthly settlement at 00:00 on day 1 (Asia/Ho_Chi_Minh), lazily', () => {
  it('23:59 on the last day does not settle; 00:00 on day 1 settles on the first touch, not before', async () => {
    const { memory, complete, service } = setup();
    memory.fund(100_000n);
    await complete('o1', DEC(30));
    await complete('o2', DEC(31, 23, 58));
    await service.overview(context, SHOP, vn(2026, 12, 31, 23, 59, 59, 999));
    expect(memory.settlements.size).toBe(0);
    expect(memory.wallet?.balanceVnd).toBe(100_000n);
    await service.overview(context, SHOP, vn(2027, 1, 1, 0, 0, 0, 0));
    expect(memory.settlements.get('2026-12-01')).toEqual({ accrued: 20_000n, arrearsIn: 0n, fromMain: 20_000n, fromPromo: 0n, arrearsOut: 0n });
    expect(memory.wallet?.balanceVnd).toBe(80_000n);
    expect(memory.ledger.at(-1)).toEqual({ kind: 'MONTH_DEBIT', delta: -20_000n, after: 80_000n });
  });

  it('is triggered lazily by a transaction as well as by a read, and a second touch settles nothing again', async () => {
    const { memory, complete } = setup();
    memory.fund(100_000n);
    await complete('o1', DEC(15));
    await complete('o2', JAN(2));
    expect(memory.settlements.size).toBe(1);
    await complete('o3', JAN(3));
    expect(memory.settlements.size).toBe(1);
    expect(memory.wallet?.balanceVnd).toBe(90_000n);
    expect(memory.accruals.get('o2')?.month).toBe('2027-01-01');
  });

  it('pays the main wallet first, then the promotion, and only what is left is arrears', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 12_000n });
    memory.fund(15_000n);
    for (const id of ['a', 'b', 'c', 'd', 'e']) await complete(id, DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.settlements.get('2026-12-01')).toEqual({ accrued: 50_000n, arrearsIn: 0n, fromMain: 15_000n, fromPromo: 12_000n, arrearsOut: 23_000n });
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 23_000n });
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 12_000n, used: 12_000n });
  });

  it('does not touch the promotion when the main wallet pays everything', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 12_000n });
    memory.fund(50_000n);
    await complete('a', DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.settlements.get('2026-12-01')?.fromPromo).toBe(0n);
    expect(memory.buckets.has('2026-12-01')).toBe(false);
  });

  it('uses the promotion ONCE per month and at most the bucket: it is never topped up in the same month', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 12_000n });
    for (const id of ['a', 'b', 'c']) await complete(id, DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    await service.overview(context, SHOP, JAN(1, 5));
    await service.overview(context, SHOP, JAN(20));
    expect(memory.settlements.get('2026-12-01')).toMatchObject({ fromPromo: 12_000n, arrearsOut: 18_000n });
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 12_000n, used: 12_000n });
  });

  it('the promotion does not carry over: a new month has its own bucket with the amount configured then', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 12_000n });
    await complete('dec', DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 12_000n, used: 10_000n });
    expect(memory.buckets.get('2027-01-01')).toMatchObject({ granted: 12_000n, used: 0n });
    memory.params = { ...memory.params, shopMonthlyPromoVnd: 4_000n };
    expect((await service.overview(context, SHOP, JAN(2))).promoRemainingVnd).toBe(12_000n);
    expect((await service.overview(context, SHOP, vn(2027, 2, 2, 12, 0))).promoRemainingVnd).toBe(4_000n);
    expect(memory.buckets.get('2027-02-01')).toMatchObject({ granted: 4_000n });
  });

  it('arrears are paid first by the next settlement, from the new top-up, even in a month with no new order', async () => {
    const { memory, complete, service } = setup();
    for (const id of ['a', 'b']) await complete(id, DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.wallet?.arrearsVnd).toBe(20_000n);
    memory.fund(100_000n);
    await service.overview(context, SHOP, vn(2027, 2, 1, 0, 0));
    expect(memory.settlements.get('2027-01-01')).toEqual({ accrued: 0n, arrearsIn: 20_000n, fromMain: 20_000n, fromPromo: 0n, arrearsOut: 0n });
    expect(memory.wallet).toMatchObject({ balanceVnd: 80_000n, arrearsVnd: 0n });
  });

  it('settles several closed months in order when the shop was away', async () => {
    const { memory, complete, service } = setup();
    memory.fund(100_000n);
    await complete('dec', DEC(5));
    await complete('jan', JAN(5));
    await service.overview(context, SHOP, vn(2027, 3, 10));
    expect([...memory.settlements.keys()]).toEqual(['2026-12-01', '2027-01-01']);
    expect(memory.wallet?.balanceVnd).toBe(80_000n);
  });

  it('keeps the ledger consistent: balance_after follows every debit', async () => {
    const { memory, complete, service } = setup();
    memory.fund(100_000n);
    await complete('dec', DEC(5));
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.ledger.map((l) => [l.kind, l.delta, l.after])).toEqual([
      ['TOPUP', 100_000n, 100_000n],
      ['MONTH_DEBIT', -10_000n, 90_000n],
    ]);
    expect(monthKeyOf(JAN(1, 0))).toBe('2027-01-01');
  });
});

const MAX = 9_007_199_254_740_991n;

describe('Backlog G3: one instant after the wallet lock (overview and top-up request)', () => {
  it('overview without an instant reads the database clock ONCE, after the wallet lock, and the month follows that instant', async () => {
    const { memory, service } = setup();
    memory.fund(100_000n);
    memory.log.length = 0;
    const view = await service.overview(clockContext(memory, JAN(2)), SHOP);
    expect(memory.log.indexOf('wallet')).toBeGreaterThanOrEqual(0);
    expect(memory.log.filter((entry) => entry === 'clock')).toHaveLength(1);
    expect(memory.log.indexOf('clock')).toBeGreaterThan(memory.log.indexOf('wallet'));
    expect(view.currentMonthKey).toBe('2027-01-01');
  });

  it('a top-up request without an instant does the same', async () => {
    const { memory, service } = setup();
    memory.fund(1n);
    memory.log.length = 0;
    await service.createTopupRequest(clockContext(memory, JAN(2)), { shopId: SHOP, userId: 'u', amountVnd: 100_000n });
    expect(memory.log.filter((entry) => entry === 'clock')).toHaveLength(1);
    expect(memory.log.indexOf('clock')).toBeGreaterThan(memory.log.indexOf('wallet'));
    expect(memory.log.indexOf('request')).toBeGreaterThan(memory.log.indexOf('clock'));
  });

  it('the acceptance gate with no instant checks the free window on a clock read BEFORE any wallet lock, and reads the clock once more after the lock only when a fee is charged', async () => {
    const { memory, service } = setup();
    memory.fund(1n);
    memory.log.length = 0;
    await expect(service.canAcceptOrders(clockContext(memory, JAN(2)), SHOP)).resolves.toBe(true);
    expect(memory.log.indexOf('wallet')).toBeGreaterThan(-1);
    expect(memory.log.filter((entry) => entry === 'clock')).toHaveLength(2);
    expect(memory.log.indexOf('clock')).toBeLessThan(memory.log.indexOf('wallet'));
    expect(memory.log.lastIndexOf('clock')).toBeGreaterThan(memory.log.indexOf('wallet'));
  });

  it('the acceptance gate with no instant never creates, locks or settles a wallet when the switch is off or the free window is open, with a fee per order above 0', async () => {
    const debtStart = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 5_000n, arrearsVnd: 20_000n, version: 1n };
    for (const [freeUntil, enabled] of [[undefined, false], [JAN(10), true]] as const) {
      const { memory, service } = setup({ shopDebtCapVnd: 10_000n }, freeUntil, enabled);
      await expect(service.canAcceptOrders(clockContext(memory, JAN(2)), SHOP)).resolves.toBe(true);
      expect(memory.wallet).toBeUndefined();
      expect(memory.log).toEqual(['clock']);
      const owing = setup({ shopDebtCapVnd: 10_000n }, freeUntil, enabled);
      owing.memory.wallet = { ...debtStart };
      owing.memory.log.length = 0;
      await expect(owing.service.canAcceptOrders(clockContext(owing.memory, JAN(2)), SHOP)).resolves.toBe(true);
      expect(owing.memory.log).toEqual(['clock']);
      expect(owing.memory.wallet).toEqual(debtStart);
      expect(owing.memory.ledger).toEqual([]);
      expect(owing.memory.settlements.size).toBe(0);
    }
  });
});

describe('Backlog G3: the fee month is the month of the completion instant', () => {
  it('an order completed at 23:59:59.999 on the last day is owed by THAT month even when the wallet lock is taken after 00:00 (no clock is read)', async () => {
    const { memory, complete } = setup();
    memory.fund(100_000n);
    await expect(complete('late', vn(2026, 12, 31, 23, 59, 59, 999))).resolves.toBe(10_000n);
    expect(memory.accruals.get('late')?.month).toBe('2026-12-01');
  });

  it('the first millisecond of the month belongs to the new month', async () => {
    const { memory, complete } = setup();
    await complete('first', vn(2027, 1, 1, 0, 0, 0, 0));
    expect(memory.accruals.get('first')?.month).toBe('2027-01-01');
  });

  it('when a command that ran in between already settled the completion month, the fee is owed by the month open now (never left in a settled month)', async () => {
    const { memory, service } = setup();
    memory.fund(100_000n);
    memory.settlements.set('2026-12-01', { accrued: 0n, arrearsIn: 0n, fromMain: 0n, fromPromo: 0n, arrearsOut: 0n });
    await expect(service.accrueForCompletedOrder(clockContext(memory, vn(2027, 1, 1, 0, 0, 5)), { shopId: SHOP, orderId: 'late', nowMs: vn(2026, 12, 31, 23, 59, 59, 999) })).resolves.toBe(10_000n);
    expect(memory.accruals.get('late')?.month).toBe('2027-01-01');
  });

  it('the order adapter hands the accrual the very ended_at it wrote for the order', () => {
    const source = codeOf('orders-delivery/orders/order-delivery-adapter.ts');
    expect(source).toMatch(/nowMs: after\.endedAtMs \?\? \(await freshClockMs\(context\)\)/);
  });
});

describe('Backlog G3: an empty month writes nothing and never fails', () => {
  it('a month with no fee and no debt creates no settlement and no ledger row', async () => {
    const { memory, service } = setup();
    memory.fund(50_000n);
    const before = memory.ledger.length;
    await expect(service.overview(context, SHOP, vn(2027, 3, 10))).resolves.toMatchObject({ balanceVnd: 50_000n, arrearsVnd: 0n });
    expect(memory.settlements.size).toBe(0);
    expect(memory.ledger).toHaveLength(before);
    await expect(service.lockSettledWalletAt({ query: async () => ({ rows: [{ now_ms: String(vn(2027, 3, 10)) }], rowCount: 1 }) } as unknown as TransactionContext, SHOP)).resolves.toBeDefined();
    expect(memory.settlements.size).toBe(0);
  });

  it('a shop with no wallet yet is created at zero and settles nothing', async () => {
    const { memory, service } = setup();
    await service.overview(context, SHOP, JAN(2));
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 0n });
    expect(memory.settlements.size).toBe(0);
  });
});

describe('Backlog G3: the promotion level of a month is frozen, a zero too', () => {
  it('a month decided at level 0 stays at 0 when the Owner raises the level in the middle of it', async () => {
    const { memory, service } = setup({ shopMonthlyPromoVnd: 0n });
    expect((await service.overview(context, SHOP, DEC(5))).promoRemainingVnd).toBe(0n);
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 0n, used: 0n });
    memory.params = { ...memory.params, shopMonthlyPromoVnd: 9_000n };
    expect((await service.overview(context, SHOP, DEC(20))).promoRemainingVnd).toBe(0n);
    for (const id of ['a', 'b']) await service.accrueForCompletedOrder(context, { shopId: SHOP, orderId: id, nowMs: DEC(21) });
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.settlements.get('2026-12-01')).toMatchObject({ fromPromo: 0n, arrearsOut: 20_000n });
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 0n });
    expect((await service.overview(context, SHOP, JAN(2))).promoRemainingVnd).toBe(9_000n);
  });

  it('a month closed without any decision inside it is settled at the level configured at the settlement, a zero level included, and then fixed', async () => {
    const { memory, service } = setup({ shopMonthlyPromoVnd: 0n });
    await service.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'a', nowMs: DEC(5) });
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.buckets.get('2026-12-01')).toMatchObject({ granted: 0n, used: 0n });
    expect(memory.settlements.get('2026-12-01')).toMatchObject({ fromPromo: 0n, arrearsOut: 10_000n });
  });

  it('a free month (fee 0 or the free window) creates no bucket', async () => {
    const { memory, service } = setup({ shopFeePerOrderVnd: 0n });
    await service.overview(context, SHOP, DEC(5));
    expect(memory.buckets.size).toBe(0);
  });
});

describe('Backlog G3: the balance ceiling for a credit, checked before anything is written', () => {
  it('a refund or a top-up that would pass the ceiling is TOPUP_WALLET_LIMIT_EXCEEDED, not "insufficient"', async () => {
    const { memory, service } = setup();
    memory.fund(MAX - 5n);
    const wallet = memory.wallet!;
    expect(() => service.assertCreditFits(wallet, 5n)).not.toThrow();
    expect(() => service.assertCreditFits(wallet, 6n)).toThrow(AppError);
    expect(() => service.assertCreditFits(wallet, 6n)).toThrow(expect.objectContaining({ code: 'TOPUP_WALLET_LIMIT_EXCEEDED' }) as never);
    const ledgerBefore = memory.ledger.length;
    await expect(service.postWithdrawalEntry(context, wallet, { kind: 'WITHDRAW_REFUND', withdrawalId: 'w', amountVnd: 6n })).rejects.toMatchObject({ code: 'TOPUP_WALLET_LIMIT_EXCEEDED' });
    expect(memory.ledger).toHaveLength(ledgerBefore);
    await expect(service.postWithdrawalEntry(context, wallet, { kind: 'WITHDRAW_DEBIT', withdrawalId: 'w', amountVnd: MAX })).rejects.toMatchObject({ code: 'WITHDRAWAL_INSUFFICIENT_AVAILABLE' });
  });

  it('the cancel and the Admin "certainly not sent" check the ceiling BEFORE the closed months are settled (no settlement row is left by a refused refund)', async () => {
    const { memory, complete, service } = setup();
    memory.fund(MAX - 5n);
    await complete('dec', DEC(5));
    const locked = await service.lockWalletOnly(context, SHOP);
    expect(() => service.assertCreditFits(locked, 6n)).toThrow();
    expect(memory.settlements.size).toBe(0);
    const settled = await service.settleLocked(context, locked, JAN(2));
    expect(memory.settlements.size).toBe(1);
    expect(settled.balanceVnd).toBe(MAX - 5n - 10_000n);
  });

  it('a top-up that would pass the ceiling is refused before the settlement writes anything', async () => {
    const { memory, complete, service } = setup();
    memory.fund(MAX - 5n);
    await complete('dec', DEC(5));
    memory.request = { requestId: 'request-1', walletId: 'wallet-1', amountRequestedVnd: 6n, state: 'PENDING', version: 1n };
    const outcome = await service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: 'request-1', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 6n, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: JAN(2) });
    expect(outcome).toEqual({ kind: 'wallet_limit' });
    expect(memory.settlements.size).toBe(0);
    expect(memory.ledger).toHaveLength(1);
  });
});

describe('Debt carried through months without any order is offered to each closed month, in order', () => {
  const APR = (d: number) => vn(2027, 4, d);

  it('arrears 200000 and a 100000 monthly promotion: untouched until April, February and March each pay once and the debt is 0', async () => {
    const { memory, complete, service } = setup({ shopFeePerOrderVnd: 100_000n, shopMonthlyPromoVnd: 100_000n });
    for (const id of ['a', 'b', 'c']) await complete(id, JAN(5));
    await service.overview(context, SHOP, vn(2027, 2, 1, 0));
    expect(memory.wallet?.arrearsVnd).toBe(200_000n);
    const overview = await service.overview(context, SHOP, APR(2));
    expect(overview.arrearsVnd).toBe(0n);
    expect(memory.settlements.get('2027-02-01')).toEqual({ accrued: 0n, arrearsIn: 200_000n, fromMain: 0n, fromPromo: 100_000n, arrearsOut: 100_000n });
    expect(memory.settlements.get('2027-03-01')).toEqual({ accrued: 0n, arrearsIn: 100_000n, fromMain: 0n, fromPromo: 100_000n, arrearsOut: 0n });
    expect(memory.buckets.get('2027-02-01')).toMatchObject({ used: 100_000n });
    expect(memory.buckets.get('2027-03-01')).toMatchObject({ used: 100_000n });
  });

  it('stops as soon as the debt is 0: later idle months get no settlement and no bucket', async () => {
    const { memory, complete, service } = setup({ shopFeePerOrderVnd: 100_000n, shopMonthlyPromoVnd: 100_000n });
    for (const id of ['a', 'b']) await complete(id, JAN(5));
    await service.overview(context, SHOP, vn(2027, 8, 2));
    expect([...memory.settlements.keys()]).toEqual(['2027-01-01', '2027-02-01']);
    expect(memory.wallet?.arrearsVnd).toBe(0n);
    expect(memory.buckets.has('2027-03-01')).toBe(false);
  });

  it('a fee month never touched since December leads on into the idle months that follow it', async () => {
    const { memory, complete, service } = setup({ shopFeePerOrderVnd: 100_000n, shopMonthlyPromoVnd: 100_000n });
    for (const id of ['a', 'b', 'c']) await complete(id, DEC(5));
    await service.overview(context, SHOP, APR(2));
    expect([...memory.settlements.keys()]).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
    expect(memory.wallet?.arrearsVnd).toBe(0n);
  });
});

describe('Backlog G3: one lock order on every shop wallet path (the wallet row, then the promotion bucket, then the request)', () => {
  it('an overview that creates the bucket locks the wallet first', async () => {
    const { memory, service } = setup({ shopMonthlyPromoVnd: 5_000n });
    memory.fund(1n);
    memory.log.length = 0;
    await service.overview(context, SHOP, DEC(5));
    expect(memory.log.indexOf('wallet')).toBe(0);
    expect(memory.log.indexOf('bucket')).toBeGreaterThan(memory.log.indexOf('wallet'));
  });

  it('a settlement that spends the closed month promotion takes the wallet, then that bucket', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 5_000n });
    await complete('dec', DEC(5));
    memory.log.length = 0;
    await service.overview(context, SHOP, JAN(1, 0));
    expect(memory.log[0]).toBe('wallet');
    expect(memory.log.indexOf('bucket')).toBeGreaterThan(0);
  });

  it('a top-up credit locks the wallet, then the request, then settles (buckets last)', async () => {
    const { memory, complete, service } = setup({ shopMonthlyPromoVnd: 5_000n });
    await complete('dec', DEC(5));
    memory.request = { requestId: 'request-1', walletId: 'wallet-1', amountRequestedVnd: 100_000n, state: 'PENDING', version: 1n };
    memory.log.length = 0;
    await service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: 'request-1', bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: 't', amountVnd: 100_000n, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: JAN(2) });
    expect(memory.log.slice(0, 2)).toEqual(['wallet', 'request']);
    expect(memory.log.indexOf('bucket')).toBeGreaterThan(1);
    expect(memory.log.indexOf('topup')).toBeGreaterThan(memory.log.indexOf('bucket'));
  });
});

describe('SHOP_FEE_ENABLED switch', () => {
  it('OFF with a positive fee per order: a shop with no wallet row and no money still accepts, and no fee accrues', async () => {
    const { memory, complete, can } = setup({}, undefined, false);
    expect(await can(DEC(5))).toBe(true);
    await expect(complete('o1', DEC(5))).resolves.toBe(0n);
    expect(memory.accruals.size).toBe(0);
    expect(memory.buckets.size).toBe(0);
  });

  it('OFF: the gate without an instant also accepts and reports a zero fee, a free month and no bucket', async () => {
    const { memory, service } = setup({}, undefined, false);
    await expect(service.canAcceptOrders(clockContext(memory, DEC(5)), SHOP)).resolves.toBe(true);
    const overview = await service.overview(context, SHOP, DEC(5));
    expect(overview).toMatchObject({ feeFreeNow: true, feePerOrderVnd: 0n, canAcceptOrders: true, balanceVnd: 0n });
    expect(memory.buckets.size).toBe(0);
  });

  it('OFF ignores SHOP_FEE_FREE_UNTIL that has already ended', async () => {
    const { memory, complete, can } = setup({}, DEC(10), false);
    await expect(complete('late', DEC(20))).resolves.toBe(0n);
    expect(await can(DEC(20))).toBe(true);
    expect(memory.accruals.size).toBe(0);
  });

  it('ON again: the debt cap rule returns (fee accrues, and unbacked debt at the cap blocks)', async () => {
    const { memory, complete, can } = setup({ shopDebtCapVnd: 10_000n }, undefined, true);
    expect(await can(DEC(5))).toBe(true);
    await expect(complete('o1', DEC(5))).resolves.toBe(10_000n);
    expect(memory.accruals.has('o1')).toBe(true);
    expect(await can(DEC(5))).toBe(false);
    const overview = await setup({}, undefined, true).service.overview(context, SHOP, DEC(5));
    expect(overview.feePerOrderVnd).toBe(10_000n);
    expect(overview.feeFreeNow).toBe(false);
  });

  it('OFF keeps a debt written while ON: settled once across the month, 20.000 stays owed, a top-up lands and no new fee accrues', async () => {
    const on = setup({}, undefined, true);
    on.memory.fund(10_000n);
    for (const id of ['a', 'b', 'c']) await on.complete(id, DEC(5));
    const off = new ShopWalletService(
      on.memory.asRepository(),
      new ShopFeeFreeWindow({ shopFeeEnabled: false } as never),
      { feeParameters: async () => on.memory.params } as unknown as WalletFeeParametersRepository,
      { bankRecordExists: async () => false, receivingAccountSharedLock: async () => true } as unknown as TopupAutoLookupRepository,
      { hasReachableOwner: async () => true } as unknown as ShopEligibilityReader,
      idleReminders(new ShopFeeFreeWindow({ shopFeeEnabled: false } as never)),
    );
    const first = await off.overview(context, SHOP, JAN(2));
    expect(first).toMatchObject({ balanceVnd: 0n, arrearsVnd: 20_000n, feePerOrderVnd: 0n, feeFreeNow: true, canAcceptOrders: true });
    const second = await off.overview(context, SHOP, JAN(3));
    expect(second).toMatchObject({ balanceVnd: 0n, arrearsVnd: 20_000n });
    expect([...on.memory.accruals.values()].reduce((sum, row) => sum + row.amount, 0n)).toBe(30_000n);
    expect(on.memory.ledger.filter((entry) => entry.kind === 'MONTH_DEBIT')).toHaveLength(1);
    expect(on.memory.ledger.filter((entry) => entry.kind === 'MONTH_DEBIT')[0]?.delta).toBe(-10_000n);
    on.memory.fund(5_000n);
    await expect(off.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'new', nowMs: JAN(4) })).resolves.toBe(0n);
    const afterTopup = await off.overview(context, SHOP, JAN(4));
    expect(afterTopup).toMatchObject({ balanceVnd: 5_000n, arrearsVnd: 20_000n });
    expect(on.memory.accruals.size).toBe(3);
  });
});

describe('SHOP_FEE_ENABLED off with a debt cap: no cap, no accrual, no arrears collection', () => {
  const MAX = 9_007_199_254_740_991n;
  const pair = (params: Partial<FeeParameters> = {}) => {
    const on = setup({ shopDebtCapVnd: 20_000n, ...params }, undefined, true);
    const make = (enabled: boolean) =>
      new ShopWalletService(
        on.memory.asRepository(),
        new ShopFeeFreeWindow({ shopFeeEnabled: enabled } as never),
        { feeParameters: async () => on.memory.params } as unknown as WalletFeeParametersRepository,
        { bankRecordExists: async () => false, receivingAccountSharedLock: async () => true } as unknown as TopupAutoLookupRepository,
        { hasReachableOwner: async () => true } as unknown as ShopEligibilityReader,
      idleReminders(new ShopFeeFreeWindow({ shopFeeEnabled: enabled } as never)),
      );
    return { memory: on.memory, on: make(true), off: make(false) };
  };
  const credit = (service: ShopWalletService, memory: MemoryShopWallets, amount: bigint, tx: string, at = JAN(2)) => {
    memory.request = { requestId: `r-${tx}`, walletId: 'wallet-1', amountRequestedVnd: amount, state: 'PENDING', version: 1n };
    return service.creditTopupFromBank(context, { walletId: 'wallet-1', requestId: `r-${tx}`, bankId: 'SEPAY', systemAccountId: 's', canonicalTransactionId: tx, amountVnd: amount, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: at });
  };
  const indebt = async (service: ShopWalletService, count: number) => {
    for (let i = 0; i < count; i += 1) await service.accrueForCompletedOrder(context, { shopId: SHOP, orderId: `d${i}`, nowMs: DEC(5) });
    await service.overview(context, SHOP, JAN(1, 0));
  };

  it('an empty shop with cap > 0 and no wallet accepts, reports can_accept_orders true, and writes no wallet, accrual or bucket', async () => {
    const { memory, off } = pair();
    await expect(off.canAcceptOrders(context, SHOP, DEC(5))).resolves.toBe(true);
    await expect(off.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'o1', nowMs: DEC(5) })).resolves.toBe(0n);
    expect(memory.wallet).toBeUndefined();
    expect(memory.accruals.size).toBe(0);
    expect(memory.buckets.size).toBe(0);
  });

  it('unbacked debt at or above the cap does not block while the switch is off, but blocks again once it is on', async () => {
    const { memory, on, off } = pair();
    await indebt(on, 5);
    expect(memory.wallet).toMatchObject({ arrearsVnd: 50_000n });
    await expect(off.canAcceptOrders(context, SHOP, JAN(3))).resolves.toBe(true);
    await expect(off.overview(context, SHOP, JAN(3))).resolves.toMatchObject({ canAcceptOrders: true, feeFreeNow: true, feePerOrderVnd: 0n, arrearsVnd: 50_000n, debtCapVnd: 20_000n });
    await expect(on.canAcceptOrders(context, SHOP, JAN(3))).resolves.toBe(false);
    await expect(on.overview(context, SHOP, JAN(3))).resolves.toMatchObject({ canAcceptOrders: false });
  });

  it('a top-up with arrears pays nothing: no payment row, no ARREARS_DEBIT, balance is the whole credit and the arrears stay shown', async () => {
    const { memory, on, off } = pair();
    await indebt(on, 2);
    await expect(credit(off, memory, 100_000n, 't1')).resolves.toMatchObject({ kind: 'credited' });
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: 20_000n });
    expect(memory.payments).toEqual([]);
    expect(memory.ledger.some((entry) => entry.kind === 'ARREARS_DEBIT')).toBe(false);
    expect(memory.ledger[memory.ledger.length - 1]).toEqual({ kind: 'TOPUP', delta: 100_000n, after: 100_000n });
    await expect(off.overview(context, SHOP, JAN(2))).resolves.toMatchObject({ arrearsVnd: 20_000n, balanceVnd: 100_000n, canAcceptOrders: true });
  });

  it('the same top-up with the switch on still pays the arrears at once (as before)', async () => {
    const { memory, on } = pair();
    await indebt(on, 2);
    await credit(on, memory, 100_000n, 't1');
    expect(memory.wallet).toMatchObject({ balanceVnd: 80_000n, arrearsVnd: 0n });
    expect(memory.payments).toEqual([{ amount: 20_000n, before: 20_000n, after: 0n }]);
  });

  it('a top-up inside an open SHOP_FEE_FREE_UNTIL window collects nothing either, and one after it collects again', async () => {
    const { memory, on } = pair();
    await indebt(on, 2);
    const windowed = new ShopWalletService(
      memory.asRepository(),
      new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: JAN(10) } } as never),
      { feeParameters: async () => memory.params } as unknown as WalletFeeParametersRepository,
      { bankRecordExists: async () => false, receivingAccountSharedLock: async () => true } as unknown as TopupAutoLookupRepository,
      { hasReachableOwner: async () => true } as unknown as ShopEligibilityReader,
      idleReminders(new ShopFeeFreeWindow({ shopFeeEnabled: true, shopFeeFree: { untilMs: JAN(10) } } as never)),
    );
    await credit(windowed, memory, 100_000n, 't1', JAN(5));
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: 20_000n });
    await credit(windowed, memory, 100_000n, 't2', JAN(11));
    expect(memory.wallet).toMatchObject({ balanceVnd: 180_000n, arrearsVnd: 0n });
  });

  it('switch off then on in the middle of a month neither loses nor duplicates a fee already accrued', async () => {
    const { memory, on, off } = pair({ shopDebtCapVnd: 0n });
    await on.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'a', nowMs: DEC(5) });
    await expect(off.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'b', nowMs: DEC(6) })).resolves.toBe(0n);
    await expect(off.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'a', nowMs: DEC(6) })).resolves.toBe(0n);
    await expect(on.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'c', nowMs: DEC(7) })).resolves.toBe(10_000n);
    await expect(on.accrueForCompletedOrder(context, { shopId: SHOP, orderId: 'a', nowMs: DEC(7) })).resolves.toBe(0n);
    expect([...memory.accruals.keys()].sort()).toEqual(['a', 'c']);
    await expect(on.overview(context, SHOP, DEC(8))).resolves.toMatchObject({ currentMonthFeesVnd: 20_000n });
  });

  it('a second run of the same top-up and a notification replay change nothing while the switch is off', async () => {
    const { memory, on, off } = pair();
    await indebt(on, 2);
    await credit(off, memory, 100_000n, 't1');
    const after = memory.snapshot();
    await expect(credit(off, memory, 100_000n, 't1')).resolves.toMatchObject({ kind: 'bank_record_exists' });
    expect(memory.payments).toEqual([]);
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: 20_000n });
    expect((memory.snapshot() as { ledger: unknown }).ledger).toEqual((after as { ledger: unknown }).ledger);
  });

  it('a failure in the middle of a top-up rolls back whole and leaves arrears untouched', async () => {
    const { memory, on, off } = pair();
    await indebt(on, 2);
    memory.failOn = 'TOPUP';
    const before = memory.snapshot();
    await expect(memory.transaction(() => credit(off, memory, 100_000n, 't1'))).rejects.toThrow('forced failure');
    expect(memory.snapshot()).toEqual(before);
    expect(memory.wallet).toMatchObject({ balanceVnd: 0n, arrearsVnd: 20_000n });
  });

  it('arrears near the safe integer limit stay exact: a small top-up changes only the balance', async () => {
    const { memory, off } = pair();
    memory.wallet = { walletId: 'wallet-1', shopId: SHOP, balanceVnd: 0n, arrearsVnd: MAX - 1n, version: 1n };
    memory.params = { ...memory.params, shopDebtCapVnd: MAX };
    await credit(off, memory, 100_000n, 't1');
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: MAX - 1n });
    await expect(off.overview(context, SHOP, JAN(2))).resolves.toMatchObject({ canAcceptOrders: true, arrearsVnd: MAX - 1n });
    expect(memory.payments).toEqual([]);
  });

  it('a second bank record for an already confirmed request is refused and changes nothing', async () => {
    const { memory, on, off } = pair();
    await indebt(on, 2);
    await credit(off, memory, 100_000n, 'x1');
    const input = { walletId: 'wallet-1', requestId: 'r-x1', bankId: 'SEPAY', systemAccountId: 's', amountVnd: 100_000n, receivedAtIso: '2027-01-02T00:00:00Z', nowMs: JAN(2) };
    await expect(off.creditTopupFromBank(context, { ...input, canonicalTransactionId: 'x2' })).resolves.toMatchObject({ kind: 'not_pending' });
    expect(memory.wallet).toMatchObject({ balanceVnd: 100_000n, arrearsVnd: 20_000n });
    expect(memory.payments).toEqual([]);
  });
});
