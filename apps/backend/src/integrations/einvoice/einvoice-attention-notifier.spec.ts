import { describe, expect, it } from '@jest/globals';
import { attentionGroups, EinvoiceAttentionNotifier, reasonLabel } from './einvoice-attention-notifier';
import { EinvoiceRunResult } from './einvoice.service';

function build(overrides: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const logs: unknown[][] = [];
  const engine = { adminUrl: (path: string) => `https://admin.example${path}`, enqueueFreeNotice: async (...args: unknown[]) => void calls.push(args), ...overrides };
  const transactions = { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) };
  const notifier = new EinvoiceAttentionNotifier(transactions as never, engine as never, { log: (...args: unknown[]) => void logs.push(args) } as never);
  return { notifier, calls, logs };
}

const jobs = [
  { code: 'RESULT_UNCONFIRMED', topupId: 'b', attempts: 1 },
  { code: 'ISSUE_DATE_PASSED', topupId: 'a', attempts: 1 },
  { code: 'RESULT_UNCONFIRMED', topupId: 'c', attempts: 2 },
  { code: 'weird code with Tên Người', topupId: 'd', attempts: 1 },
];
const ok = (extra: Partial<Extract<EinvoiceRunResult, { outcome: 'OK' }>>): EinvoiceRunResult => ({ outcome: 'OK', needsAttention: [], attention: [], stuck: [], queueIssues: [], unresolved: [], ...extra });
const keyOf = (call: unknown): string => (call as unknown[])[4] as string;
const contentOf = (call: unknown): Record<string, string> => (call as unknown[])[3] as Record<string, string>;
const HOUR = 3_600_000;

