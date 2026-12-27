import { describe, expect, it } from '@jest/globals';
import { attentionGroups, EinvoiceAttentionNotifier } from './einvoice-attention-notifier';

function build(overrides: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const logs: unknown[][] = [];
  const engine = { adminUrl: (path: string) => `https://admin.example${path}`, enqueueFreeNotice: async (...args: unknown[]) => void calls.push(args), ...overrides };
  const transactions = { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) };
  const notifier = new EinvoiceAttentionNotifier(transactions as never, engine as never, { log: (...args: unknown[]) => void logs.push(args) } as never);
  return { notifier, calls, logs };
}

const jobs = [
  { code: 'RESULT_UNCONFIRMED', topupId: 'b' },
  { code: 'ISSUE_DATE_PASSED', topupId: 'a' },
  { code: 'RESULT_UNCONFIRMED', topupId: 'c' },
  { code: 'weird code with Tên Người', topupId: 'd' },
];

describe('thông báo Discord khi hóa đơn lỗi hoặc cần xử lý tay', () => {
  it('gộp theo nhóm lý do và số lượng, mã lạ về OTHER', () => {
    expect(attentionGroups(jobs)).toEqual([
      { label: 'Chưa xác nhận được kết quả', count: 2 },
      { label: 'Qua ngày xuất hóa đơn', count: 1 },
      { label: 'OTHER', count: 1 },
    ]);
  });

  it('xếp một tin có tổng, nhóm lý do, link; khóa chống trùng không phụ thuộc thứ tự; không chứa mã lần nạp', async () => {
    const first = build();
    await first.notifier.notify(jobs);
    const second = build();
    await second.notifier.notify([...jobs].reverse());
    const [, kind, severity, content, dedupe] = first.calls[0] as [unknown, string, string, Record<string, string>, string];
    expect(kind).toBe('EINVOICE_ALERT');
    expect(severity).toBe('INFO');
    expect(content.title).toBe('Hóa đơn điện tử cần xử lý: 4');
    expect(content.detail).toBe('Chưa xác nhận được kết quả: 2; Qua ngày xuất hóa đơn: 1; OTHER: 1');
    expect(content.link).toBe('https://admin.example');
    expect(dedupe).toMatch(/^einvoice-attention:[0-9a-f]{24}$/);
    expect(dedupe).toBe((second.calls[0] as unknown[])[4]);
    expect(JSON.stringify(content)).not.toMatch(/Người|"a"|"b"/);
  });

  it('không có hóa đơn mới thì không xếp tin; lỗi khi xếp tin bị nuốt và ghi log', async () => {
    const quiet = build();
    await quiet.notifier.notify([]);
    expect(quiet.calls).toHaveLength(0);
    const broken = build({ enqueueFreeNotice: async () => { throw new Error('timeout'); } });
    await expect(broken.notifier.notify(jobs)).resolves.toBeUndefined();
    expect(broken.logs[0]?.[1]).toBe('einvoice_attention_notice_failed');
  });
});
