import { randomUUID } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { OutboxPublishEvent } from '../platform/outbox/outbox-publisher';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { composeShopDebtReminder, formatVnd } from './notification-composer';
import { CATEGORY_OF_KIND, OUTBOX_SHOP_DEBT_REMINDER_TYPE } from './notification-constants';
import { NotificationEventService } from './notification-event-service';
import { DEFAULT_CONFIG, NewNotification } from './notification-repository';

const WALLET = '11111111-1111-4111-8111-111111111111';
const SHOP = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const MAX = 9_007_199_254_740_991;

function harness(owner: string | null = OWNER) {
  const claimed = new Set<string>();
  const keys = new Set<string>();
  const notifications: NewNotification[] = [];
  const pushes: { app: string; category: string; userId: string }[] = [];
  const service = new NotificationEventService(
    { withTransaction: async <T>(work: (c: TransactionContext) => Promise<T>) => work({} as TransactionContext) } as never,
    {
      readConfig: async () => DEFAULT_CONFIG,
      claimEvent: async (_c: unknown, eventId: string) => (claimed.has(eventId) ? false : (claimed.add(eventId), true)),
      hasNoticeOfFamily: async () => false,
      insertNotification: async (_c: unknown, n: NewNotification) => {
        const key = `${n.recipientUserId}|${n.app}|${n.dedupeKey}`;
        if (keys.has(key)) return { notificationId: n.notificationId, created: false };
        keys.add(key);
        notifications.push(n);
        return { notificationId: n.notificationId, created: true };
      },
    } as never,
    { shopOwner: async () => owner ?? undefined } as never,
    {} as never,
    {} as never,
    { queue: async (_c: unknown, input: { app: string; category: string; userId: string }) => void pushes.push({ app: input.app, category: input.category, userId: input.userId }) } as never,
    {} as never,
    {} as never,
  );
  return { service, notifications, pushes };
}

const event = (payload: Record<string, unknown>, eventId = randomUUID()): OutboxPublishEvent => ({
  eventId,
  eventType: OUTBOX_SHOP_DEBT_REMINDER_TYPE,
  eventSchemaVersion: 1,
  resourceType: 'shop_wallet',
  resourceId: WALLET,
  resourceVersion: 1,
  occurredAt: new Date().toISOString(),
  payload: payload as never,
  attemptCount: 1,
});
const level = (over: Record<string, unknown> = {}) => ({ wallet_id: WALLET, shop_id: SHOP, kind: 'LEVEL', level: 1, seq: 1, amount_vnd: 30_000, blocked: false, ...over });
const settlement = (over: Record<string, unknown> = {}) => ({ wallet_id: WALLET, shop_id: SHOP, kind: 'SETTLEMENT', month_key: '2030-05-01', amount_vnd: 70_000, ...over });