describe('thông báo Discord cho hóa đơn lỗi', () => {
  it('nhãn tiếng Việt: mã biết trước, hạn mức, kết nối, mã lạ về OTHER', () => {
    expect(reasonLabel('SERIES_NOT_FOUND')).toBe('Chưa có ký hiệu hóa đơn của năm');
    expect(reasonLabel('SERIES_AMBIGUOUS')).toBe('Có nhiều ký hiệu hóa đơn trùng trong năm');
    expect(reasonLabel('ACCOUNT_INACTIVE')).toBe('Tài khoản SePay không hoạt động');
    expect(reasonLabel('ACCOUNT_QUOTA_HAS_BEEN_USERD_UP')).toBe('Hết hạn mức hóa đơn');
    expect(reasonLabel('QUOTA_EXCEEDED')).toBe('Hết hạn mức hóa đơn');
    expect(reasonLabel('TOKEN_HTTP_401')).toBe('Không kết nối được SePay');
    expect(reasonLabel('ACCOUNT_HTTP_503')).toBe('Không kết nối được SePay');
    expect(reasonLabel('bad code')).toBe('OTHER');
    expect(reasonLabel('BUYER_012345678901')).toBe('OTHER');
    expect(reasonLabel('HTTP_500')).toBe('HTTP_500');
    expect(attentionGroups(['TOKEN_A', 'ACCOUNT_B', 'SERIES_NOT_FOUND'])).toEqual([{ label: 'Không kết nối được SePay', count: 2 }, { label: 'Chưa có ký hiệu hóa đơn của năm', count: 1 }]);
  });

  it('một tin gộp theo nhóm lý do; khóa không phụ thuộc thứ tự và không lộ mã lần nạp', async () => {
    const first = build();
    await first.notifier.notify(jobs);
    const second = build();
    await second.notifier.notify([...jobs].reverse());
    const content = contentOf(first.calls[0]);
    expect(first.calls[0]?.[1]).toBe('EINVOICE_ALERT');
    expect(content.title).toBe('Hóa đơn điện tử cần xử lý: 4');
    expect(content.detail).toBe('Chưa xác nhận được kết quả: 2; OTHER: 1; Qua ngày xuất hóa đơn: 1');
    expect(keyOf(first.calls[0])).toMatch(/^einvoice-attention:[0-9a-f]{24}$/);
    expect(keyOf(first.calls[0])).toBe(keyOf(second.calls[0]));
    expect(JSON.stringify(content)).not.toMatch(/Người|"a"|"b"/);
  });

  it('gửi lại rồi lỗi lại (số lần thử tăng) thì có tin mới', async () => {
    const { notifier, calls } = build();
    await notifier.notify([{ code: 'FAILED', topupId: 'x', attempts: 1 }]);
    await notifier.notify([{ code: 'FAILED', topupId: 'x', attempts: 1 }]);
    await notifier.notify([{ code: 'FAILED', topupId: 'x', attempts: 3 }]);
    const keys = calls.map(keyOf);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('kẹt: một tin mỗi nhóm lý do, hai lượt quét trong cùng 6 giờ dùng cùng khóa, sang 6 giờ sau thì khóa mới', async () => {
    const { notifier, calls } = build();
    const stuck = ok({ stuck: ['SERIES_NOT_FOUND', 'SERIES_NOT_FOUND', 'TOKEN_HTTP_401'] });
    const t0 = 100 * 6 * HOUR;
    await notifier.handle(stuck, t0);
    await notifier.handle(stuck, t0 + 5 * HOUR);
    await notifier.handle(stuck, t0 + 6 * HOUR);
    const keys = calls.map(keyOf);
    expect(calls).toHaveLength(6);
    expect(new Set(keys.slice(0, 2)).size).toBe(2);
    expect(keys.slice(0, 2)).toEqual(keys.slice(2, 4));
    expect(keys.slice(4)).not.toEqual(keys.slice(0, 2));
    expect(contentOf(calls[0]).detail).toBe('Chưa có ký hiệu hóa đơn của năm: 2 hóa đơn');
    expect(contentOf(calls[0]).title).toBe('Hóa đơn đang kẹt, chưa gửi được');
  });

  it('không kẹt thì không báo; thiếu cấu hình và lỗi hàng đợi báo một lần mỗi 6 giờ, chỉ nêu tên biến hoặc mã', async () => {
    const { notifier, calls } = build();
    await notifier.handle(ok({}), 0);
    expect(calls).toHaveLength(0);
    const config: EinvoiceRunResult = { outcome: 'MISCONFIGURED', reason: 'EINVOICE_CLIENT_ID' };
    await notifier.handle(config, 7 * HOUR);
    await notifier.handle(config, 8 * HOUR);
    expect(calls.map(keyOf)[0]).toBe(keyOf(calls[1]));
    expect(contentOf(calls[0]).detail).toBe('Biến cấu hình: EINVOICE_CLIENT_ID');
    await notifier.handle(ok({ queueIssues: ['QUEUE_TIMEOUT'] }), 7 * HOUR);
    expect(contentOf(calls[2]).title).toBe('Không xếp được hóa đơn vào hàng đợi');
    expect(contentOf(calls[2]).detail).toBe('Lỗi: QUEUE_TIMEOUT');
    await notifier.handle({ outcome: 'OFF' }, 0);
    expect(calls).toHaveLength(3);
  });

  it('nhắc tồn đọng: một tin gộp theo nhóm lý do, một lần mỗi ngày Việt Nam, kể cả khi lượt này không có job lỗi mới', async () => {
    const { notifier, calls } = build();
    const open = ok({ unresolved: ['MANUAL', 'MANUAL', 'ISSUE_DATE_PASSED', 'BUYER_012345678901'] });
    const day = 20_000 * 24 * HOUR - 7 * HOUR;
    await notifier.handle(open, day + HOUR);
    await notifier.handle(open, day + 20 * HOUR);
    await notifier.handle(ok({ unresolved: ['MANUAL'] }), day + 23 * HOUR);
    await notifier.handle(open, day + 25 * HOUR);
    const keys = calls.map(keyOf);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
    expect(contentOf(calls[0]).title).toBe('Hóa đơn điện tử còn tồn đọng');
    expect(contentOf(calls[0]).detail).toBe('Cần xử lý tay: 2; OTHER: 1; Qua ngày xuất hóa đơn: 1');
    await notifier.handle(ok({}), day + 30 * HOUR);
    expect(calls).toHaveLength(4);
  });

  it('lỗi khi xếp tin bị nuốt và ghi log', async () => {
    const quiet = build();
    await quiet.notifier.notify([]);
    expect(quiet.calls).toHaveLength(0);
    const broken = build({ enqueueFreeNotice: async () => { throw new Error('timeout'); } });
    await expect(broken.notifier.notify(jobs)).resolves.toBeUndefined();
    expect(broken.logs[0]?.[1]).toBe('einvoice_attention_notice_failed');
  });
});
