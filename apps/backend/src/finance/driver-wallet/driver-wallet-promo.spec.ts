import { describe, expect, it } from '@jest/globals';
import { DriverWalletService } from './driver-wallet-service';

// GET /v1/driver/wallet adds two read-only figures (Backlog G3, item 14): the promotion left this month and the promotion refund granted for this month. Defaults 0.

const NOW = Date.UTC(2026, 11, 10, 5, 0, 0);

function summary(promo: { remainingVnd: bigint; refundVnd: bigint }) {
  const asked: string[] = [];
  const ctx = { query: async () => ({ rows: [{ now_ms: String(NOW) }], rowCount: 1 }) };
  const deps = [
    { withTransaction: async (fn: (c: unknown) => unknown) => fn(ctx) },
    { reader: async () => ({ actor: { limited: false }, driver: { driverId: 'd', status: 'ACTIVE' } }), withdrawalAllowed: async () => true },
    { readWallet: async () => ({ provisioned: true, balanceVnd: 5_000n, heldVnd: 1_000n, availableVnd: 4_000n }) },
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
