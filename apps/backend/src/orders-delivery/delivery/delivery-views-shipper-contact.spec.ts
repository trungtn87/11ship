import { describe, expect, it } from '@jest/globals';
import { AssignmentRow, DeliveryRow, IncidentRow } from './delivery-repository';
import { DeliveryViews, withoutShipperContact } from './delivery-views';

const NOW_MS = Date.parse('2026-12-03T03:00:00Z');

function viewsFor(opts: { incident?: Partial<IncidentRow>; activeAssignmentId?: string }): DeliveryViews {
  const unused = {} as never;
  const deliveries = {
    findIncident: async () => (opts.incident === undefined ? undefined : opts.incident),
    findActiveAssignment: async () => (opts.activeAssignmentId === undefined ? undefined : { assignmentId: opts.activeAssignmentId }),
  } as never;
  const agreements = { readByDelivery: async () => undefined } as never;
  return new DeliveryViews(deliveries, unused, unused, unused, agreements, unused, unused, undefined);
}

const delivery = (over: Partial<DeliveryRow> = {}): DeliveryRow =>
  ({
    deliveryId: 'd-1',
    code: 'G-1',
    displayCode: 'G-1',
    source: 'ORDER',
    state: 'delivering',
    version: 3,
    shopName: 'Quán',
    shopPhone: '0900000001',
    pickupAddressText: 'Điểm lấy',
    pickupLat: 20.1,
    pickupLng: 105.2,
    recipientName: 'Khách',
    recipientPhone: '0900000002',
    dropoffAddressText: 'Điểm giao',
    dropoffLat: 21.3,
    dropoffLng: 106.4,
    dropoffNote: 'Cổng xanh, gọi bảo vệ',
    goodsValueVnd: 1,
    paidVnd: 0,
    codVnd: 0,
    feePayer: 'CUSTOMER',
    feeMode: 'STANDARD',
    feeVnd: 15000,
    routeSnapshotId: null,
    searchStartedAtMs: null,
    searchExpiresAtMs: null,
    searchStoppedAtMs: null,
    ...over,
  }) as unknown as DeliveryRow;

const assignment = (status: string): AssignmentRow => ({ assignmentId: 'a-1', deliveryId: 'd-1', driverId: 'drv-1', status, acceptedAtMs: 1_000, pickedUpAtMs: 2_000, destinationConfirmedAtMs: null, endedAtMs: 3_000, endReason: null, commissionVnd: 0n }) as unknown as AssignmentRow;

describe('DeliveryViews.forShipper contact and drop-off note', () => {
  it('shows the drop-off note to the Shipper who holds the delivery', async () => {
    const view = await viewsFor({ activeAssignmentId: 'a-1' }).forShipper({} as never, delivery(), assignment('ACTIVE'), NOW_MS, false);
    expect(view.dropoff_note).toBe('Cổng xanh, gọi bảo vệ');
  });

  it('hides the drop-off note once the assignment ended', async () => {
    const view = await viewsFor({}).forShipper({} as never, delivery({ state: 'completed' }), assignment('COMPLETED'), NOW_MS, false);
    expect(view.dropoff_note).toBeNull();
  });

  it('keeps the pickup contact of an ended assignment while the goods are still with the Shipper', async () => {
    const incident = { status: 'OPEN', custody: 'SHIPPER', assignmentId: 'a-1', openedAtMs: 1_000, incidentId: 'i-1', reasonCode: 'OTHER', reasonNote: null } as Partial<IncidentRow>;
    const view = await viewsFor({ incident }).forShipper({} as never, delivery({ state: 'cancelled_by_merchant' }), assignment('CANCELLED_BY_SHOP'), NOW_MS, false);
    expect(view.pickup).toMatchObject({ phone: '0900000001', address_text: 'Điểm lấy', lat: 20.1, lng: 105.2 });
    expect(view.recipient).toMatchObject({ phone: null, address_text: null });
  });

  it('hides the pickup contact again once the incident is closed or the goods are elsewhere', async () => {
    for (const incident of [{ status: 'CLOSED', custody: 'SHIPPER', assignmentId: 'a-1', openedAtMs: 1_000, incidentId: 'i-1', reasonCode: 'OTHER', reasonNote: null }, { status: 'OPEN', custody: 'SHOP', assignmentId: 'a-1', openedAtMs: 1_000, incidentId: 'i-1', reasonCode: 'OTHER', reasonNote: null }, { status: 'OPEN', custody: 'SHIPPER', assignmentId: 'other', openedAtMs: 1_000, incidentId: 'i-1', reasonCode: 'OTHER', reasonNote: null }] as Partial<IncidentRow>[]) {
      const view = await viewsFor({ incident }).forShipper({} as never, delivery({ state: 'cancelled_by_merchant' }), assignment('CANCELLED_BY_SHOP'), NOW_MS, false);
      expect(view.pickup).toMatchObject({ phone: null, address_text: null, lat: null, lng: null });
    }
  });
});

