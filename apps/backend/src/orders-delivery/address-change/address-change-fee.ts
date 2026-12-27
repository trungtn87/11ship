import { AddressChangeRequestRow } from './address-change-repository';

export function coordsEqual(lat1: number | null, lng1: number | null, lat2: number | null, lng2: number | null): boolean {
  if (lat1 === null || lng1 === null || lat2 === null || lng2 === null) {
    return false;
  }
  return Math.abs(lat1 - lat2) < 0.00001 && Math.abs(lng1 - lng2) < 0.00001;
}

export function seenFeeToApply(req: AddressChangeRequestRow, deliveryFeeVnd: number | null, driverSeenFeeVnd: number | null): number | null {
  const newFeeVnd = req.newFeeVnd;
  if (
    newFeeVnd === null ||
    req.newDistanceM === null ||
    req.newLat === null ||
    req.newLng === null ||
    coordsEqual(req.newLat, req.newLng, req.originalLat, req.originalLng) ||
    deliveryFeeVnd === null ||
    newFeeVnd === deliveryFeeVnd ||
    req.originalFeeVnd !== deliveryFeeVnd ||
    req.customerSeenFeeVnd !== newFeeVnd ||
    driverSeenFeeVnd !== newFeeVnd
  ) {
    return null;
  }
  return newFeeVnd;
}

export function requesterPaysFee(payer: string | undefined): boolean {
  return payer === 'CUSTOMER' || payer === 'SENDER';
}