describe('shop debt reminder notification', () => {
  it('notifies the shop owner in the food app with the amount, in the wallet category, and queues one push', async () => {
    const { service, notifications, pushes } = harness();
    await service.consume(event(level()));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ recipientUserId: OWNER, app: 'FOOD', kind: 'SHOP_DEBT_REMINDER', category: 'WALLET_PROFILE', targetType: 'WALLET_TXN', targetId: WALLET, dedupeKey: `shop-debt:LEVEL:${WALLET}:1` });
    expect(notifications[0]?.body).toContain('30.000đ');
    expect(pushes).toEqual([{ app: 'FOOD', category: 'WALLET_PROFILE', userId: OWNER }]);
  });

  it('a redelivered or re-published event of the same crossing sends no second push', async () => {
    const { service, notifications, pushes } = harness();
    const first = event(level());
    await service.consume(first);
    await service.consume(first);
    await service.consume(event(level()));
    expect(notifications).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });

  it('a later crossing of the same level has its own key and sends its own push', async () => {
    const { service, notifications } = harness();
    await service.consume(event(level({ seq: 1 })));
    await service.consume(event(level({ seq: 2 })));
    expect(notifications.map((n) => n.dedupeKey)).toEqual([`shop-debt:LEVEL:${WALLET}:1`, `shop-debt:LEVEL:${WALLET}:2`]);
  });

  it('the settlement push is keyed by wallet and month and states the carried debt', async () => {
    const { service, notifications, pushes } = harness();
    await service.consume(event(settlement()));
    await service.consume(event(settlement()));
    await service.consume(event(settlement({ month_key: '2030-06-01' })));
    expect(notifications.map((n) => n.dedupeKey)).toEqual([`shop-debt:SETTLEMENT:${WALLET}:2030-05-01`, `shop-debt:SETTLEMENT:${WALLET}:2030-06-01`]);
    expect(notifications[0]?.body).toContain('70.000đ');
    expect(pushes).toHaveLength(2);
  });

  it('a settlement push for a shop that is not blocked states the debt and never says the shop is blocked', async () => {
    const { service, notifications } = harness();
    await service.consume(event(settlement({ amount_vnd: 60_000, blocked: false })));
    expect(notifications[0]?.body).toContain('60.000đ');
    expect(notifications[0]?.body).not.toContain('chặn');
  });

  it('drops a payload that is incomplete, not a safe positive amount, or for a shop without a reachable owner', async () => {
    const { service, notifications } = harness();
    for (const bad of [level({ amount_vnd: 0 }), level({ amount_vnd: -5 }), level({ amount_vnd: 1.5 }), level({ amount_vnd: '30000' }), level({ seq: 0 }), level({ seq: undefined }), level({ wallet_id: 'x' }), level({ shop_id: undefined }), level({ kind: 'OTHER' }), settlement({ month_key: 'May' }), settlement({ month_key: undefined })]) {
      await service.consume(event(bad));
    }
    const ownerless = harness(null);
    await ownerless.service.consume(event(level()));
    expect(ownerless.notifications).toEqual([]);
    expect(ownerless.pushes).toEqual([]);
    expect(notifications).toEqual([]);
  });

  it('writes an amount at the edge of the safe integer range without losing digits', async () => {
    const { service, notifications } = harness();
    await service.consume(event(level({ amount_vnd: MAX, level: 3, blocked: true })));
    expect(notifications[0]?.body).toContain('9.007.199.254.740.991đ');
  });
});

describe('composeShopDebtReminder', () => {
  const texts = [composeShopDebtReminder({ kind: 'LEVEL', amountVnd: 45_000n, blocked: false }), composeShopDebtReminder({ kind: 'LEVEL', amountVnd: 45_000n, blocked: true }), composeShopDebtReminder({ kind: 'SETTLEMENT', amountVnd: 45_000n, blocked: false })];

  it('names the amount, uses the service-fee wording and never the retired words', () => {
    for (const copy of texts) {
      expect(copy.kind).toBe('SHOP_DEBT_REMINDER');
      expect(`${copy.title} ${copy.body}`).toContain(formatVnd(45_000n).slice(0, -1));
      expect(`${copy.title} ${copy.body}`).not.toMatch(/hoa hồng|ví/i);
      expect(copy.body.length).toBeLessThanOrEqual(300);
      expect(copy.title.length).toBeLessThanOrEqual(120);
    }
  });

  it('tells the blocked shop that it cannot take new orders, and only then', () => {
    expect(texts[1]?.body).toContain('chặn nhận đơn');
    expect(texts[0]?.body).not.toContain('chặn');
    expect(texts[2]?.body).not.toContain('chặn');
  });

  it('says the shop is blocked in a settlement message only when the debt has reached the cap', () => {
    const blocked = composeShopDebtReminder({ kind: 'SETTLEMENT', amountVnd: 60_000n, blocked: true });
    const open = composeShopDebtReminder({ kind: 'SETTLEMENT', amountVnd: 60_000n, blocked: false });
    expect(blocked.body).toContain('60.000đ');
    expect(blocked.body).toContain('chặn nhận đơn');
    expect(open.body).toContain('60.000đ');
    expect(open.body).not.toContain('chặn');
    expect(composeShopDebtReminder({ kind: 'SETTLEMENT', amountVnd: BigInt(MAX), blocked: true }).body.length).toBeLessThanOrEqual(300);
  });

  it('is in the wallet category and fits the longest amount', () => {
    expect(CATEGORY_OF_KIND.SHOP_DEBT_REMINDER).toBe('WALLET_PROFILE');
    expect(composeShopDebtReminder({ kind: 'LEVEL', amountVnd: BigInt(MAX), blocked: true }).body.length).toBeLessThanOrEqual(300);
  });
});
