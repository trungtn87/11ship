import { describe, expect, it } from '@jest/globals';
import { ClientActor, ClientSessionAuthority } from '../accounts/client-auth/client-session-authority';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { NotificationInboxService } from './notification-inbox-service';
import { NotificationRecipients } from './notification-recipients';
import { NotificationRow } from './notification-repository';

const ME = '11111111-1111-4111-8111-111111111111';
const SOMEONE = '22222222-2222-4222-8222-222222222222';
const MY_SHOP = 'cccccccc-0000-4000-8000-000000000001';
const OTHER_SHOP = 'cccccccc-0000-4000-8000-000000000002';
const PERSONAL_ORDER = 'bbbbbbbb-0000-4000-8000-000000000001';
const SHOP_ORDER = 'bbbbbbbb-0000-4000-8000-000000000002';
const STRANGER_ORDER = 'bbbbbbbb-0000-4000-8000-000000000003';
const PERSONAL_CALL = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHOP_DIRECT = 'aaaaaaaa-0000-4000-8000-000000000002';
const SHOP_ORDER_DELIVERY = 'aaaaaaaa-0000-4000-8000-000000000003';
const STRANGER_CALL = 'aaaaaaaa-0000-4000-8000-000000000004';
const MY_COMPLAINT = 'eeeeeeee-0000-4000-8000-000000000001';
const SHOP_COMPLAINT = 'eeeeeeee-0000-4000-8000-000000000002';

const ORDERS: Record<string, { customerUserId: string; shopId: string; status: string; endedAtMs: null }> = {
  [PERSONAL_ORDER]: { customerUserId: ME, shopId: OTHER_SHOP, status: 'PREPARING', endedAtMs: null },
  [SHOP_ORDER]: { customerUserId: SOMEONE, shopId: MY_SHOP, status: 'PREPARING', endedAtMs: null },
  [STRANGER_ORDER]: { customerUserId: SOMEONE, shopId: OTHER_SHOP, status: 'PREPARING', endedAtMs: null },
};

const DELIVERIES: Record<string, { source: string; shopId: string | null; requestedBy: string; state: string; orderId: string | null }> = {
  [PERSONAL_CALL]: { source: 'CUSTOMER', shopId: null, requestedBy: ME, state: 'waiting_driver', orderId: null },
  [SHOP_DIRECT]: { source: 'DIRECT', shopId: MY_SHOP, requestedBy: ME, state: 'waiting_driver', orderId: null },
  [SHOP_ORDER_DELIVERY]: { source: 'ORDER', shopId: MY_SHOP, requestedBy: ME, state: 'accepted', orderId: SHOP_ORDER },
  [STRANGER_CALL]: { source: 'CUSTOMER', shopId: null, requestedBy: SOMEONE, state: 'waiting_driver', orderId: null },
};

const COMPLAINTS: Record<string, { complaintId: string; submitterUserId: string; submitterRole: string; shopId: string; driverId: null; status: string }> = {
  [MY_COMPLAINT]: { complaintId: MY_COMPLAINT, submitterUserId: ME, submitterRole: 'CUSTOMER', shopId: OTHER_SHOP, driverId: null, status: 'OPEN' },
  [SHOP_COMPLAINT]: { complaintId: SHOP_COMPLAINT, submitterUserId: SOMEONE, submitterRole: 'CUSTOMER', shopId: MY_SHOP, driverId: null, status: 'OPEN' },
};

