import { ShopLogo } from './shop-logo';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { BusinessInterval, BusinessIntervalWire, fromWire } from './business-hours';
import { buildAvailabilitySnapshotSql, OWNER_SNAPSHOT_SQL, SHOP_SNAPSHOT_SQL } from './shop-availability-sql';
import { toSafeInteger } from './shop-db';
import { SERVICE_AREA_STATUSES, SHOP_STATUSES, ShopAvailability, ShopStatus } from './shop-types';

export interface RawShopSnapshot {
  logo?: ShopLogo | null;
  has_banner?: boolean;
  shop_id: string;
  name: string;
  contact_phone_normalized: string;
  zalo: string | null;
  facebook: string | null;
  address_text: string;
  pickup_lat: number | null;
  pickup_lng: number | null;
  service_area_id: string | null;
  status: string;
  version: string;
  area_status: string | null;
  evaluated_at: string;
  hours: unknown;
  has_hours: boolean;
  in_hours: boolean;
  has_pickup_point?: boolean;
  pickup_in_area?: boolean;
  activated_at?: string | null;
  setup_request_note?: string | null;
  setup_request_at?: string | null;
  owner_locked?: boolean;
}

export interface ShopSnapshot {
  readonly logo?: ShopLogo;
  readonly hasBanner?: boolean;
  readonly shopId: string;
  readonly name: string;
  readonly contactPhoneNormalized: string;
  readonly zalo: string | null;
  readonly facebook: string | null;
  readonly addressText: string;
  readonly pickupLat: number | null;
  readonly pickupLng: number | null;
  readonly serviceAreaId: string | null;
  readonly status: ShopStatus;
  readonly version: number;
  readonly hours: readonly BusinessInterval[];
  readonly availability: ShopAvailability;
  readonly hasPickupPoint: boolean;
  readonly pickupInArea?: boolean;
  readonly activatedAt: string | null;
  readonly setupRequest: { readonly note: string; readonly at: string } | null;
  readonly ownerLocked: boolean;
  readonly areaStatus: string | null;
}

const SHOP_AT_SQL = buildAvailabilitySnapshotSql('$2::timestamptz', 'shop');

const EVALUATED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isShopStatus(value: string): value is ShopStatus {
  return (SHOP_STATUSES as readonly string[]).includes(value);
}

function broken(): never {
  throw new TechnicalError('internal', 'Database returned an unexpected shop snapshot');
}

function parseHours(raw: unknown): BusinessInterval[] {
  if (!Array.isArray(raw)) {
    return broken();
  }
  return raw.map((entry: unknown): BusinessInterval => {
    if (typeof entry !== 'object' || entry === null) {
      return broken();
    }
    const wire = entry as Record<string, unknown>;
    return fromWire({
      weekday: toSafeInteger(wire.weekday),
      start_minute: toSafeInteger(wire.start_minute),
      end_minute: toSafeInteger(wire.end_minute),
      end_day_offset: toSafeInteger(wire.end_day_offset),
    } satisfies BusinessIntervalWire);
  });
}

export function evaluateAvailability(
  status: string,
  areaStatus: string | null,
  hasHours: boolean,
  inHours: boolean,
  evaluatedAt: string,
  ownerLocked = false,
  hasPickupPoint = true,
  pickupInArea = true,
): ShopAvailability {
  if (!isShopStatus(status) || !EVALUATED_AT_PATTERN.test(evaluatedAt)) {
    return broken();
  }
  if (status === 'DISABLED' || ownerLocked) {
    return { online: false, reason: 'SHOP_DISABLED', evaluatedAt };
  }
  if (status === 'INCOMPLETE') {
    return { online: false, reason: 'SHOP_INCOMPLETE', evaluatedAt };
  }
  if (areaStatus === null || !(SERVICE_AREA_STATUSES as readonly string[]).includes(areaStatus)) {
    return broken();
  }
  if (areaStatus !== 'ACTIVE') {
    return { online: false, reason: 'SERVICE_AREA_INACTIVE', evaluatedAt };
  }
  if (!hasHours) {
    return { online: false, reason: 'NO_BUSINESS_HOURS', evaluatedAt };
  }
  if (!hasPickupPoint || !pickupInArea) {
    return { online: false, reason: 'NO_PICKUP_POINT', evaluatedAt };
  }
  if (!inHours) {
    return { online: false, reason: 'OUTSIDE_BUSINESS_HOURS', evaluatedAt };
  }
  return { online: true, reason: 'ONLINE', evaluatedAt };
}

export function toShopSnapshot(row: RawShopSnapshot): ShopSnapshot {
  if (typeof row.has_hours !== 'boolean' || typeof row.in_hours !== 'boolean' || !isShopStatus(row.status)) {
    return broken();
  }
  return {
    shopId: row.shop_id,
    ...(row.logo == null ? {} : { logo: row.logo }),
    ...(row.has_banner === true ? { hasBanner: true } : {}),
    name: row.name,
    contactPhoneNormalized: row.contact_phone_normalized,
    zalo: row.zalo,
    facebook: row.facebook,
    addressText: row.address_text,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    serviceAreaId: row.service_area_id,
    status: row.status,
    version: toSafeInteger(row.version),
    hours: parseHours(row.hours),
    availability: evaluateAvailability(row.status, row.area_status, row.has_hours, row.in_hours, row.evaluated_at, row.owner_locked === true, row.has_pickup_point ?? (row.pickup_lat !== null && row.pickup_lng !== null), row.pickup_in_area ?? true),
    hasPickupPoint: row.has_pickup_point ?? (row.pickup_lat !== null && row.pickup_lng !== null),
    pickupInArea: row.pickup_in_area ?? true,
    activatedAt: row.activated_at ?? null,
    setupRequest: row.setup_request_note == null || row.setup_request_at == null ? null : { note: row.setup_request_note, at: row.setup_request_at },
    ownerLocked: row.owner_locked === true,
    areaStatus: row.area_status,
  };
}

@Injectable()
export class ShopAvailabilityReader {
  async snapshotOfOwner(context: TransactionContext, userId: string): Promise<ShopSnapshot | undefined> {
    const result = await context.query<RawShopSnapshot>(OWNER_SNAPSHOT_SQL, [userId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toShopSnapshot(row);
  }

  async snapshotOfShop(context: TransactionContext, shopId: string): Promise<ShopSnapshot | undefined> {
    const result = await context.query<RawShopSnapshot>(SHOP_SNAPSHOT_SQL, [shopId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toShopSnapshot(row);
  }

  async snapshotOfShopAt(context: TransactionContext, shopId: string, atMs: number): Promise<ShopSnapshot | undefined> {
    const result = await context.query<RawShopSnapshot>(SHOP_AT_SQL, [shopId, new Date(atMs).toISOString()]);
    const row = result.rows[0];
    return row === undefined ? undefined : toShopSnapshot(row);
  }

  async availabilityOf(context: TransactionContext, shopId: string): Promise<ShopAvailability> {
    const result = await context.query<RawShopSnapshot>(SHOP_SNAPSHOT_SQL, [shopId]);
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    return toShopSnapshot(row).availability;
  }
}
