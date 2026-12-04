import { describe, expect, it } from '@jest/globals';
import { DeliveryShipperService } from './delivery-shipper-service';
import { DeliveryRow } from './delivery-repository';

// Regression: 30 far-away open deliveries used to fill the LIMIT, so the one nearby delivery behind them was never checked and never shown.
const FAR_COUNT = 30;

function row(deliveryId: string): DeliveryRow {
  return { deliveryId } as unknown as DeliveryRow;
}

function serviceWith(openRows: DeliveryRow[]): { service: DeliveryShipperService; offeredIds: () => string[]; listCalls: number[] } {
  const service: unknown = Object.create(DeliveryShipperService.prototype);
  const listCalls: number[] = [];
  const offered: string[] = [];
  const context = { query: async () => ({ rows: [{ now_ms: 1_000 }] }) };
  Object.assign(service as object, {
    transactions: { withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn(context) },
    actors: {
      shipperReader: async () => ({ driver: { driverId: 'drv-1' }, actor: { userId: 'user-1' } }),
      assertNewWorkAllowed: async () => undefined,
    },
    deliveries: {
      listOpenOffers: async (_context: unknown, limit: number, offset: number) => {
        listCalls.push(offset);
        return openRows.slice(offset, offset + limit);
      },
    },
    agreements: { readByDelivery: async () => undefined },
    eligibility: {
      precheck: async (request: { deliveryIds: readonly string[] }) =>
        request.deliveryIds.map((id) => ({ eligible: !id.startsWith('far-'), reasons: id.startsWith('far-') ? ['OUT_OF_SEARCH_RADIUS'] : [], distanceToShopM: 0 })),
    },
    views: {
      offer: async (_context: unknown, r: DeliveryRow) => {
        offered.push(r.deliveryId);
        return { deliveryId: r.deliveryId };
      },
    },
  });
  return { service: service as DeliveryShipperService, offeredIds: () => offered, listCalls };
}

describe('DeliveryShipperService.offers (distance before the list limit)', () => {
  it('shows a nearby delivery even when 30 far-away deliveries come first', async () => {
    const far = Array.from({ length: FAR_COUNT }, (_, i) => row(`far-${String(i)}`));
    const { service } = serviceWith([...far, row('near-1')]);

    const result = await service.offers({} as never);

    expect(result).toEqual({ offers: [{ deliveryId: 'near-1' }] });
  });

  it('keeps the ordinary case unchanged: a short list is read in one page and every visible delivery is offered', async () => {
    const { service, listCalls } = serviceWith([row('near-1'), row('near-2')]);

    const result = await service.offers({} as never);

    expect(result).toEqual({ offers: [{ deliveryId: 'near-1' }, { deliveryId: 'near-2' }] });
    expect(listCalls).toEqual([0]);
  });

  it('returns at most 30 offers', async () => {
    const near = Array.from({ length: 35 }, (_, i) => row(`near-${String(i)}`));
    const { service } = serviceWith(near);

    const result = (await service.offers({} as never)) as { offers: unknown[] };

    expect(result.offers).toHaveLength(30);
  });
});
