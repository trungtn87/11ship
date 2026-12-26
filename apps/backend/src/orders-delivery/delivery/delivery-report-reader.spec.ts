import { expect, it, jest } from '@jest/globals';
import type { TransactionContext } from '../../platform/transaction/transaction-context';
import { ACTIVE_STATES } from './delivery-constants';
import { DeliveryReportReader } from './delivery-report-reader';

it('uses the delivery active states and exposes the separate system-cancelled count in both aggregates', async () => {
  const row = {
    day: '2026-12-04', total: '1', completed: '0', failed: '0', cancelled: '0', cancelled_by_system: '1',
    stopped: '0', active: '0', direct: '1', from_order: '0', customer_called: '0', recalls: '0', goods: '0', fee: '0',
  };
  const query = jest.fn<TransactionContext['query']>().mockResolvedValue({ rows: [row], rowCount: 1 });
  const context = { isActive: true, query } as TransactionContext;
  const reader = new DeliveryReportReader();
  const from = Date.parse('2026-12-04T00:00:00+07:00');
  const to = Date.parse('2026-12-05T00:00:00+07:00');
  const summary = await reader.summary(context, 'created', from, to);
  const [day] = await reader.perDay(context, 'created', from, to);
  expect(ACTIVE_STATES).not.toContain('cancelled_by_system');
  for (const call of [1, 2]) {
    expect(query).toHaveBeenNthCalledWith(call, expect.any(String), [from, to, ACTIVE_STATES]);
  }
  for (const result of [summary, day]) {
    expect(result).toMatchObject({ total: 1, active: 0, cancelledBySystem: 1 });
  }
});
