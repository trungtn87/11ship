import { describe, expect, it } from '@jest/globals';
import { requesterPaysFee, seenFeeToApply } from './address-change-fee';
import { AddressChangeService, previewView } from './address-change-service';
import { AddressChangeRequestRow } from './address-change-repository';
import { addressChangeView, feeAppliesOnAccept } from './address-change-views';
import { parseCreateAddressChangeBody, parseDecideAddressChangeBody } from './address-change-validation';

const req = (over: Partial<AddressChangeRequestRow> = {}): AddressChangeRequestRow => ({
  changeRequestId: 'c', orderId: 'o', deliveryId: 'd', source: 'ORDER', requestedBy: 'u', status: 'PENDING', targetActor: 'SHIPPER', targetDriverId: 'drv',
  originalRecipientName: 'A', originalRecipientPhone: '0911111111', originalAddressText: 'x', originalLat: 21, originalLng: 105.8, originalFeeVnd: 25_000, originalDistanceM: 3000,
  newRecipientName: 'B', newRecipientPhone: '0922222222', newAddressText: 'y', newLat: 21.02, newLng: 105.82, newFeeVnd: 35_000, newDistanceM: 4500, newRouteSnapshotId: null,
  feeDifferenceVnd: 10_000, customerSeenFeeVnd: 35_000, driverSeenFeeVnd: null, note: null, rejectReason: null, resolvedBy: null, resolvedAtMs: null, expiresAtMs: 9e12,
  orderVersion: 1, deliveryVersion: 1, version: 1, createdAtMs: 1, updatedAtMs: 1, ...over,
});

describe('seenFeeToApply: the new fee counts only when both sides saw exactly it', () => {
  it('applies when the customer and the Shipper both echo the new fee', () => {
    expect(seenFeeToApply(req(), 25_000, 35_000)).toBe(35_000);
  });

  it.each([
    ['an older customer app (no echo)', req({ customerSeenFeeVnd: null }), 25_000, 35_000],
    ['an older Shipper app (no echo)', req(), 25_000, null],
    ['a customer who saw a different fee', req({ customerSeenFeeVnd: 30_000 }), 25_000, 35_000],
    ['a Shipper who saw a different fee', req(), 25_000, 30_000],
    ['a fee that changed on the trip while the request waited', req(), 28_000, 35_000],
    ['a new fee equal to the current one', req({ newFeeVnd: 25_000, customerSeenFeeVnd: 25_000 }), 25_000, 25_000],
    ['a request that did not price the new address', req({ newFeeVnd: null, newDistanceM: null }), 25_000, 35_000],
    ['a request without a pinned address', req({ newLat: null, newLng: null }), 25_000, 35_000],
    ['the same place', req({ newLat: 21, newLng: 105.8 }), 25_000, 35_000],
    ['a trip with no fee', req(), null, 35_000],
  ])('keeps the old fee for %s', (_name, request, deliveryFee, driverSeen) => {
    expect(seenFeeToApply(request, deliveryFee, driverSeen)).toBeNull();
  });
});

describe('what the apps are told and may send', () => {
  it('tells the Shipper app the new fee applies only when the customer saw it', () => {
    expect(feeAppliesOnAccept(req())).toBe(true);
    expect(feeAppliesOnAccept(req({ customerSeenFeeVnd: null }))).toBe(false);
    expect(feeAppliesOnAccept(req({ targetActor: 'SHOP' }))).toBe(false);
    expect(feeAppliesOnAccept(req({ status: 'ACCEPTED' }))).toBe(false);
    expect(addressChangeView(req(), 0)?.fee_applies_on_accept).toBe(true);
  });

  it('reads seen_fee_vnd as a whole non-negative number or ignores its absence', () => {
    const body = { recipient_name: 'A', recipient_phone: '0911111111', address_text: 'x', expected_version: 1 };
    expect(parseCreateAddressChangeBody(body)).not.toHaveProperty('seenFeeVnd');
    expect(parseCreateAddressChangeBody({ ...body, seen_fee_vnd: 35_000 }).seenFeeVnd).toBe(35_000);
    expect(parseDecideAddressChangeBody({ accept: true, expected_version: 1, seen_fee_vnd: 35_000 }).seenFeeVnd).toBe(35_000);
    expect(parseDecideAddressChangeBody({ accept: true, expected_version: 1 })).not.toHaveProperty('seenFeeVnd');
    for (const bad of [-1, 1.5, '35000', Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => parseDecideAddressChangeBody({ accept: true, expected_version: 1, seen_fee_vnd: bad })).toThrow();
    }
  });
});