function open(targetType: string, targetId: string, activeRole: 'CUSTOMER' | 'SHOP', audienceAware = true, roles: readonly string[] = ['CUSTOMER', 'SHOP']) {
  const context = { query: async () => ({ rows: [{ now_ms: 1767225600000 }] }) } as unknown as TransactionContext;
  const shopOwnerOf = (shopId: string) => (shopId === MY_SHOP ? ME : SOMEONE);
  const recipients = new NotificationRecipients(
    {
      ownerUserIdOfShop: async (_c: unknown, shopId: string) => shopOwnerOf(shopId),
      isOwnerOfShop: async (_c: unknown, shopId: string, userId: string) => shopOwnerOf(shopId) === userId,
    } as never,
    {} as never,
    { findById: async (_c: unknown, id: string) => DELIVERIES[id] } as never,
    {} as never,
    {} as never,
    {} as never,
    { findById: async (_c: unknown, id: string) => COMPLAINTS[id], partyMayRead: async () => true } as never,
    { findById: async (_c: unknown, id: string) => ORDERS[id] } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const row = { notificationId: 'n-1', seq: 1, app: 'FOOD', kind: 'ORDER_UPDATE', targetType, targetId, validUntilMs: null } as unknown as NotificationRow;
  const actor = { userId: ME, sessionId: 's', app: 'FOOD', platform: 'ANDROID', expiresAtMs: 0, storedActiveRole: activeRole } as unknown as ClientActor;
  const service = new NotificationInboxService(
    { withTransaction: async (fn: (c: TransactionContext) => Promise<unknown>) => fn(context) } as unknown as TransactionManager,
    { lock: async () => actor } as unknown as ClientSessionAuthority,
    { findNotification: async () => row, markRead: async () => 1 } as never,
    recipients,
    {} as never,
    {} as never,
    { hasRole: async (_c: unknown, userId: string, role: string) => userId === ME && roles.includes(role) } as never,
  );
  return service.open({} as never, row.notificationId, audienceAware);
}

describe('11Food notice access follows the relation to the order, not the active role', () => {
  it.each(['CUSTOMER', 'SHOP'] as const)('opens a personal order as CUSTOMER while the active role is %s', async (role) => {
    expect(await open('ORDER', PERSONAL_ORDER, role)).toMatchObject({ outcome: 'OK', audience: 'CUSTOMER', target: { type: 'ORDER', id: PERSONAL_ORDER } });
  });

  it.each(['CUSTOMER', 'SHOP'] as const)('opens an order of the own shop as SHOP while the active role is %s', async (role) => {
    expect(await open('ORDER', SHOP_ORDER, role)).toMatchObject({ outcome: 'OK', audience: 'SHOP', target: { type: 'ORDER', id: SHOP_ORDER } });
  });

  it.each(['CUSTOMER', 'SHOP'] as const)('opens a personal call as CUSTOMER while the active role is %s', async (role) => {
    expect(await open('DELIVERY', PERSONAL_CALL, role)).toMatchObject({ outcome: 'OK', audience: 'CUSTOMER', target: { type: 'DELIVERY', id: PERSONAL_CALL } });
  });

  it('opens a shop delivery as SHOP and follows an order delivery to its order', async () => {
    expect(await open('DELIVERY', SHOP_DIRECT, 'CUSTOMER')).toMatchObject({ outcome: 'OK', audience: 'SHOP', target: { type: 'DELIVERY', id: SHOP_DIRECT } });
    expect(await open('DELIVERY', SHOP_ORDER_DELIVERY, 'CUSTOMER')).toMatchObject({ outcome: 'OK', audience: 'SHOP', target: { type: 'ORDER', id: SHOP_ORDER } });
  });

  it('tells a personal complaint from a complaint against the own shop', async () => {
    expect(await open('COMPLAINT', MY_COMPLAINT, 'SHOP')).toMatchObject({ outcome: 'OK', audience: 'CUSTOMER' });
    expect(await open('COMPLAINT', SHOP_COMPLAINT, 'CUSTOMER')).toMatchObject({ outcome: 'OK', audience: 'SHOP' });
  });

  it('gives nothing about an order or call of somebody else', async () => {
    expect(await open('ORDER', STRANGER_ORDER, 'SHOP')).toMatchObject({ outcome: 'NO_ACCESS', target: null, audience: null, delivery_state: null });
    expect(await open('DELIVERY', STRANGER_CALL, 'CUSTOMER')).toMatchObject({ outcome: 'NO_ACCESS', target: null, audience: null });
  });

  it.each([
    ['ORDER', PERSONAL_ORDER],
    ['DELIVERY', PERSONAL_CALL],
    ['COMPLAINT', MY_COMPLAINT],
  ])('gives nothing about a personal %s to an account without the CUSTOMER role', async (type, id) => {
    expect(await open(type, id, 'SHOP', true, ['SHOP'])).toMatchObject({ outcome: 'NO_ACCESS', target: null, audience: null, delivery_state: null, object_state: null });
  });

  it.each([
    ['ORDER', SHOP_ORDER],
    ['DELIVERY', SHOP_DIRECT],
    ['DELIVERY', SHOP_ORDER_DELIVERY],
    ['COMPLAINT', SHOP_COMPLAINT],
  ])('gives nothing about a shop %s to an account without the SHOP role', async (type, id) => {
    expect(await open(type, id, 'SHOP', true, ['CUSTOMER'])).toMatchObject({ outcome: 'NO_ACCESS', target: null, audience: null, delivery_state: null, object_state: null });
  });

  it('opens a personal order for a customer without a shop', async () => {
    expect(await open('ORDER', PERSONAL_ORDER, 'CUSTOMER', true, ['CUSTOMER'])).toMatchObject({ outcome: 'OK', audience: 'CUSTOMER' });
  });

  it('keeps the role based answer, without an audience, for an app that does not ask for it', async () => {
    expect(await open('ORDER', PERSONAL_ORDER, 'SHOP', false)).toMatchObject({ outcome: 'NO_ACCESS' });
    const asCustomer = await open('ORDER', PERSONAL_ORDER, 'CUSTOMER', false);
    expect(asCustomer).toMatchObject({ outcome: 'OK' });
    expect(asCustomer).not.toHaveProperty('audience');
  });
});

describe('11Food shop debt reminder access follows the wallet to its shop owner', () => {
  const WALLET = 'dddddddd-0000-4000-8000-000000000001';
  const OWNED_SHOP = 'cccccccc-0000-4000-8000-0000000000a1';
  const FOREIGN_WALLET = 'dddddddd-0000-4000-8000-000000000002';
  const FOREIGN_SHOP = 'cccccccc-0000-4000-8000-0000000000a2';

  function openReminder(userId: string, walletId: string | null) {
    const shopOfWallet: Record<string, string> = { [WALLET]: OWNED_SHOP, [FOREIGN_WALLET]: FOREIGN_SHOP };
    const context = {
      query: async (sql: string, params: string[] = []) => {
        if (!sql.includes('app.shop_wallets')) {
          return { rows: [{ now_ms: 1767225600000 }] };
        }
        const shopId = shopOfWallet[params[0] ?? ''];
        return { rows: shopId === undefined ? [] : [{ shop_id: shopId }] };
      },
    } as unknown as TransactionContext;
    const recipients = new NotificationRecipients(
      { ownerUserIdOfShop: async (_c: unknown, shopId: string) => (shopId === OWNED_SHOP ? ME : SOMEONE) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const row = { notificationId: 'n-2', seq: 1, app: 'FOOD', kind: 'SHOP_DEBT_REMINDER', targetType: 'WALLET_TXN', targetId: walletId, validUntilMs: null } as unknown as NotificationRow;
    const actor = { userId, sessionId: 's', app: 'FOOD', platform: 'ANDROID', expiresAtMs: 0, storedActiveRole: 'SHOP' } as unknown as ClientActor;
    const service = new NotificationInboxService(
      { withTransaction: async (fn: (c: TransactionContext) => Promise<unknown>) => fn(context) } as unknown as TransactionManager,
      { lock: async () => actor } as unknown as ClientSessionAuthority,
      { findNotification: async () => row, markRead: async () => 1 } as never,
      recipients,
      {} as never,
      {} as never,
      { hasRole: async () => true } as never,
    );
    return service.open({} as never, row.notificationId, true);
  }

  it('lets the owner of the shop behind the wallet open it', async () => {
    expect(await openReminder(ME, WALLET)).toMatchObject({ outcome: 'ENDED' });
  });

  it('gives nothing to another user, for a wallet of another shop, an unknown wallet or a missing target', async () => {
    for (const result of [await openReminder(SOMEONE, WALLET), await openReminder(ME, FOREIGN_WALLET), await openReminder(ME, 'dddddddd-0000-4000-8000-0000000000ff'), await openReminder(ME, null)]) {
      expect(result).toMatchObject({ outcome: 'NO_ACCESS', target: null });
    }
  });
});
