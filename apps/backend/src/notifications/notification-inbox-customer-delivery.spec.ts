import { describe, expect, it, jest } from '@jest/globals';
import { ClientActor, ClientSessionAuthority } from '../accounts/client-auth/client-session-authority';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { NotificationInboxService } from './notification-inbox-service';
import { NotificationRecipients } from './notification-recipients';
import { NotificationRow } from './notification-repository';

// Regression (11Food bell → "Gọi ship" of a CUSTOMER call): a DELIVERY notice must open for the customer who requested a CUSTOMER-source call
// (ok/ended), and never for a shop hat or another customer. DIRECT and ORDER sources keep their existing rules.
const USER_OWNER = '11111111-1111-4111-8111-111111111111';
const USER_OTHER = '22222222-2222-4222-8222-222222222222';
const DELIVERY_CUSTOMER = 'aaaaaaaa-0000-4000-8000-000000000001';
const DELIVERY_DIRECT = 'aaaaaaaa-0000-4000-8000-000000000002';
const DELIVERY_ORDER = 'aaaaaaaa-0000-4000-8000-000000000003';
const ORDER_ID = 'bbbbbbbb-0000-4000-8000-000000000003';

type Source = 'DIRECT' | 'ORDER' | 'CUSTOMER';
interface FakeDelivery {
  source: Source;
  shopId: string | null;
  requestedBy: string;
  state: string;
  orderId: string | null;
}

function fixture(deliveries: Record<string, FakeDelivery>) {
  const context = { query: async () => ({ rows: [{ now_ms: 1767225600000 }] }) } as unknown as TransactionContext;
  const recipients = new NotificationRecipients(
    { isOwnerOfShop: async () => false } as never,
    {} as never,
    { findById: async (_c: unknown, id: string) => deliveries[id] } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  jest.spyOn(recipients, 'orderOfDeliveryForShop').mockImplementation(async (_c, id, userId) => {
    const d = deliveries[id];
    if (d === undefined || d.source !== 'ORDER' || d.orderId === null) return { kind: 'none' };
    return { kind: 'order', orderId: d.orderId, access: d.requestedBy === userId, ended: false, status: 'preparing' };
  });
  const open = (notification: Partial<NotificationRow>, actor: Partial<ClientActor>) => {
    const row = { notificationId: 'n-1', seq: 1, app: 'FOOD', kind: 'DELIVERY_UPDATE', targetType: 'DELIVERY', targetId: null, validUntilMs: null, ...notification } as NotificationRow;
    const fullActor = { userId: USER_OWNER, sessionId: 's', app: 'FOOD', platform: 'ANDROID', expiresAtMs: 0, ...actor } as ClientActor;
    const service = new NotificationInboxService(
      { withTransaction: async (fn: (c: TransactionContext) => Promise<unknown>) => fn(context) } as unknown as TransactionManager,
      { lock: async () => fullActor } as unknown as ClientSessionAuthority,
      { findNotification: async () => row, markRead: async () => 1 } as never,
      recipients,
      {} as never,
      {} as never,
    );
    return service.open({} as never, row.notificationId);
  };
  return { open };
}

const DELIVERIES: Record<string, FakeDelivery> = {
  [DELIVERY_CUSTOMER]: { source: 'CUSTOMER', shopId: null, requestedBy: USER_OWNER, state: 'waiting_driver', orderId: null },
  [DELIVERY_DIRECT]: { source: 'DIRECT', shopId: null, requestedBy: USER_OWNER, state: 'waiting_driver', orderId: null },
  [DELIVERY_ORDER]: { source: 'ORDER', shopId: 'shop-1', requestedBy: USER_OWNER, state: 'accepted', orderId: ORDER_ID },
};

describe('11Food DELIVERY notice access (CUSTOMER call vs shop/direct/order)', () => {
  it('(1) CUSTOMER-source call opens for its requesting customer hat: OK while open, ENDED when finished', async () => {
    const { open } = fixture(DELIVERIES);
    const ok = await open({ targetId: DELIVERY_CUSTOMER }, { userId: USER_OWNER, storedActiveRole: 'CUSTOMER' });
    expect(ok).toMatchObject({ outcome: 'OK', target: { type: 'DELIVERY', id: DELIVERY_CUSTOMER }, delivery_state: 'waiting_driver' });

    const ended = fixture({ [DELIVERY_CUSTOMER]: { ...DELIVERIES[DELIVERY_CUSTOMER]!, state: 'completed' } });
    const endedOutcome = await ended.open({ targetId: DELIVERY_CUSTOMER }, { userId: USER_OWNER, storedActiveRole: 'CUSTOMER' });
    expect(endedOutcome).toMatchObject({ outcome: 'ENDED', target: { type: 'DELIVERY', id: DELIVERY_CUSTOMER } });
  });

  it('(2) CUSTOMER-source call is NO_ACCESS for the SHOP hat, even of the same account', async () => {
    const { open } = fixture(DELIVERIES);
    const outcome = await open({ targetId: DELIVERY_CUSTOMER }, { userId: USER_OWNER, storedActiveRole: 'SHOP' });
    expect(outcome).toMatchObject({ outcome: 'NO_ACCESS', target: null, delivery_state: null });
  });

  it('(3) CUSTOMER-source call is NO_ACCESS for another customer', async () => {
    const { open } = fixture(DELIVERIES);
    const outcome = await open({ targetId: DELIVERY_CUSTOMER }, { userId: USER_OTHER, storedActiveRole: 'CUSTOMER' });
    expect(outcome).toMatchObject({ outcome: 'NO_ACCESS', target: null });
  });

  it('(4a) DIRECT delivery is unchanged: customer hat NO_ACCESS, shop hat of the requester OK', async () => {
    const { open } = fixture(DELIVERIES);
    expect(await open({ targetId: DELIVERY_DIRECT }, { userId: USER_OWNER, storedActiveRole: 'CUSTOMER' })).toMatchObject({ outcome: 'NO_ACCESS' });
    expect(await open({ targetId: DELIVERY_DIRECT }, { userId: USER_OWNER, storedActiveRole: 'SHOP' })).toMatchObject({ outcome: 'OK', target: { type: 'DELIVERY', id: DELIVERY_DIRECT } });
  });

  it('(4b) ORDER delivery is unchanged: customer hat NO_ACCESS, shop hat opens the order', async () => {
    const { open } = fixture(DELIVERIES);
    expect(await open({ targetId: DELIVERY_ORDER }, { userId: USER_OWNER, storedActiveRole: 'CUSTOMER' })).toMatchObject({ outcome: 'NO_ACCESS' });
    expect(await open({ targetId: DELIVERY_ORDER }, { userId: USER_OWNER, storedActiveRole: 'SHOP' })).toMatchObject({ outcome: 'OK', target: { type: 'ORDER', id: ORDER_ID } });
  });
});
