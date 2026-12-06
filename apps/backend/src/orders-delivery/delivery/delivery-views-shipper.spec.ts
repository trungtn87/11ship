import { describe, expect, it } from '@jest/globals';
import { AssignmentRow, DeliveryRow } from './delivery-repository';
import { DeliveryViews } from './delivery-views';

// forShipper: the Shipper's own assignment carries the commission locked when they accepted THAT delivery. It is additive: older keys stay.
function viewsForShipper(): DeliveryViews {
  // A real instance (the view uses private fields); only the repositories read on this path are stubs.
  const unused = {} as never;
  const deliveries = { findIncident: async () => undefined } as never;
  const agreements = { readByDelivery: async () => undefined } as never;
  return new DeliveryViews(deliveries, unused, unused, unused, agreements, unused, unused, undefined);
}

function delivery(): DeliveryRow {
  return {
    deliveryId: 'd-1',
    code: 'G-ABC123',
    displayCode: 'G-ABC123',
    source: 'SHOP',
    state: 'completed',
    version: 7,
    shopName: 'Quán thử',
    shopPhone: '+84-SHOP',
    pickupAddressText: 'Lấy hàng',
    pickupLat: 20.1,
    pickupLng: 105.2,
    recipientName: 'Người nhận',
    recipientPhone: '+84-RECV',
    dropoffAddressText: 'Giao hàng',
    dropoffLat: 21.3,
    dropoffLng: 106.4,
    goodsValueVnd: 200000,
    paidVnd: 0,
    codVnd: 0,
    feePayer: 'CUSTOMER',
    feeMode: 'STANDARD',
    feeVnd: 15000,
    routeDistanceM: 2350,
    routeSnapshotId: null,
    searchStartedAtMs: null,
    searchExpiresAtMs: null,
    searchStoppedAtMs: null,
    endedAtMs: Date.parse('2026-12-03T02:00:00Z'),
    endReason: null,
    orderId: null,
    previousDeliveryId: null,
    createdAtMs: 0,
  } as unknown as DeliveryRow;
}

function assignment(commissionVnd: bigint): AssignmentRow {
  return {
    assignmentId: 'a-1',
    deliveryId: 'd-1',
    driverId: 'drv-1',
    status: 'COMPLETED',
    acceptedAtMs: Date.parse('2026-12-03T01:00:00Z'),
    pickedUpAtMs: null,
    destinationConfirmedAtMs: null,
    endedAtMs: Date.parse('2026-12-03T02:00:00Z'),
    endReason: null,
    commissionVnd,
  } as unknown as AssignmentRow;
}

const NOW_MS = Date.parse('2026-12-03T03:00:00Z');

describe('DeliveryViews.forShipper commission_vnd (additive contract)', () => {
  it('reports the commission locked on the Shipper assignment, including a free (0) delivery', async () => {
    const view = await viewsForShipper().forShipper({} as never, delivery(), assignment(0n), NOW_MS, false);

    expect(view.commission_vnd).toBe(0);
  });

  it('reports a positive commission locked on the Shipper assignment', async () => {
    const view = await viewsForShipper().forShipper({} as never, delivery(), assignment(4500n), NOW_MS, false);

    expect(view.commission_vnd).toBe(4500);
  });

  it('keeps the existing keys unchanged next to the new one', async () => {
    const view = await viewsForShipper().forShipper({} as never, delivery(), assignment(4500n), NOW_MS, false);

    expect(view).toMatchObject({ delivery_id: 'd-1', display_code: 'G-ABC123', state: 'completed', version: 7 });
    expect(Object.keys(view)).toEqual(expect.arrayContaining(['pickup', 'recipient', 'goods', 'fee', 'search', 'assignment', 'result', 'can']));
  });
});
