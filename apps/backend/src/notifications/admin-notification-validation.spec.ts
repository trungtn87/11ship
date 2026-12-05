import { BadRequestException } from '@nestjs/common';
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

  it.each(['2026-02-30', '2026-13-01', '2026-04-31', '2026-02-29'])(
    'rejects non-existent day %s at either boundary in both date formats',
    (day) => {
      for (const value of [day, `${day}T00:00:00Z`]) {
        for (const bound of ['from', 'to']) {
          expect(() => parseAdminSearchQuery({ [bound]: value })).toThrow(BadRequestException);
        }
      }
    },
  );

  it.each([
    ['2026-12-04', '2026-12-03T17:00:00Z', '2026-12-04T17:00:00Z'],
    ['2028-02-29', '2028-02-28T17:00:00Z', '2028-02-29T17:00:00Z'],
  ])('accepts valid day %s in Vietnam and UTC', (day, from, to) => {
    expect(parseAdminSearchQuery({ from: day, to: day })).toMatchObject({
      fromMs: Date.parse(from), toMs: Date.parse(to),
    });
    for (const instant of [`${day}T00:00:00Z`, `${day}T23:59:59Z`]) {
      expect(parseAdminSearchQuery({ from: instant, to: instant })).toMatchObject({
        fromMs: Date.parse(instant), toMs: Date.parse(instant),
      });
    }
  });
});
