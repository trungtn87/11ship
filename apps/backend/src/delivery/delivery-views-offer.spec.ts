import { describe, expect, it } from '@jest/globals';
import { DeliveryRow } from './delivery-repository';
import { DeliveryViews } from './delivery-views';

function viewsWithoutAgreement(publicAreaName?: string): DeliveryViews {
  const views: unknown = Object.create(DeliveryViews.prototype);
  (views as { agreements: unknown }).agreements = { readByDelivery: async () => undefined };
  (views as { serviceAreas: unknown }).serviceAreas = {
    resolve: async () => publicAreaName === undefined ? undefined : { name: publicAreaName },
  };
  return views as DeliveryViews;
}

const NOW_MS = Date.parse('2026-12-02T03:00:00Z');

// Sentinels: each sensitive value is distinct and unlikely to occur in any allowed text, so a leak is caught whichever field it comes from.
const SENTINEL = {
  shopPhone: '+84-SENT-SHOPPHONE-0001',
  recipientPhone: '+84-SENT-RECVPHONE-0002',
  pickupLat: 20.1111113,
  pickupLng: 105.2222224,
  dropoffLat: 21.3333335,
  dropoffLng: 106.4444446,
  pickupStreet: 'SENT-PICKUP-STREET-7781',
  dropoffStreet: 'SENT-DROP-STREET-9342',
};

// The area fields the Shipper may see. The street lines above never appear in them.
const PICKUP_ADDRESS = `${SENTINEL.pickupStreet}, Phường Lấy Hàng, Quận Lấy, Hà Nội`;
const DROPOFF_ADDRESS = `${SENTINEL.dropoffStreet}, Phường Giao, Quận Giao, Hà Nội`;

function deliveryRow(overrides: Partial<DeliveryRow>): DeliveryRow {
  return {
    deliveryId: 'd-1',
    code: 'G-ABC123',
    displayCode: 'G-ABC123',
    source: 'SHOP',
    shopName: 'Quán thử',
    shopPhone: SENTINEL.shopPhone,
    pickupAddressText: PICKUP_ADDRESS,
    pickupLat: SENTINEL.pickupLat,
    pickupLng: SENTINEL.pickupLng,
    recipientName: 'Người nhận',
    recipientPhone: SENTINEL.recipientPhone,
    dropoffAddressText: DROPOFF_ADDRESS,
    dropoffAreaText: 'Quận Giao, Hà Nội',
    dropoffLat: SENTINEL.dropoffLat,
    dropoffLng: SENTINEL.dropoffLng,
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

/** Every key at any depth, as a dotted path. */
function keyPaths(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => keyPaths(item, `${path}[${i}]`));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => [`${path}.${key}`, ...keyPaths(child, `${path}.${key}`)]);
  }
  return [];
}

// Any key that names a phone, a coordinate or a detailed address, at any depth. The allowed area keys do not match.
const SENSITIVE_KEY = /phone|lat|lng|longitude|latitude|address|street/i;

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
});

