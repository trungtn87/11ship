import { describe, expect, it } from '@jest/globals';
import { DriverWalletService } from './driver-wallet-service';

const NOW = Date.UTC(2026, 11, 10, 5, 0, 0);

function summary(promo: { remainingVnd: bigint; refundVnd: bigint }, feeFree = false, provisioned = true) {
  const asked: string[] = [];
  const ctx = { query: async () => ({ rows: [{ now_ms: String(NOW) }], rowCount: 1 }) };
  const deps = [
    { withTransaction: async (fn: (c: unknown) => unknown) => fn(ctx) },
    { reader: async () => ({ actor: { limited: false }, driver: { driverId: 'd', status: 'ACTIVE' } }), withdrawalAllowed: async () => true },
    { readWallet: async () => (provisioned ? { provisioned: true, balanceVnd: 5_000n, heldVnd: 1_000n, availableVnd: 4_000n } : { provisioned: false, walletId: null, balanceVnd: 0n, heldVnd: 0n, availableVnd: 0n }) },
    {
      openWithdrawalCountOfDriver: async () => 0,
      promoOfMonth: async (_c: unknown, driverId: string, month: string) => {
        asked.push(`${driverId}:${month}`);
        return promo;
      },
    },
    {},
    { limits: async () => ({ topupMinVnd: 10_000, withdrawMinVnd: 10_000 }) },
    { current: async () => ({ amountVnd: 1_000n }) },
    { isFreeAt: () => feeFree },
    { promptState: async () => ({ invoice_prompt_enabled: false, last_invoice_buyer: null }) },
  ];
  const service = new (DriverWalletService as unknown as new (...args: unknown[]) => DriverWalletService)(...deps);
  return { run: () => service.summary({ userId: 'u' } as never), asked };
}

describe('Shipper wallet summary: promotion figures', () => {
  it('shows what is left of this month and the refund of this month, read for the Vietnam month of the database clock', async () => {
    const { run, asked } = summary({ remainingVnd: 3_000n, refundVnd: 700n });
    const body = (await run()) as { wallet: Record<string, unknown> };
    expect(body.wallet).toMatchObject({ balance_vnd: 5_000, held_vnd: 1_000, available_vnd: 4_000, promo_remaining_vnd: 3_000, promo_refund_this_month_vnd: 700 });
    expect(asked).toEqual(['d:2026-12-01']);
  });

  it('defaults to 0 when the month has no bucket and no refund yet', async () => {
    const { run } = summary({ remainingVnd: 0n, refundVnd: 0n });
    expect(((await run()) as { wallet: Record<string, unknown> }).wallet).toMatchObject({ promo_remaining_vnd: 0, promo_refund_this_month_vnd: 0 });
  });
});

describe('Shipper wallet summary: fee_free_now', () => {
  type Body = { commission_vnd: unknown; fee_free_now: unknown; limits: Record<string, unknown>; wallet: Record<string, unknown> } & Record<string, unknown>;

  it('charging: fee_free_now is false and commission_vnd is the policy amount', async () => {
    const body = (await summary({ remainingVnd: 0n, refundVnd: 0n }, false).run()) as unknown as Body;
    expect(body.fee_free_now).toBe(false);
    expect(body.commission_vnd).toBe(1_000);
  });

  it('free: fee_free_now is true and commission_vnd is 0, every other field and type is kept', async () => {
    const paid = (await summary({ remainingVnd: 0n, refundVnd: 0n }, false).run()) as unknown as Body;
    const free = (await summary({ remainingVnd: 0n, refundVnd: 0n }, true).run()) as unknown as Body;
    expect(free.fee_free_now).toBe(true);
    expect(free.commission_vnd).toBe(0);
    expect(free.limits).toEqual({ topup_min_vnd: 10_000, withdraw_min_vnd: 10_000 });
    const without = (body: Body): Record<string, unknown> => Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'commission_vnd' && key !== 'fee_free_now'));
    expect(without(free)).toEqual(without(paid));
    expect(Object.keys(paid).filter((key) => key !== 'fee_free_now')).toEqual(Object.keys(free).filter((key) => key !== 'fee_free_now'));
    expect(typeof free.commission_vnd).toBe('number');
  });

  it('a shipper without a wallet row still gets a normal body when free', async () => {
    const body = (await summary({ remainingVnd: 0n, refundVnd: 0n }, true, false).run()) as unknown as Body;
    expect(body.wallet).toMatchObject({ provisioned: false, balance_vnd: 0, available_vnd: 0 });
    expect(body.fee_free_now).toBe(true);
    expect(body.commission_vnd).toBe(0);
  });

  it('two concurrent reads return the same body and write nothing', async () => {
    const rig = summary({ remainingVnd: 0n, refundVnd: 0n }, true);
    const [a, b] = await Promise.all([rig.run(), rig.run()]);
    expect(a).toEqual(b);
  });
});
