import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Transport, TransportResponse } from './api';
import { AdminNotificationApi, createNotificationSource, parsePage } from './notifications-api';
import { NOTIFICATION_KIND_LABEL, NOTIFICATION_KINDS, NotificationKindName, NotificationQuery, pushReasonText, relativeAgo, SEND_STATUS_LABEL } from './notifications';

// The backend catalogue (apps/backend/.../notification-constants.ts, KINDS) is the source of truth. If a kind is added there and not here,
// the page refuses every row that carries it, so this test fails on the forgotten kind instead of at the Owner's first real notification.
const BACKEND_KINDS_FILE = join(process.cwd(), 'apps', 'backend', 'src', 'notifications', 'notification-constants.ts');

function backendKinds(): string[] {
  const source = readFileSync(BACKEND_KINDS_FILE, 'utf8');
  const start = source.indexOf('export const KINDS = [');
  const end = source.indexOf('] as const;', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return [...source.slice(start, end).matchAll(/'([A-Z_]+)'/g)].map((match) => match[1] as string);
}

const ID = '11111111-1111-4111-8111-111111111111';
const reply = (status: number, body: unknown): TransportResponse => ({ status, header: () => null, json: () => Promise.resolve(body) });
const item = (over: Record<string, unknown> = {}) => ({
  notification_id: ID, created_at: '2026-10-18T09:00:00.000Z', kind: 'ORDER_PLACED', title: 'Có đơn món mới', body: 'Chạm để xem', app: 'FOOD', recipient_user_id: ID, delivery_code: null,
  push_status: 'SENT', attempts: 1, expired: false, ...over,
});
const query: NotificationQuery = { query: '', kind: 'ALL', status: 'ALL', app: 'ALL', from: '', to: '', page: 1 };

describe('notification kinds of the admin page', () => {
  it('lists every kind the backend can send, and nothing the backend does not know', () => {
    const backend = backendKinds();
    expect(backend).toContain('DELIVERY_ACCEPTED');
    expect(backend.length).toBeGreaterThanOrEqual(40);
    expect(backend.filter((kind) => !(NOTIFICATION_KINDS as readonly string[]).includes(kind))).toEqual([]);
    expect((NOTIFICATION_KINDS as readonly string[]).filter((kind) => !backend.includes(kind))).toEqual([]);
  });

  it('gives every backend kind a Vietnamese label for the list and the filter', () => {
    const unlabelled = backendKinds().filter((kind) => !(NOTIFICATION_KIND_LABEL[kind as NotificationKindName] ?? '').trim());
    expect(unlabelled).toEqual([]);
    expect(NOTIFICATION_KIND_LABEL.ALL).toBe('Tất cả loại');
  });

  it('a page with a kind added in the backend parses (regression: whole page was refused)', () => {
    expect(parsePage({ items: [item({ kind: 'ORDER_PLACED' }), item({ kind: 'FINANCE_UPDATED', app: 'FOOD' })], total: 2 })).toMatchObject({
      total: 2,
      rows: [{ kind: 'ORDER_PLACED' }, { kind: 'FINANCE_UPDATED' }],
    });
  });

  it('a 200 whose body does not parse is "invalid-data", not "offline"; a real network loss stays "offline"', async () => {
    const malformed: Transport = () => Promise.resolve(reply(200, { data: { items: [item({ kind: 'NOT_A_KIND' })], total: 1 } }));
    const bad = createNotificationSource(new AdminNotificationApi(malformed));
    expect(await bad.list(query)).toEqual({ kind: 'failed', failure: 'invalid-data' });

    const down: Transport = () => Promise.reject(new Error('down'));
    const offline = createNotificationSource(new AdminNotificationApi(down));
    expect(await offline.list(query)).toEqual({ kind: 'failed', failure: 'offline' });
  });

  it('reads the push status SENDING as "Đang gửi" (the backend leases a push in this state)', () => {
    expect(parsePage({ items: [item({ push_status: 'SENDING' })], total: 1 })).toMatchObject({ rows: [{ pushStatus: 'SENDING' }] });
    expect(SEND_STATUS_LABEL.SENDING).toBe('Đang gửi');
  });
});

describe('notification reasons and relative time', () => {
  it('turns a skip reason or provider error into what to do, and keeps unknown codes visible', () => {
    expect(pushReasonText('NO_TOKEN')).toContain('đăng nhập lại');
    expect(pushReasonText('UNREGISTERED')).toContain('gỡ đăng ký');
    expect(pushReasonText('SOMETHING_NEW')).toBe('Lý do kỹ thuật: SOMETHING_NEW.');
    expect(pushReasonText(null)).toBeUndefined();
    expect(pushReasonText('  ')).toBeUndefined();
  });

  it('shows relative time in Vietnamese', () => {
    const now = Date.parse('2026-12-02T12:00:00.000Z');
    expect(relativeAgo('2026-12-02T11:59:30.000Z', now)).toBe('vừa xong');
    expect(relativeAgo('2026-12-02T11:55:00.000Z', now)).toBe('5 phút trước');
    expect(relativeAgo('2026-12-02T09:00:00.000Z', now)).toBe('3 giờ trước');
    expect(relativeAgo('2026-11-30T12:00:00.000Z', now)).toBe('2 ngày trước');
    expect(relativeAgo('2026-01-01T12:00:00.000Z', now)).toBe('hơn 30 ngày trước');
  });
});