describe('DeliveryViews.offer privacy', () => {
  it('#516 item 3: resolves a customer pickup area from coordinates instead of free-form pickup text', async () => {
    const views = viewsWithoutAgreement();
    (views as unknown as { serviceAreas: { resolve: (_context: unknown, lat: number, lng: number) => Promise<{ name: string } | undefined> } }).serviceAreas = {
      resolve: async (_context, lat, lng) => lat === SENTINEL.pickupLat && lng === SENTINEL.pickupLng
        ? { name: 'Khu vực lấy hàng công khai' }
        : undefined,
    };
    const payload = await views.offer(
      {} as never,
      deliveryRow({ source: 'CUSTOMER', pickupAddressText: 'Nhà riêng số 12, gọi cửa sau (ghi chú lấy hàng riêng)' }),
      NOW_MS,
      decision,
    );

    expect((payload.shop as { area_text: string | null }).area_text).toBe('Khu vực lấy hàng công khai');
    expect(JSON.stringify(payload)).not.toContain('gọi cửa sau');

    const outside = await viewsWithoutAgreement().offer(
      {} as never,
      deliveryRow({ source: 'CUSTOMER', pickupAddressText: 'Nhà riêng số 12, gọi cửa sau (ghi chú lấy hàng riêng)' }),
      NOW_MS,
      decision,
    );
    expect((outside.shop as { area_text: string | null }).area_text).toBeNull();
    expect(JSON.stringify(outside)).not.toContain('gọi cửa sau');
  });

  it('never contains any sensitive sentinel value, even as a number or inside a derived area', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({}), NOW_MS, decision);
    const text = JSON.stringify(payload);
    const forbiddenValues = [
      SENTINEL.shopPhone,
      SENTINEL.recipientPhone,
      String(SENTINEL.pickupLat),
      String(SENTINEL.pickupLng),
      String(SENTINEL.dropoffLat),
      String(SENTINEL.dropoffLng),
      SENTINEL.pickupStreet,
      SENTINEL.dropoffStreet,
      'Người nhận',
    ];
    for (const value of forbiddenValues) {
      expect(text).not.toContain(value);
    }
  });

  it('has no sensitive key at any depth (phone, lat/lng, detailed address)', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({}), NOW_MS, decision);
    const sensitive = keyPaths(payload).filter((p) => SENSITIVE_KEY.test(p.slice(p.lastIndexOf('.') + 1)));
    expect(sensitive).toEqual([]);
  });

  it('still sends the allowed areas and the route distance', async () => {
    const payload = await viewsWithoutAgreement('Quận Giao, Hà Nội').offer(
      {} as never, deliveryRow({ dropoffAreaText: SENTINEL.dropoffStreet }), NOW_MS, decision,
    );
    expect(payload.dropoff_area_text).toBe('Quận Giao, Hà Nội');
    // The shop area is the existing area rule (the trailing parts of the pickup address), never the street line.
    expect((payload.shop as { area_text: string | null }).area_text).toBe('Phường Lấy Hàng, Quận Lấy, Hà Nội');
    expect(payload.route_distance_m).toBe(2350);
    expect(payload.destination_known).toBe(true);
  });

  it('uses the saved area only when the shipper can view delivery contact details', async () => {
    const views = viewsWithoutAgreement();
    const row = deliveryRow({});
    const open = await views.offer({} as never, row, NOW_MS, decision, 'driver-1');
    const held = await views.offer({} as never, row, NOW_MS, decision, 'driver-1', true);
    expect(open.dropoff_area_text).toBeNull();
    expect(held.dropoff_area_text).toBe(row.dropoffAreaText);
  });
});

describe('DeliveryViews.offer recipient_pays_vnd for a shop order whose fee the customer pays', () => {
  it('is null while the fee is not settled: the Shipper sees the remaining goods + fee wording, never a total', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({ source: 'ORDER', feePayer: 'CUSTOMER', feeVnd: null, goodsValueVnd: 200000, paidVnd: 50000 }), NOW_MS, decision);
    expect(payload.recipient_pays_vnd).toBeNull();
    expect(payload.unpaid_vnd).toBe(150000);
  });

  it('is the total once the fee is settled (unchanged)', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({ source: 'ORDER', feePayer: 'CUSTOMER', feeVnd: 15000, goodsValueVnd: 200000, paidVnd: 50000 }), NOW_MS, decision);
    expect(payload.recipient_pays_vnd).toBe(165000);
  });

  it('a shop order where the shop pays the fee keeps the goods remainder (unchanged)', async () => {
    const payload = await viewsWithoutAgreement().offer({} as never, deliveryRow({ source: 'ORDER', feePayer: 'SHOP', feeVnd: null, goodsValueVnd: 200000, paidVnd: 50000 }), NOW_MS, decision);
    expect(payload.recipient_pays_vnd).toBe(150000);
  });
});
