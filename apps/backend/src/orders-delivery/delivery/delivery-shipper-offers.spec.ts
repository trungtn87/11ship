import { describe, expect, it } from '@jest/globals';
import { DeliveryShipperService } from './delivery-shipper-service';
import { DeliveryRow } from './delivery-repository';

const FAR_COUNT = 30;

function row(deliveryId: string): DeliveryRow {
  return { deliveryId } as unknown as DeliveryRow;
}

function serviceWith(order: DeliveryRow[], opts: { open?: string[]; between?: (callNumber: number, open: Set<string>) => void } = {}): {
  service: DeliveryShipperService;
  offeredIds: () => string[];
  listCalls: (string | null)[];
} {
  const service: unknown = Object.create(DeliveryShipperService.prototype);
  const listCalls: (string | null)[] = [];
  const offered: string[] = [];
  const open = new Set(opts.open ?? order.map((r) => r.deliveryId));
  const context = { query: async () => ({ rows: [{ now_ms: 1_000 }] }) };
  Object.assign(service as object, {
    transactions: { withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn(context) },
    actors: {
      shipperReader: async () => ({ driver: { driverId: 'drv-1' }, actor: { userId: 'user-1' } }),
      assertNewWorkAllowed: async () => undefined,
    },
    deliveries: {
      listOpenOffers: async (_context: unknown, limit: number, after?: string) => {
        listCalls.push(after ?? null);
        const start = after === undefined ? 0 : order.findIndex((r) => r.deliveryId === after) + 1;
        const page = order.slice(start).filter((r) => open.has(r.deliveryId)).slice(0, limit);
        opts.between?.(listCalls.length, open);
        return page;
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
    expect(listCalls).toEqual([null]);
  });

  it('does not skip a nearby delivery when a far one is taken by another Shipper between two page reads', async () => {
    const far = Array.from({ length: FAR_COUNT }, (_, i) => row(`far-${String(i)}`));
    const { service, listCalls } = serviceWith([...far, row('near-1')], {
      between: (callNumber, open) => {
        if (callNumber === 1) {
          open.delete('far-0');
        }
      },
    });

    const result = await service.offers({} as never);

    expect(result).toEqual({ offers: [{ deliveryId: 'near-1' }] });
    expect(listCalls).toEqual([null, 'far-29']);
  });

  it('offers each nearby delivery once when an older delivery returns to search between two page reads', async () => {
    const far = Array.from({ length: FAR_COUNT - 1 }, (_, i) => row(`far-${String(i)}`));
    const order = [row('old-0'), ...far, row('near-1'), row('near-2')];
    const { service, listCalls } = serviceWith(order, {
      open: [...far.map((r) => r.deliveryId), 'near-1', 'near-2'],
      between: (callNumber, open) => {
        if (callNumber === 1) {
          open.add('old-0');
        }
      },
    });

    const result = await service.offers({} as never);

    expect(result).toEqual({ offers: [{ deliveryId: 'near-1' }, { deliveryId: 'near-2' }] });
    expect(listCalls).toEqual([null, 'near-1']);
  });

  it('returns at most 30 offers', async () => {
    const near = Array.from({ length: 35 }, (_, i) => row(`near-${String(i)}`));
    const { service } = serviceWith(near);

    const result = (await service.offers({} as never)) as { offers: unknown[] };

    expect(result.offers).toHaveLength(30);
  });
});
