import { describe, expect, it } from '@jest/globals';
import { countsAsEligibleShipper } from './shipper-eligible-metric';

describe('shippers_eligible counting', () => {
  it('charging: the available money must cover the commission', () => {
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: 1000n, feeFree: false, commissionVnd: 1000n })).toBe(true);
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: 999n, feeFree: false, commissionVnd: 1000n })).toBe(false);
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: 0n, feeFree: false, commissionVnd: 1000n })).toBe(false);
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: undefined, feeFree: false, commissionVnd: 1000n })).toBe(false);
  });

  it('free: a shipper with no money at all still counts', () => {
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: 0n, feeFree: true, commissionVnd: 0n })).toBe(true);
    expect(countsAsEligibleShipper({ otherReasons: 0, availableVnd: 0n, feeFree: true, commissionVnd: 1000n })).toBe(true);
  });

  it('free does not hide any other reason', () => {
    expect(countsAsEligibleShipper({ otherReasons: 1, availableVnd: 0n, feeFree: true, commissionVnd: 0n })).toBe(false);
    expect(countsAsEligibleShipper({ otherReasons: 2, availableVnd: 5000n, feeFree: false, commissionVnd: 1000n })).toBe(false);
  });
});
