import { describe, expect, it, jest } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { DeliveryActors } from './delivery-actors';
import { DeliveryCustomerService } from './delivery-customer-service';

const principal = { userId: 'user-1', sessionId: 'session-1', activeRole: null, phoneNormalized: '+84900000000' };
const version = { expectedVersion: 1 };
const reason = { expectedVersion: 1, reason: 'x' };
const createInput = { pickupLat: null, pickupLng: null, dropoffLat: null, dropoffLng: null, agreedFee: null };

function harness(options: { app?: string; hasRole?: boolean; sessionError?: boolean } = {}) {
  const lock = jest.fn<(...call: unknown[]) => Promise<{ userId: string; app: string }>>(async () => {
    if (options.sessionError === true) {
      throw new AppError('SESSION_REVOKED');
    }
    return { userId: principal.userId, app: options.app ?? 'FOOD' };
  });
  const actors = new DeliveryActors({} as never, { lock } as never, { hasRole: async () => options.hasRole ?? true } as never, {} as never, {} as never);
  const dataAccess = jest.fn();
  const untouched = new Proxy({}, { get: () => dataAccess });
  let authorize: ((context: unknown, guard: Record<string, unknown>) => Promise<unknown>) | undefined;
  const executor = {
    execute: async (request: { replay: { authorize: typeof authorize } }, work: (context: unknown) => Promise<unknown>) => {
      authorize = request.replay.authorize;
      return work({});
    },
  };
  const transactions = { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) };
  const service = new DeliveryCustomerService(
    transactions as never, executor as never, untouched as never, untouched as never, untouched as never, untouched as never, untouched as never,
    untouched as never, untouched as never, untouched as never, untouched as never, untouched as never, untouched as never, untouched as never, actors,
  );
  const replay = (guard: Record<string, unknown>) => authorize!({}, guard);
  return { service, lock, dataAccess, replay };
}

type Call = (service: DeliveryCustomerService) => Promise<unknown>;
const calls: ReadonlyArray<[string, 'share' | 'update', Call]> = [
  ['list', 'share', (s) => s.list(principal, {})],
  ['read', 'share', (s) => s.read(principal, 'delivery-1')],
  ['getTrackingLinkStatus', 'share', (s) => s.getTrackingLinkStatus(principal, 'delivery-1')],
  ['toggleTrackingLocation', 'update', (s) => s.toggleTrackingLocation(principal, 'delivery-1', true)],
  ['revokeTrackingLink', 'update', (s) => s.revokeTrackingLink(principal, 'delivery-1')],
  ['create', 'update', (s) => s.create(principal, createInput as never, 'key', 'request')],
  ['cancel', 'update', (s) => s.cancel(principal, 'delivery-1', reason, 'key', 'request')],
  ['cancelAfterPickup', 'update', (s) => s.cancelAfterPickup(principal, 'delivery-1', reason, 'key', 'request')],
  ['counterAccept', 'update', (s) => s.counterAccept(principal, 'delivery-1', version, 'key', 'request')],
  ['counterReject', 'update', (s) => s.counterReject(principal, 'delivery-1', version, 'key', 'request')],
  ['createTrackingLink', 'update', (s) => s.createTrackingLink(principal, 'delivery-1', 'key')],
];

describe.each(calls)('DeliveryCustomerService.%s session and app (#593)', (_name, mode, call) => {
  it(`locks the session in ${mode} mode before touching data`, async () => {
    const h = harness({ sessionError: true });
    await expect(call(h.service)).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.lock).toHaveBeenCalledWith(expect.anything(), principal, mode);
    expect(h.dataAccess).not.toHaveBeenCalled();
  });

  it.each([{ app: 'SHIP' }, { hasRole: false }])('refuses %o', async (options) => {
    const h = harness(options);
    await expect(call(h.service)).rejects.toMatchObject({ code: 'ROLE_NOT_AVAILABLE' });
    expect(h.dataAccess).not.toHaveBeenCalled();
  });
});

describe('DeliveryCustomerService replay (#593)', () => {
  it('locks the session again and refuses a session that is gone', async () => {
    const h = harness();
    await h.service.cancel(principal, 'delivery-1', reason, 'key', 'request').catch(() => undefined);
    h.lock.mockClear();
    await expect(h.replay({ user_id: principal.userId })).resolves.toBe(true);
    expect(h.lock).toHaveBeenCalledWith(expect.anything(), principal, 'update');
    h.lock.mockImplementationOnce(async () => {
      throw new AppError('SESSION_REVOKED');
    });
    await expect(h.replay({ user_id: principal.userId })).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
  });
});
