
export const SHIPPER_SEARCH_RADIUS_M = 3000;

export type EligibilityReason =
  | 'DRIVER_NOT_ACTIVE'
  | 'DRIVER_NOT_ACCEPTING'
  | 'DRIVER_BANK_NOT_VERIFIED'
  | 'DELIVERY_NOT_AVAILABLE'
  | 'DELIVERY_SEARCH_EXPIRED'
  | 'LOCATION_UNAVAILABLE'
  | 'LOCATION_STALE'
  | 'SHOP_LOCATION_MISSING'
  | 'OUT_OF_SEARCH_RADIUS'
  | 'ACTIVE_LIMIT_REACHED'
  | 'WALLET_UNAVAILABLE'
  | 'BALANCE_TOO_LOW'
  | 'FUNDING_TOO_LOW'
  | 'DEPENDENCY_NOT_READY';

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

export interface EligibilityFacts {
  readonly nowMs: number;
  readonly driver: {
    readonly status: string;
    readonly acceptingDeliveries: boolean;
    readonly driverType: 'EXTERNAL' | 'PLATFORM';
    readonly bankVerified: boolean;
  };
  readonly delivery:
    | undefined
    | {
        readonly searching: boolean;
        readonly hasShipper: boolean;
        readonly searchExpiresAtMs: number;
        readonly shop: LatLng | null;
        readonly locationOptional?: boolean;
        readonly requiredHoldVnd: bigint | null;
      };
  readonly location: undefined | { readonly point: LatLng; readonly fresh: boolean; readonly valid: boolean };
  readonly activeCount: number | undefined;
  readonly availableVnd: bigint | undefined;
  readonly fundingMet?: boolean;
  readonly externalMaxDeliveries: number;
}

export interface EligibilityVerdict {
  readonly eligible: boolean;
  readonly reasons: readonly EligibilityReason[];
  readonly distanceToShopM: number | null;
}

const EARTH_RADIUS_M = 6_371_008.8;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const isValidPoint = (p: LatLng | null | undefined): p is LatLng =>
  p !== null && p !== undefined && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;

export function evaluateEligibility(facts: EligibilityFacts): EligibilityVerdict {
  const reasons: EligibilityReason[] = [];
  const { driver, delivery, location } = facts;
  const platform = driver.driverType === 'PLATFORM';

  if (driver.status !== 'ACTIVE') {
    reasons.push('DRIVER_NOT_ACTIVE');
  }
  if (!driver.acceptingDeliveries) {
    reasons.push('DRIVER_NOT_ACCEPTING');
  }
  if (delivery === undefined) {
    reasons.push('DEPENDENCY_NOT_READY');
  } else if (!delivery.searching || delivery.hasShipper) {
    reasons.push('DELIVERY_NOT_AVAILABLE');
  } else if (facts.nowMs >= delivery.searchExpiresAtMs) {
    reasons.push('DELIVERY_SEARCH_EXPIRED');
  }

  let distance: number | null = null;
  if (location === undefined || !isValidPoint(location.point) || !location.valid) {
    reasons.push('LOCATION_UNAVAILABLE');
  } else if (!location.fresh) {
    reasons.push('LOCATION_STALE');
  } else if (delivery !== undefined) {
    if (!isValidPoint(delivery.shop)) {
      if (!delivery.locationOptional) {
        reasons.push('SHOP_LOCATION_MISSING');
      }
    } else {
      distance = haversineMeters(delivery.shop, location.point);
      if (!platform && distance > SHIPPER_SEARCH_RADIUS_M) {
        reasons.push('OUT_OF_SEARCH_RADIUS');
      }
    }
  }

  if (facts.activeCount === undefined) {
    if (!reasons.includes('DEPENDENCY_NOT_READY')) {
      reasons.push('DEPENDENCY_NOT_READY');
    }
  } else if (!platform && facts.activeCount >= facts.externalMaxDeliveries) {
    reasons.push('ACTIVE_LIMIT_REACHED');
  }

  if (facts.availableVnd === undefined || (delivery !== undefined && delivery.requiredHoldVnd === null)) {
    reasons.push('WALLET_UNAVAILABLE');
  } else if (delivery !== undefined && delivery.requiredHoldVnd !== null && delivery.requiredHoldVnd > 0n && (facts.availableVnd <= 0n || facts.availableVnd < delivery.requiredHoldVnd)) {
    reasons.push('BALANCE_TOO_LOW');
  }
  if (facts.fundingMet === false) {
    reasons.push('FUNDING_TOO_LOW');
  }

  return { eligible: reasons.length === 0, reasons, distanceToShopM: distance === null ? null : Math.round(distance) };
}