describe('withoutShipperContact', () => {
  it('blanks the phone and plate of the shipper wherever the view shows it, and keeps the rest', () => {
    const shipper = { name: 'An', phone: '0900000002', plate_number: '30A-1', accepted_at: null };
    const masked = withoutShipperContact({ delivery_id: 'd-1', shipper, assignment: { assignment_id: 'a-1', shipper } });
    expect(masked).toEqual({ delivery_id: 'd-1', shipper: { name: 'An', phone: null, plate_number: null, accepted_at: null }, assignment: { assignment_id: 'a-1', shipper: { name: 'An', phone: null, plate_number: null, accepted_at: null } } });
    expect(shipper.phone).toBe('0900000002');
  });

  it('leaves a view without a shipper alone', () => {
    expect(withoutShipperContact({ delivery_id: 'd-1', shipper: null, assignment: null })).toEqual({ delivery_id: 'd-1', shipper: null, assignment: null });
  });
});

describe('DeliveryViews.forCustomer shipper contact while the fee is negotiated', () => {
  const viewsWith = (agreement: Record<string, unknown>): DeliveryViews => {
    const unused = {} as never;
    const deliveries = { findIncident: async () => undefined, findActiveAssignment: async () => undefined, findExecutingAssignment: async () => undefined, findAssignment: async () => undefined, listEvents: async () => [] } as never;
    const drivers = { findById: async () => ({ userId: 'u-1', fullName: 'An', plateNumber: '30A-1' }) } as never;
    const users = { findById: async () => ({ phoneNormalized: '0900000009' }) } as never;
    const agreements = { readByDelivery: async () => ({ status: 'COUNTERED', counterBy: 'drv-1', boundDriverId: null, revisionBy: null, answerExpiresAtMs: null, expiresAtMs: NOW_MS + 60_000, feeMode: 'AGREED', proposedFeeVnd: 20_000, reasonCode: 'OTHER', reasonNote: null, ...agreement }) } as never;
    return new DeliveryViews(deliveries, drivers, users, unused, agreements, unused, unused, undefined);
  };
  const waiting = (over: Partial<DeliveryRow> = {}): DeliveryRow => delivery({ source: 'CUSTOMER', state: 'waiting_driver', searchExpiresAtMs: NOW_MS + 60_000, endedAtMs: null, endReason: null, createdAtMs: NOW_MS - 1_000, updatedAtMs: NOW_MS - 1_000, ...over });

  it('shows the contact of the Shipper who countered while the answer is open', async () => {
    const view = await viewsWith({}).forCustomer({} as never, waiting(), NOW_MS, false);
    expect(view.shipper).toMatchObject({ name: 'An', phone: '0900000009', plate_number: '30A-1' });
  });

  it('hides the contact once the answer window, the search or the negotiation is over', async () => {
    for (const [agreement, over] of [[{ answerExpiresAtMs: NOW_MS - 1 }, {}], [{}, { searchExpiresAtMs: NOW_MS - 1 }], [{ status: 'EXPIRED' }, {}], [{ status: 'ACCEPTED' }, {}], [{ status: 'DECLINED' }, {}]] as const) {
      const view = await viewsWith(agreement).forCustomer({} as never, waiting(over), NOW_MS, false);
      expect((view.shipper as { phone?: string | null } | null)?.phone ?? null).toBeNull();
    }
  });
});
