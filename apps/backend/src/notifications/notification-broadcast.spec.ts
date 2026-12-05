import { randomUUID } from 'node:crypto';
import { expect, it, jest } from '@jest/globals';
import { NotificationBroadcastService } from './notification-broadcast-service';
import { BroadcastProgress } from './notification-broadcast-repository';
import { parseBroadcastBody } from './notification-broadcast-validation';

const notice = { audience: 'SHIPPER', title: 'Lịch ra mắt', body: 'Vui lòng nạp tiền trước 1/1/2027.' } as const;

it('accepts each audience and trims plain text without blocking launch dates', () => {
  for (const audience of ['ALL', 'SHIPPER', 'SHOP_OWNER', 'CUSTOMER']) {
    expect(parseBroadcastBody({ ...notice, audience, title: ' Lịch ra mắt ' })).toEqual({ ...notice, audience });
  }
});

it.each([
  { audience: 'DRIVER' }, { extra: true },
  ...['title', 'body'].flatMap((field) => [
    { [field]: null }, { [field]: 123 }, { [field]: ' \n\t ' },
    { [field]: 'a\u0000b' }, { [field]: 'a\u000bb' }, { [field]: 'a\rb' },
    { [field]: 'a\u200bb' }, { [field]: 'a\u202eb' },
    { [field]: '😀'.repeat(field === 'title' ? 121 : 301) },
  ]),
])('rejects invalid input %j', (override) => {
  expect(() => parseBroadcastBody({ ...notice, ...override })).toThrow();
});

it.each([
  '11local.vn', '100000đ', '0901234567', 'https://example.vn', 'Xem tại example.vn',
  'OTP: 123 456', '123456', 'Mã xác thực: 123456', 'Gọi 0901.234.567',
  'Liên hệ +84 (901) 234-567', 'Liên hệ ０９０１２３４５６７',
])('accepts admin-authored content in title and body: %s', (text) => {
  expect(parseBroadcastBody({ ...notice, title: ` ${text} `, body: ` ${text} ` }))
    .toEqual({ ...notice, title: text, body: text });
});

it('accepts Unicode character limits, newlines and tabs after trimming', () => {
  const title = '😀'.repeat(120);
  const body = '😀'.repeat(300);
  expect(parseBroadcastBody({ ...notice, title: ` ${title} `, body: ` ${body} ` }))
    .toEqual({ ...notice, title, body });
  const text = 'Dòng 1\nDòng 2\r\n\tDòng 3';
  expect(parseBroadcastBody({ ...notice, title: text, body: text }))
    .toEqual({ ...notice, title: text, body: text });
});

it('uses the preview audience, resumes after a committed chunk and replays the audited receipt', async () => {
  const broadcastId = randomUUID();
  const key = randomUUID();
  const recipients = Array.from({ length: 101 }, () => ({ user_id: randomUUID(), app: 'SHIP' }));
  let progress: BroadcastProgress = {
    broadcast_id: broadcastId, request_hash: '', started_at: '', last_user_id: null, recipient_count: 0, completed: false,
  };
  let failOnce = true;
  const context = { query: () => Promise.resolve({ rows: [{ now_ms: 1 }] }) };
  const transactions = { withTransaction: (run: (c: typeof context) => Promise<unknown>) => run(context) };
  const actor = {
    precheck: jest.fn(() => Promise.resolve({ userId: 'sender' })),
    lock: () => Promise.resolve({ checked: { membership: { adminRole: 'SYSTEM' } } }),
    assertLive: jest.fn(),
  };
  const broadcasts = {
    count: jest.fn<(_context: typeof context, audience: string) => Promise<number>>().mockResolvedValue(101),
    begin: (_context: unknown, _actor: string, _key: string, hash: string) => {
      if (!progress.request_hash) progress = { ...progress, request_hash: hash };
    },
    lock: () => progress,
    recipients: jest.fn((_context: unknown, _audience: string, checkpoint: BroadcastProgress, limit: number) => {
      if (checkpoint.last_user_id === null) return recipients.slice(0, limit);
      if (failOnce) {
        failOnce = false;
        throw new Error('connection interrupted');
      }
      return recipients.slice(limit);
    }),
    advance: (_context: unknown, _id: string, cursor: string, count: number, completed: boolean) => {
      progress = { ...progress, last_user_id: cursor, recipient_count: count, completed };
    },
  };
  const notifications = {
    readConfig: () => Promise.resolve({ purgeDays: 365 }),
    insertNotification: jest.fn(() => Promise.resolve({ notificationId: randomUUID(), created: true })),
  };
  const push = { queue: jest.fn() };
  const audit = { append: jest.fn() };
  const args = [transactions, actor, broadcasts, notifications, push, audit, { idempotency: { businessLockTimeoutMs: 100 } }];
  const service = new NotificationBroadcastService(...args as unknown as ConstructorParameters<typeof NotificationBroadcastService>);
  expect(await service.preview('session', 'csrf', notice)).toEqual({ recipient_count: 101 });
  expect(broadcasts.count).toHaveBeenCalledWith(context, 'SHIPPER');
  expect(notifications.insertNotification).not.toHaveBeenCalled();
  await expect(service.send('session', 'csrf', notice, key, randomUUID())).rejects.toThrow('connection interrupted');
  expect(progress.recipient_count).toBe(100);
  expect(audit.append).not.toHaveBeenCalled();
  const result = await service.send('session', 'csrf', notice, key, randomUUID());
  expect(result).toEqual({ broadcast_id: broadcastId, recipient_count: 101 });
  expect(await service.send('session', 'csrf', notice, key, randomUUID())).toEqual(result);
  expect(notifications.insertNotification).toHaveBeenCalledTimes(101);
  expect(push.queue).toHaveBeenCalledTimes(101);
  expect(audit.append).toHaveBeenCalledTimes(1);
  await expect(service.send('session', 'csrf', { ...notice, title: 'Tựa đề khác' }, key, randomUUID())).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
});
