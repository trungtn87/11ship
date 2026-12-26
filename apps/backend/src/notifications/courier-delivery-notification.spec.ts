import { randomUUID } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { OutboxPublishEvent } from '../platform/outbox/outbox-publisher';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { OUTBOX_DELIVERY_CHANGED_TYPE } from './notification-constants';
import { NotificationEventService } from './notification-event-service';
import { DEFAULT_CONFIG, NewNotification } from './notification-repository';

const DELIVERY = '11111111-1111-4111-8111-111111111111';
const REQUESTER = '22222222-2222-4222-8222-222222222222';
const DRIVER = '33333333-3333-4333-8333-333333333333';

function harness() {
  const notifications: NewNotification[] = [];
  const outcomes: string[] = [];
  const service = new NotificationEventService(
    { withTransaction: async <T>(work: (c: TransactionContext) => Promise<T>) => work({} as TransactionContext) } as never,
    {
      readConfig: async () => DEFAULT_CONFIG,
      claimEvent: async (_c: unknown, _id: string, _type: string, outcome: string) => (outcomes.push(outcome), true),
      hasNoticeOfFamily: async () => false,
      insertNotification: async (_c: unknown, n: NewNotification) => (notifications.push(n), { notificationId: n.notificationId, created: true }),
      insertReminder: async () => undefined,
    } as never,
    { deliveryRequester: async () => REQUESTER, driverUser: async () => DRIVER, agreementDriverUser: async () => undefined, deliveryOfferFacts: async () => undefined, shopOwner: async () => undefined } as never,
    {} as never,
    {} as never,
    { queue: async () => undefined } as never,
    {} as never,
    {} as never,
  );
  return { service, notifications, outcomes };
}

const event = (change: string, state: string): OutboxPublishEvent => ({
  eventId: randomUUID(),
  eventType: OUTBOX_DELIVERY_CHANGED_TYPE,
  eventSchemaVersion: 1,
  resourceType: 'delivery',
  resourceId: DELIVERY,
  resourceVersion: 3,
  occurredAt: new Date().toISOString(),
  payload: { delivery_id: DELIVERY, code: 'DG-1', shop_id: null, order_id: null, source: 'CUSTOMER', change, state, version: 3, driver_id: DRIVER, assignment_id: randomUUID(), fee_payer: 'CUSTOMER' } as never,
  attemptCount: 1,
});

describe('notifications of a delivery a customer booked themself (no shop)', () => {
  it.each([
    ['accepted', 'accepted'],
    ['picked_up', 'picked_up'],
    ['completed', 'completed'],
  ])('tells the customer about %s', async (change, state) => {
    const { service, notifications, outcomes } = harness();
    await service.consume(event(change, state));
    expect(outcomes).toEqual(['OK']);
    expect(notifications.map((n) => n.recipientUserId)).toContain(REQUESTER);
  });

  it.each([
    ['fee_countered', 'waiting_driver'],
    ['released_by_shipper', 'waiting_driver'],
    ['search_stopped', 'search_stopped'],
    ['fee_counter_rejected_released', 'waiting_driver'],
  ])('tells the customer about %s', async (change, state) => {
    const { service, notifications, outcomes } = harness();
    await service.consume(event(change, state));
    expect(outcomes).toEqual(['OK']);
    expect(notifications.map((n) => n.recipientUserId)).toContain(REQUESTER);
  });

  it('still ignores cancelled_by_shop, which names the shop side', async () => {
    const { service, notifications, outcomes } = harness();
    await service.consume(event('cancelled_by_shop', 'cancelled_by_merchant'));
    expect(outcomes).toEqual(['INVALID_PAYLOAD']);
    expect(notifications).toEqual([]);
  });
});
