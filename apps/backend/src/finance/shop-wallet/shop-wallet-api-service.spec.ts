import { describe, expect, it, jest } from '@jest/globals';
import { overviewView, ShopWalletApiService } from './shop-wallet-api-service';
import { parseCreateShopTopupBody } from './shop-wallet.controller';
import { ShopWalletOverview } from './shop-wallet-service';

const base: ShopWalletOverview = {
  balanceVnd: 10_000n,
  arrearsVnd: 20_000n,
  currentMonthKey: '2026-12-01',
  currentMonthFeesVnd: 60_000n,
  owedVnd: 80_000n,
  promoRemainingVnd: 30_000n,
  feePerOrderVnd: 1_000n,
  feeFreeNow: false,
  canAcceptOrders: true,
  topupMinVnd: 100_000n,
  debtCapVnd: 50_000n,
  availableAfterDebtVnd: -70_000n,
};

describe('shop wallet overview view', () => {
  it('exposes the cap, owed = arrears + month fees and available_after_debt = balance - owed, signed', () => {
    expect(overviewView(base)).toMatchObject({ debt_cap_vnd: 50_000, owed_vnd: 80_000, available_after_debt_vnd: -70_000, can_accept_orders: true, arrears_vnd: 20_000, month_fees_vnd: 60_000 });
  });

  it('keeps every amount an exact integer at the safe limit', () => {
    const view = overviewView({ ...base, balanceVnd: 0n, owedVnd: 9_007_199_254_740_991n, availableAfterDebtVnd: -9_007_199_254_740_991n, debtCapVnd: 0n });
    expect(view.owed_vnd).toBe(9_007_199_254_740_991);
    expect(view.available_after_debt_vnd).toBe(-9_007_199_254_740_991);
    expect(view.debt_cap_vnd).toBe(0);
  });
});

describe('shop wallet e-invoice buyer', () => {
  const PERSONAL = { type: 'personal', name: 'Nguyễn Văn A', national_id: '012345678901', address: '1 Lê Lợi' };

  function service(record: ReturnType<typeof jest.fn>, executed: unknown[]) {
    const executor = {
      execute: async (request: { logicalRequest: unknown }, work: (context: unknown) => Promise<{ payload: unknown }>) => {
        executed.push(request.logicalRequest);
        return { payload: (await work({})).payload };
      },
    };
    const actors = { shopWriter: async () => ({ actor: { userId: 'user-1' }, shop: { shopId: 'shop-1' } }) };
    const wallets = {
      createTopupRequest: async () => ({ requestId: 'request-1', amountRequestedVnd: 100_000n, state: 'PENDING', version: 1n, transferCode: 'NAP1', createdAtMs: 0 }),
      overview: async () => base,
    };
    const buyers = { record, promptState: async () => ({ invoice_prompt_enabled: true, last_invoice_buyer: null }) };
    const transactions = { withTransaction: async (work: (context: unknown) => unknown) => work({}) };
    const accounts = { listReceivingAccounts: async () => [{}] };
    return new ShopWalletApiService(transactions as never, executor as never, actors as never, wallets as never, {} as never, accounts as never, buyers as never);
  }

  it('records the buyer under the shop and the creating user, and fingerprints it in the idempotency request', async () => {
    const record = jest.fn();
    const executed: unknown[] = [];
    const { invoiceBuyer } = parseCreateShopTopupBody({ amount_vnd: 100_000, invoice_buyer: PERSONAL });
    await service(record, executed).createRequest({ userId: 'user-1' } as never, 100_000, invoiceBuyer, 'key');
    expect(record).toHaveBeenCalledWith({}, { kind: 'SHOP', requestId: 'request-1', ownerId: 'shop-1', userId: 'user-1', buyer: invoiceBuyer });
    expect(executed).toEqual([{ amount_vnd: 100_000, invoice_buyer: PERSONAL }]);
  });

  it('keeps the old logical request when no buyer is sent, and offers the prompt state with the overview', async () => {
    const record = jest.fn();
    const executed: unknown[] = [];
    const wallet = service(record, executed);
    await wallet.createRequest({ userId: 'user-1' } as never, 100_000, undefined, 'key');
    expect(executed).toEqual([{ amount_vnd: 100_000 }]);
    expect(await wallet.overview({ userId: 'user-1' } as never)).toMatchObject({ balance_vnd: 10_000, invoice_prompt_enabled: true, last_invoice_buyer: null });
  });

  it('parses the old body and refuses a bad body as before', () => {
    expect(parseCreateShopTopupBody({ amount_vnd: 100_000 })).toEqual({ amountVnd: 100_000, invoiceBuyer: undefined });
    for (const bad of [null, {}, { amount_vnd: 0 }, { amount_vnd: 1, extra: 1 }]) {
      expect(() => parseCreateShopTopupBody(bad)).toThrow();
    }
  });
});
