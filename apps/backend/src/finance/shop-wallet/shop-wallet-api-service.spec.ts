import { describe, expect, it } from '@jest/globals';
import { overviewView } from './shop-wallet-api-service';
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
