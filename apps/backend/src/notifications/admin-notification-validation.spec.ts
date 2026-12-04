import { describe, expect, it } from '@jest/globals';
import { parseAdminSearchQuery } from './admin-notification-validation';

describe('admin notification search', () => {
  it('includes exactly December 4 on the Vietnam clock and accepts SENDING', () => {
    expect(parseAdminSearchQuery({ from: '2026-12-04', to: '2026-12-04', send_status: 'SENDING' })).toMatchObject({
      fromMs: Date.parse('2026-12-03T17:00:00Z'),
      toMs: Date.parse('2026-12-04T17:00:00Z'),
      sendStatus: 'SENDING',
    });
  });

  it('preserves explicit UTC instants at both boundaries', () => {
    const from = '2026-12-04T00:00:00Z';
    const to = '2026-12-05T00:00:00Z';
    expect(parseAdminSearchQuery({ from, to })).toMatchObject({ fromMs: Date.parse(from), toMs: Date.parse(to) });
  });
});
