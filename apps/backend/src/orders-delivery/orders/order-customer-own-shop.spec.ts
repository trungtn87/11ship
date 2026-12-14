import { describe, expect, it } from '@jest/globals';
import { OrderCustomerService } from './order-customer-service';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OWN_SHOP = 'cccccccc-0000-4000-8000-000000000001';
const OTHER_SHOP = 'cccccccc-0000-4000-8000-000000000002';
const ORDER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const OTHER_ORDER_ID = 'bbbbbbbb-0000-4000-8000-000000000002';

const REACHED = new Error('passed the own shop check');

function fixture() {
  const context = {} as never;
  const transactions = { withTransaction: async (fn: (c: never) => Promise<unknown>) => fn(context) };
  const executor = { execute: async (_options: unknown, work: (c: never) => Promise<unknown>) => work(context) };
  const authority = { lock: async () => ({ userId: OWNER, app: 'FOOD', storedActiveRole: 'SHOP' }), assertNewWorkAllowed: async () => undefined };
  const users = { hasRole: async () => true };
  const stored = (orderId: string) => ({ orderId, customerUserId: OWNER, shopId: orderId === ORDER_ID ? OWN_SHOP : OTHER_SHOP, status: 'PENDING_CONFIRMATION', version: 1 });
  const orders = {
    findByClientRef: async () => undefined,
    placementCounts: async () => ({ open: 0, recent: 0 }),
    findById: async (_c: unknown, orderId: string) => stored(orderId),
    lockById: async (_c: unknown, orderId: string) => stored(orderId),
    findOfCustomer: async (_c: unknown, orderId: string) => ({ orderId, shopId: orderId === ORDER_ID ? OWN_SHOP : OTHER_SHOP }),
  };
  const shopRepo = {
    isOwnerOfShop: async (_c: unknown, shopId: string, userId: string) => shopId === OWN_SHOP && userId === OWNER,
    lockShopShared: async () => {
      throw REACHED;
    },
  };
  const shopReader = { snapshotOfShop: async () => undefined };
  const service = new OrderCustomerService(
    transactions as never,
    executor as never,
    authority as never,
    users as never,
    orders as never,
    {} as never,
    {} as never,
    {} as never,
    shopRepo as never,
    shopReader as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service };
}

const checkout = (shopId: string) =>
  ({
    shopId,
    clientRef: 'dddddddd-0000-4000-8000-000000000001',
    lines: [],
    tipVnd: 0,
    scheduledForMs: null,
    expectedItemsTotalVnd: 0,
    expectedQuote: null,
    note: null,
    deliveryNote: null,
    recipientName: 'A',
    recipientPhone: '+84900000000',
    address: { addressId: null, addressText: 'x', lat: null, lng: null },
  }) as never;

const principal = { userId: OWNER, sessionId: 's' } as never;

const change = { expectedVersion: 1, lines: [], tipVnd: 0, expectedItemsTotalVnd: 0, expectedQuote: null, note: null, deliveryNote: null, recipientName: 'A', recipientPhone: '+84900000000', address: { addressId: null, addressText: 'x', lat: null, lng: null } } as never;

describe('a shop owner cannot order from their own shop', () => {
  it('refuses placing an order', async () => {
    const { service } = fixture();
    await expect(service.place(principal, checkout(OWN_SHOP), 'key', 'req')).rejects.toMatchObject({ code: 'ORDER_OWN_SHOP', status: 409 });
  });

  it('refuses saving a cart', async () => {
    const { service } = fixture();
    await expect(service.replaceCart(principal, { shopId: OWN_SHOP, lines: [], note: null } as never)).rejects.toMatchObject({ code: 'ORDER_OWN_SHOP' });
  });

  it('refuses a checkout preview', async () => {
    const { service } = fixture();
    await expect(service.preview(principal, checkout(OWN_SHOP))).rejects.toMatchObject({ code: 'ORDER_OWN_SHOP' });
  });

  it('refuses reordering an order of the own shop', async () => {
    const { service } = fixture();
    await expect(service.reorder(principal, ORDER_ID, { replaceCart: false } as never, 'key')).rejects.toMatchObject({ code: 'ORDER_OWN_SHOP' });
  });

  it('refuses editing an order that was placed at the own shop', async () => {
    const { service } = fixture();
    await expect(service.edit(principal, ORDER_ID, change, 'key', 'req')).rejects.toMatchObject({ code: 'ORDER_OWN_SHOP', status: 409 });
  });

  it('lets the same owner edit an order at another shop', async () => {
    const { service } = fixture();
    await expect(service.edit(principal, OTHER_ORDER_ID, change, 'key', 'req')).rejects.toBe(REACHED);
  });

  it('lets the same owner order from another shop', async () => {
    const { service } = fixture();
    await expect(service.place(principal, checkout(OTHER_SHOP), 'key', 'req')).rejects.toBe(REACHED);
    await expect(service.replaceCart(principal, { shopId: OTHER_SHOP, lines: [], note: null } as never)).rejects.toMatchObject({ code: 'ORDER_SHOP_NOT_OPEN' });
  });
});