describe('AddressChangeService.applySeenFee applies the fee to the agreement kind the trip has', () => {
  async function run(agreement: Record<string, unknown> | undefined, request: AddressChangeRequestRow, driverSeen: number | null, revised = true) {
    const calls: string[] = [];
    const agreements = {
      readByDelivery: async () => agreement,
      reviseAddressFee: async (_c: unknown, _d: string, expected: number, amount: number, driver: string) => (calls.push(`revise:${expected}->${amount}:${driver}`), revised),
    };
    const context = { query: async (sql: string, params: unknown[]) => (calls.push(`sql:${/revision_fee_vnd = NULL, revision_by = NULL, answer_expires_at = NULL/.test(sql) ? 'standard-clears-revision' : 'standard'}:${String(params[1])}`), { rows: [], rowCount: 1 }) };
    const service = new AddressChangeService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, agreements as never, {} as never, {} as never);
    const result = await (service as unknown as { applySeenFee: (...args: unknown[]) => Promise<number | null> }).applySeenFee(context, { deliveryId: 'd', feeVnd: 25_000 }, request, driverSeen, 'drv-now', 1_000);
    return { result, calls };
  }

  it('revises an accepted agreed fee and keeps the Shipper', async () => {
    expect(await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer: 'CUSTOMER' }, req(), 35_000)).toEqual({ result: 35_000, calls: ['revise:25000->35000:drv-now'] });
  });

  it('keeps the old fee when the agreement could not be revised (it moved on meanwhile)', async () => {
    expect(await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer: 'CUSTOMER' }, req(), 35_000, false)).toEqual({ result: null, calls: ['revise:25000->35000:drv-now'] });
  });

  it.each(['CUSTOMER', 'SENDER'])('applies a fee the requesting customer pays as %s (courier included)', async (payer) => {
    expect((await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer }, req(), 35_000)).result).toBe(35_000);
  });

  it('keeps the old fee when the Recipient pays, who has not agreed to it', async () => {
    expect(await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer: 'RECIPIENT' }, req(), 35_000)).toEqual({ result: null, calls: [] });
  });

  it('updates a standard accepted fee directly', async () => {
    expect(await run({ feeMode: 'STANDARD', status: 'ACCEPTED', payer: 'CUSTOMER' }, req(), 35_000)).toEqual({ result: 35_000, calls: ['sql:standard-clears-revision:35000'] });
  });

  it.each([
    ['a standard agreement that is not accepted', { feeMode: 'STANDARD', status: 'LOCKED', payer: 'CUSTOMER' }],
    ['a trip with no agreement', undefined],
    ['a fee the Shop pays, which the Shop has not seen', { feeMode: 'AGREED', status: 'ACCEPTED', payer: 'SHOP' }],
    ['a fee the Shop pays on a standard trip', { feeMode: 'STANDARD', status: 'ACCEPTED', payer: 'SHOP' }],
  ])('keeps the old fee for %s', async (_name, agreement) => {
    expect(await run(agreement, req(), 35_000)).toEqual({ result: null, calls: [] });
  });

  it('does not even look at the agreement when a side saw another fee', async () => {
    expect(await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer: 'CUSTOMER' }, req(), 30_000)).toEqual({ result: null, calls: [] });
    expect(await run({ feeMode: 'AGREED', status: 'ACCEPTED', payer: 'CUSTOMER' }, req({ customerSeenFeeVnd: null }), 35_000)).toEqual({ result: null, calls: [] });
  });
});

describe('who pays decides whether the customer echo counts', () => {
  it('counts only when the requester is the payer', () => {
    expect(['CUSTOMER', 'SENDER', 'RECIPIENT', 'SHOP', undefined].map(requesterPaysFee)).toEqual([true, true, false, false, false]);
  });
});

describe('the preview tells whether the fee can apply', () => {
  const quote = { originalFeeVnd: 25_000, newFeeVnd: 35_000, feeDifferenceVnd: 10_000, newLat: 21, newLng: 105.8 };
  it('says so for who pays', () => {
    expect(previewView(quote, 'CUSTOMER').fee_applicable).toBe(true);
    expect(previewView(quote, 'SENDER').fee_applicable).toBe(true);
    expect(previewView(quote, undefined).fee_applicable).toBe(true);
    expect(previewView(quote, 'SHOP').fee_applicable).toBe(false);
    expect(previewView(quote, 'RECIPIENT').fee_applicable).toBe(false);
  });
});
