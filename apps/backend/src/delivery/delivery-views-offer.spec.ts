import { describe, expect, it } from '@jest/globals';
import { DeliveryRow } from './delivery-repository';
import { DeliveryViews } from './delivery-views';

// `offer()` is the Shipper's one-offer payload. It needs only the agreement lookup from the constructor, so the views are built without the DI graph.
function viewsWithoutAgreement(): DeliveryViews {
  const views: unknown = Object.create(DeliveryViews.prototype);
  (views as { agreements: unknown }).agreements = { readByDelivery: async () => undefined };
  return views as DeliveryViews;
}

const NOW_MS = Date.parse('2026-12-02T03:00:00Z');

function deliveryRow(overrides: Partial<DeliveryRow>): DeliveryRow {
  return {
    deliveryId: 'd-1',
    code: 'G-ABC123',
    displayCode: 'G-ABC123',
    source: 'SHOP',
    shopName: 'Quán thử',
    pickupAddressText: 'Số 1 Phố Huế, Hai Bà Trưng, Hà Nội',
    dropoffAddressText: 'Số 99 Ngõ Bí Mật, Hai Bà Trưng, Hà Nội',
    dropoffAreaText: 'Hai Bà Trưng, Hà Nội',
    dropoffLat: 21.0123456,
    dropoffLng: 105.9876543,
    goodsValueVnd: 200000,
    paidVnd: 0,
    codVnd: 0,
    feePayer: 'CUSTOMER',
    feeVnd: 15000,
    routeDistanceM: 2350,
    searchExpiresAtMs: NOW_MS + 10 * 60_000,
    ...overrides,
  } as unknown as DeliveryRow;
}

const decision = { eligible: true, reasons: [] as string[], distanceToShopM: 800 };

describe('DeliveryViews.offer route_distance_m', () => {
  it('returns the shop-to-drop-off route length in metres when a route exists', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({ routeDistanceM: 2350 }), NOW_MS, decision);
    expect(payload.route_distance_m).toBe(2350);
    expect(payload.distance_to_shop_m).toBe(800);
  });

  it('returns null (not absent, not 0) when no route exists yet', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({ routeDistanceM: null }), NOW_MS, decision);
    expect(payload).toHaveProperty('route_distance_m', null);
  });

  it('never exposes coordinates, a street address or a phone in the offer', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({}), NOW_MS, decision);
    const text = JSON.stringify(payload);
    for (const forbiddenKey of ['lat', 'lng', 'dropoff_lat', 'dropoff_lng', 'dropoff_address_text', 'dropoff_address', 'phone', 'recipient_phone', 'pickup_address_text']) {
      expect(payload).not.toHaveProperty(forbiddenKey);
    }
    expect(text).not.toContain('21.0123456');
    expect(text).not.toContain('105.9876543');
    expect(text).not.toContain('Ngõ Bí Mật');
    // The area is still sent, as before.
    expect(payload.dropoff_area_text).toBe('Hai Bà Trưng, Hà Nội');
    expect(payload.destination_known).toBe(true);
  });
});
