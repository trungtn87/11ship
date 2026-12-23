import { describe, expect, it, jest } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { DeliveryActors } from '../delivery/delivery-actors';
import { AddressChangeService } from './address-change-service';

const principal = { userId: '11111111-1111-4111-8111-111111111111', sessionId: 'session-1', activeRole: null, phoneNormalized: '+84900000000', app: 'FOOD' };
const shipPrincipal = { ...principal, app: 'SHIP' };
const decide = { accept: true, reason: null, expectedVersion: 1 };
const cancel = { expectedVersion: 1 };
const create = { recipientName: 'A', recipientPhone: '0912345678', addressText: 'B', lat: null, lng: null, note: null, expectedVersion: 1 };

interface Options {
  app?: string;
  hasRole?: boolean;
  sessionError?: boolean;
  order?: Record<string, unknown>;
  delivery?: Record<string, unknown>;
}

function harness(options: Options = {}) {
  const lock = jest.fn<(...call: unknown[]) => Promise<{ userId: string; app: string }>>(async () => {
    if (options.sessionError === true) {
      throw new AppError('SESSION_REVOKED');
    }
    return { userId: principal.userId, app: options.app ?? 'FOOD' };
  });
  const actors = new DeliveryActors({} as never, { lock } as never, { hasRole: async () => options.hasRole ?? true } as never, {} as never, {} as never);
  const shopWriter = jest.fn(async () => ({ shop: { shopId: 'shop-1' } }));
  actors.shopWriter = shopWriter as never;
  const orders = {
    lockById: jest.fn(async () => options.order),
    findById: jest.fn(async () => options.order),
    findOfShop: jest.fn(async () => options.order),
  };
  const deliveries = {
    lockById: jest.fn(async () => options.delivery),
    listOfOrder: jest.fn(async () => [{ deliveryId: 'delivery-1', state: 'accepted' }]),
    findActiveAssignment: jest.fn(async () => ({ driverId: 'driver-1' })),
  };
  const repo = { lockActiveByOrderId: jest.fn(async () => undefined), lockActiveByDeliveryId: jest.fn(async () => undefined) };
  let authorize: ((context: unknown, guard: Record<string, unknown>) => Promise<unknown>) | undefined;
  const executor = {
    execute: async (request: { replay: { authorize: typeof authorize } }, work: (context: unknown) => Promise<unknown>) => {
      authorize = request.replay.authorize;
      return work({});
    },
  };
  const service = new AddressChangeService(
    {} as never, executor as never, repo as never, orders as never, {} as never, deliveries as never, {} as never, actors,
    { shareById: async () => undefined } as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
  );
  const replay = (guard: Record<string, unknown>) => authorize!({}, guard);
  return { service, lock, shopWriter, orders, deliveries, repo, replay };
}

const rejectsWith = (work: Promise<unknown>, code: string) => expect(work).rejects.toMatchObject({ code });

describe('AddressChangeService.decideOrderChange (#591)', () => {
  it('refuses the SHIP app before reading the order, including on replay', async () => {
    const h = harness({ order: { shopId: 'shop-1', status: 'PREPARING' } });
    await rejectsWith(h.service.decideOrderChange(shipPrincipal, 'order-1', decide, 'key', 'request'), 'ROLE_NOT_AVAILABLE');
    await rejectsWith(h.replay({ user_id: principal.userId }), 'ROLE_NOT_AVAILABLE');
    expect(h.shopWriter).not.toHaveBeenCalled();
    expect(h.orders.lockById).not.toHaveBeenCalled();
  });

  it('refuses to replay a stored decision that was made by a Shipper', async () => {
    const h = harness();
    await rejectsWith(h.service.decideOrderChange(principal, 'order-1', decide, 'key', 'request'), 'ORDER_NOT_FOUND');
    await rejectsWith(h.replay({ user_id: principal.userId, delivery_id: 'delivery-1' }), 'ADDRESS_CHANGE_NOT_PERMITTED');
  });

  it.each(['COMPLETED', 'CANCELLED', 'NEW', 'PREPARING'])('answers ORDER_NOT_FOUND for a %s order of another shop', async (status) => {
    const h = harness({ order: { shopId: 'other-shop', status } });
    await rejectsWith(h.service.decideOrderChange(principal, 'order-1', decide, 'key', 'request'), 'ORDER_NOT_FOUND');
    expect(h.deliveries.listOfOrder).not.toHaveBeenCalled();
    expect(h.repo.lockActiveByOrderId).not.toHaveBeenCalled();
  });

  it('keeps the Shop out while a Shipper holds the delivery', async () => {
    const h = harness({ order: { shopId: 'shop-1', status: 'PREPARING' } });
    await rejectsWith(h.service.decideOrderChange(principal, 'order-1', decide, 'key', 'request'), 'ROLE_NOT_AVAILABLE');
    expect(h.repo.lockActiveByOrderId).not.toHaveBeenCalled();
  });
});

