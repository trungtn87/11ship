import { describe, expect, it, jest } from '@jest/globals';
import { OrderCustomerService } from './order-customer-service';

const principal = { userId: 'customer', sessionId: 'session', activeRole: null, phoneNormalized: '+84900000000', app: 'FOOD' };
const dish = { itemId: 'dish', name: 'Phở', priceVnd: 45000 };
const input = { shopId: 'shop', lines: [{ itemId: dish.itemId, quantity: 2, note: null, expectedPriceVnd: null }], note: null };
const cart = { ...input, lines: [{ ...input.lines[0], name: dish.name }], version: 1 };

function fixture(missingShop = false) {
  const context = {};
  const snapshotOfShop = jest.fn(async (_context: object, shopId: string) => missingShop ? undefined : ({
    shopId, name: 'Quán', status: 'ACTIVE',
    hours: [{ weekday: 1, startMinute: 480, endMinute: 600, endDayOffset: 0 }],
    availability: { evaluatedAt: '2026-12-14T02:00:00.000Z', reason: 'ONLINE' },
  }));
  const upsertCart = jest.fn(async () => cart);
  const service = new OrderCustomerService(
    { withTransaction: async (work: (ctx: object) => Promise<unknown>) => work(context) } as never,
    {} as never,
    { lock: async () => principal } as never,
    { hasRole: async () => true } as never,
    { upsertCart, findCart: async () => cart } as never,
    {} as never,
    {} as never,
    { listPublicItems: async () => [dish] } as never,
    { isOwnerOfShop: async () => false } as never,
    { snapshotOfShop } as never,
    {} as never,
    { estimate: async () => ({ status: 'PRICED', feeVnd: 10000 }) } as never,
    {} as never,
    {} as never,
    { evaluate: async () => ({ publicVisible: true, acceptsOrders: true, availability: { reason: 'ONLINE' } }) } as never,
  );
  return { service, snapshotOfShop, upsertCart, context };
}

describe('customer cart shop snapshot', () => {
  it('reads once per save without a logo and returns the same full cart as a fresh read', async () => {
    const { service, snapshotOfShop, context } = fixture();
    const expected = { cart: {
      next_refresh_ms: 3600000,
      shop: { shop_id: 'shop', name: 'Quán', online: true, reason: 'ONLINE' },
      lines: [{ item_id: 'dish', name: 'Phở', price_vnd: 45000, quantity: 2, note: null, available: true, issue: null }],
      note: null, items_total_vnd: 90000, fee_estimate_vnd: 10000, version: 1,
    } };
    await expect(service.replaceCart(principal, input)).resolves.toStrictEqual(expected);
    expect(snapshotOfShop).toHaveBeenCalledTimes(1);
    expect(snapshotOfShop).toHaveBeenCalledWith(context, input.shopId);
    await expect(service.readCart(principal)).resolves.toStrictEqual(expected);
    await expect(service.readCart(principal)).resolves.toStrictEqual(expected);
    expect(snapshotOfShop).toHaveBeenCalledTimes(3);
  });

  it('keeps the missing shop error and never writes a cart', async () => {
    const { service, snapshotOfShop, upsertCart } = fixture(true);
    await expect(service.replaceCart(principal, input)).rejects.toMatchObject({ code: 'ORDER_SHOP_NOT_OPEN' });
    expect(snapshotOfShop).toHaveBeenCalledTimes(1);
    expect(upsertCart).not.toHaveBeenCalled();
  });
});
