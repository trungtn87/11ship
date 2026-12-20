import { describe, expect, it } from '@jest/globals';
import { redactDetail } from '../../admin/ops/ops-redact';
import { MenuReviewNotifier } from './menu-review-notifier';

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const notice = { revisionId: 'r-1', itemId: 'i-1', itemName: 'Ốc rượu', reason: 'Chứa từ cần xem: rượu' };

function build(engineOverrides: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const logs: unknown[][] = [];
  const engine = {
    adminUrl: (path: string) => `https://admin.example${path}`,
    enqueueFreeNotice: async (...args: unknown[]) => {
      calls.push(args);
      return undefined;
    },
    ...engineOverrides,
  };
  const transactions = { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) };
  const logger = { log: (...args: unknown[]) => void logs.push(args) };
  const notifier = new MenuReviewNotifier(transactions as never, engine as never, logger as never);
  return { notifier, calls, logs };
}

describe('thông báo Discord khi món vào Chờ duyệt', () => {
  it('xếp một tin MENU_REVIEW ngắn có tên quán, tên món, lý do, link và khóa chống trùng theo bản duyệt', async () => {
    const { notifier, calls } = build();
    await notifier.notify('Quán Ốc', notice);
    expect(calls).toHaveLength(1);
    const [, kind, severity, content, dedupe] = calls[0] as [unknown, string, string, Record<string, string>, string];
    expect(kind).toBe('MENU_REVIEW');
    expect(severity).toBe('INFO');
    expect(dedupe).toBe('menu-review:r-1');
    expect(content.impact).toContain('Quán Ốc');
    expect(content.detail).toContain('Ốc rượu');
    expect(content.detail).toContain('Chứa từ cần xem: rượu');
    expect(content.link).toBe('https://admin.example');
  });

  it('gọi lại cùng bản duyệt dùng cùng khóa nên cơ sở dữ liệu chặn gửi trùng', async () => {
    const { notifier, calls } = build();
    await notifier.notify('Quán Ốc', notice);
    await notifier.notify('Quán Ốc', notice);
    expect(calls.map((call) => call[4])).toEqual(['menu-review:r-1', 'menu-review:r-1']);
  });

  it('lỗi hoặc quá hạn khi xếp tin bị nuốt và ghi log, không ném ra ngoài', async () => {
    const { notifier, logs } = build({
      enqueueFreeNotice: async () => {
        throw new Error('timeout');
      },
    });
    await expect(notifier.notify('Quán Ốc', notice)).resolves.toBeUndefined();
    expect(logs[0]?.[1]).toBe('menu_review_notice_failed');
  });

  it('không có địa chỉ Web Admin thì tin vẫn đi, chỉ thiếu link', async () => {
    const { notifier, calls } = build({ adminUrl: () => undefined });
    await notifier.notify('Quán Ốc', notice);
    expect((calls[0] as unknown[])[3]).not.toHaveProperty('link');
  });

  it('tên món rất dài bị cắt gọn trong tin', async () => {
    const { notifier, calls } = build();
    await notifier.notify('Q'.repeat(500), { ...notice, itemName: 'M'.repeat(500) });
    const content = (calls[0] as unknown[])[3] as Record<string, string>;
    expect(content.title.length).toBeLessThanOrEqual(120);
    expect(content.impact.length).toBeLessThanOrEqual(200);
    expect(content.detail.length).toBeLessThanOrEqual(300);
  });

  it('cắt ở biên emoji không làm hỏng ký tự, cả trước và sau khi che dữ liệu', async () => {
    const { notifier, calls } = build();
    await notifier.notify('Quán Ốc', { ...notice, itemName: 'Pho '.repeat(25) + 'abc🍜 special' });
    const title = ((calls[0] as unknown[])[3] as Record<string, string>).title;
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title).not.toMatch(LONE_SURROGATE);
    expect(title.endsWith('…')).toBe(true);

    await notifier.notify('Quán Ốc', { ...notice, itemName: 'Pho '.repeat(48) + 'a🍜 end' });
    const content = (calls[1] as unknown[])[3] as Record<string, string>;
    const redacted = redactDetail(content) as Record<string, string>;
    for (const value of Object.values(redacted)) {
      expect(String(value)).not.toMatch(LONE_SURROGATE);
    }
    expect(redacted.detail?.length).toBeLessThanOrEqual(200);
  });
});
