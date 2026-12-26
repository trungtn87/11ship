import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isBadEnd, isEnded, statusLabel } from '../../apps/zalo-food/src/order-status.ts';

const DISPLAY = ['AWAITING_SHOP', 'PREPARING', 'SEARCHING_SHIPPER', 'SHIPPER_COMING', 'DELIVERING', 'COMPLETED', 'SEARCH_STOPPED', 'DELIVERY_FAILED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP', 'CANCELLED_BY_SYSTEM', 'REJECTED', 'NOT_COMPLETED'];
const STATUSES = ['PENDING_CONFIRMATION', 'PREPARING', 'COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SHOP', 'CANCELLED_BY_SYSTEM', 'REJECTED_BY_SHOP', 'NOT_COMPLETED'];

describe('order status wording follows the server codes', () => {
  it('every display status the server sends has a Vietnamese label, never the raw code', () => {
    for (const code of DISPLAY) {
      const label = statusLabel(code);
      assert.notEqual(label, code);
      assert.doesNotMatch(label, /^[A-Z_]+$/);
      assert.notEqual(label, 'Đang xử lý', code);
    }
    assert.equal(statusLabel('SOMETHING_NEW'), 'Đang xử lý');
  });

  it('ended statuses use the real names, so a cancelled or rejected order stops refreshing and shows as bad', () => {
    for (const status of STATUSES) {
      const ended = !['PENDING_CONFIRMATION', 'PREPARING'].includes(status);
      assert.equal(isEnded(status), ended, status);
    }
    assert.equal(isBadEnd('CANCELLED_BY_SHOP'), true);
    assert.equal(isBadEnd('REJECTED_BY_SHOP'), true);
    assert.equal(isBadEnd('COMPLETED'), false);
    assert.equal(isEnded('CANCELLED'), false);
  });
});