type Call = (service: AddressChangeService) => Promise<unknown>;
const customerCalls: ReadonlyArray<[string, Call]> = [
  ['requestOrderChange', (s) => s.requestOrderChange(principal, 'order-1', create, 'key', 'request')],
  ['cancelOrderChange', (s) => s.cancelOrderChange(principal, 'order-1', cancel, 'key', 'request')],
  ['requestDeliveryChange', (s) => s.requestDeliveryChange(principal, 'delivery-1', create, 'key', 'request')],
  ['cancelDeliveryChange', (s) => s.cancelDeliveryChange(principal, 'delivery-1', cancel, 'key', 'request')],
];

describe.each(customerCalls)('AddressChangeService.%s session and ownership (#593)', (_name, call) => {
  it('locks the session for update before touching data', async () => {
    const h = harness({ sessionError: true });
    await rejectsWith(call(h.service), 'SESSION_REVOKED');
    expect(h.lock).toHaveBeenCalledWith(expect.anything(), principal, 'update');
    expect(h.orders.lockById).not.toHaveBeenCalled();
    expect(h.deliveries.lockById).not.toHaveBeenCalled();
  });

  it.each([{ app: 'SHIP' }, { hasRole: false }])('refuses %o', async (options) => {
    const h = harness(options);
    await rejectsWith(call(h.service), 'ROLE_NOT_AVAILABLE');
    expect(h.orders.lockById).not.toHaveBeenCalled();
    expect(h.deliveries.lockById).not.toHaveBeenCalled();
  });

  it('checks the session again before a replay', async () => {
    const h = harness();
    await expect(call(h.service)).rejects.toBeInstanceOf(AppError);
    h.lock.mockClear();
    await expect(h.replay({ user_id: principal.userId })).resolves.toBe(true);
    expect(h.lock).toHaveBeenCalledWith(expect.anything(), principal, 'update');
    h.lock.mockImplementationOnce(async () => ({ userId: principal.userId, app: 'SHIP' }));
    await rejectsWith(h.replay({ user_id: principal.userId }), 'ROLE_NOT_AVAILABLE');
  });

  it('does not look up change requests of an order or delivery owned by someone else', async () => {
    const h = harness({ order: { customerUserId: 'someone-else' }, delivery: { requestedBy: 'someone-else', orderId: 'order-1' } });
    await expect(call(h.service)).rejects.toMatchObject({ code: expect.stringMatching(/^(ORDER|DELIVERY)_NOT_FOUND$/) });
    expect(h.repo.lockActiveByOrderId).not.toHaveBeenCalled();
    expect(h.repo.lockActiveByDeliveryId).not.toHaveBeenCalled();
  });
});

describe('AddressChangeService.cancelDeliveryChange ownership', () => {
  it('lets the customer of the linked order go on to the change request', async () => {
    const h = harness({ order: { customerUserId: principal.userId }, delivery: { requestedBy: 'shop-user', orderId: 'order-1' } });
    await rejectsWith(h.service.cancelDeliveryChange(principal, 'delivery-1', cancel, 'key', 'request'), 'ADDRESS_CHANGE_NOT_FOUND');
  });
});
