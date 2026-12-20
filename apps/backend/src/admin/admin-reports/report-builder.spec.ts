import { describe, expect, it } from '@jest/globals';
import { FINANCE_PERMISSION_READ, PERMISSION_REPORT_READ } from '../../finance/finance-access/finance-access-constants';
import { requiredRights } from './report-builder';

const id = '3f0c1b52-6a7d-4e0e-9a55-0d1f2a3b4c5d';

describe('requiredRights', () => {
  it('a shipper account needs the wallet right on top of the report right; a shop account and the aggregate reports do not', () => {
    expect(requiredRights('shippers', { type: 'driver', id })).toEqual([PERMISSION_REPORT_READ, FINANCE_PERMISSION_READ]);
    expect(requiredRights('shops', { type: 'shop', id })).toEqual([PERMISSION_REPORT_READ]);
    expect(requiredRights('shippers')).toEqual([PERMISSION_REPORT_READ]);
    expect(requiredRights('money')).toEqual([PERMISSION_REPORT_READ, FINANCE_PERMISSION_READ]);
  });
});
