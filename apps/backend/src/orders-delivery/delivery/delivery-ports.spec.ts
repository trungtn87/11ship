import { describe, expect, it } from '@jest/globals';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { AppConfig } from '../../platform/config/app-config';
import { CommissionPolicyRepository } from '../../finance/wallet/commission-policy-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DeliveryOfferReader } from './delivery-ports';
import { DeliveryRepository } from './delivery-repository';

// The hold a delivery needs is judged at the instant the caller gives (the acceptance's database-clock instant), never at a second reading of the clock.
// The window ends at 2026-12-28T23:59:59.999+07:00. Its end is exclusive: AT that instant the old rule (1.000 VND) applies again.
const UNTIL = Date.UTC(2026, 11, 28, 16, 59, 59, 999);
const context = {} as TransactionContext;

function reader(): DeliveryOfferReader {
  const deliveries = {
    findById: async () => ({
      deliveryId: 'delivery',
      state: 'waiting_driver',
      searchExpiresAtMs: UNTIL + 3_600_000,
      pickupLat: 21,
      pickupLng: 105.8,
      dropoffLat: 21.01,
      dropoffLng: 105.82,
      source: 'DIRECT',
    }),
    findActiveAssignment: async () => undefined,
  } as unknown as DeliveryRepository;
  const policies = { current: async () => ({ amountVnd: 1000n, label: 'COMMISSION_V1' }) } as unknown as CommissionPolicyRepository;
  return new DeliveryOfferReader(deliveries, policies, new ShipperFreeWindow({ shipperFree: { untilMs: UNTIL } } as unknown as AppConfig));
}

describe('DeliveryOfferReader.offer: the hold follows the instant it is given', () => {
  it('before the window ends the delivery needs no hold', async () => {
    expect((await reader().offer(context, 'delivery', UNTIL - 1))?.requiredHoldVnd).toBe(0n);
  });

  it('exactly at the end instant the old rule applies (1.000 VND): the window is open only while now < end', async () => {
    expect((await reader().offer(context, 'delivery', UNTIL))?.requiredHoldVnd).toBe(1000n);
  });

  it('after the end the old rule applies', async () => {
    expect((await reader().offer(context, 'delivery', UNTIL + 1))?.requiredHoldVnd).toBe(1000n);
  });
});
