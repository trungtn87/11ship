import { ShopBanner, ShopLogo } from './shop-logo';
import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CLOCK_CTE, toSafeInteger } from './shop-db';
import { OWNER_MEMBER_ROLE, ShopStatus } from './shop-types';

export interface ShopProfileFields {
  readonly logo?: ShopLogo | null;
  readonly banner?: ShopBanner | null;
  readonly name: string;
  readonly contactPhoneNormalized: string;
  readonly zalo: string | null;
  readonly facebook: string | null;
  readonly addressText: string;
  readonly pickupLat: number | null;
  readonly pickupLng: number | null;
  readonly serviceAreaId: string | null;
}

export interface ShopRow extends ShopProfileFields {
  readonly shopId: string;
  readonly status: ShopStatus;
  readonly acceptingOrders: boolean;
  readonly version: number;
  readonly activatedAt?: string | null;
}

interface RawShop {
  logo?: ShopLogo | null;
  banner?: ShopBanner | null;
  shop_id: string;
  name: string;
  contact_phone_normalized: string;
  zalo: string | null;
  facebook: string | null;
  address_text: string;
  pickup_lat: number | null;
  pickup_lng: number | null;
  service_area_id: string | null;
  status: ShopStatus;
  accepting_orders: boolean;
  version: string;
  activated_at?: string | null;
}

function toShop(row: RawShop): ShopRow {
  return {
    shopId: row.shop_id,
    ...(row.logo == null ? {} : { logo: row.logo }),
    ...(row.banner == null ? {} : { banner: row.banner }),
    name: row.name,
    contactPhoneNormalized: row.contact_phone_normalized,
    zalo: row.zalo,
    facebook: row.facebook,
    addressText: row.address_text,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    serviceAreaId: row.service_area_id,
    status: row.status,
    acceptingOrders: row.accepting_orders,
    version: toSafeInteger(row.version),
    activatedAt: row.activated_at ?? null,
  };
}


export interface ShopMapPin {
  shopId: string;
  name: string;
  lat: number;
  lng: number;
  serviceAreaId: string | null;
}

@Injectable()
export class ShopRepository {
  async dashboardCounts(context: TransactionContext): Promise<{total:number;active:number}> {
    const r=(await context.query<{total:string;active:string}>("SELECT count(*)::text AS total,count(*) FILTER(WHERE status='ACTIVE')::text AS active FROM app.shops")).rows[0]!;
    return {total:toSafeInteger(r.total),active:toSafeInteger(r.active)};
  }
  async mapPins(context: TransactionContext, limit: number): Promise<{ pins: ShopMapPin[]; withoutPin: number }> {
    const rows = await context.query<{ shop_id: string; name: string; pickup_lat: number | string; pickup_lng: number | string; service_area_id: string | null }>(
      `SELECT shop_id::text AS shop_id, name, pickup_lat, pickup_lng, service_area_id::text AS service_area_id
         FROM app.shops
        WHERE status = 'ACTIVE' AND pickup_lat IS NOT NULL AND pickup_lng IS NOT NULL AND NOT (pickup_lat = 0 AND pickup_lng = 0)
        ORDER BY shop_id LIMIT $1::int`,
      [limit],
    );
    const missing = await context.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.shops WHERE status = 'ACTIVE' AND (pickup_lat IS NULL OR pickup_lng IS NULL OR (pickup_lat = 0 AND pickup_lng = 0))`,
    );
    return {
      pins: rows.rows.map((r) => ({ shopId: r.shop_id, name: r.name, lat: Number(r.pickup_lat), lng: Number(r.pickup_lng), serviceAreaId: r.service_area_id })),
      withoutPin: Number(missing.rows[0]?.n ?? '0'),
    };
  }

  async namesOf(context:TransactionContext,ids:readonly string[]):Promise<ReadonlyMap<string,string>> {
    const rows=(await context.query<{shop_id:string;name:string}>('SELECT shop_id,name FROM app.shops WHERE shop_id=ANY($1::uuid[])',[ids])).rows;
    return new Map(rows.map(r=>[r.shop_id,r.name]));
  }

  async identitiesOf(context: TransactionContext, ids: readonly string[]): Promise<ReadonlyMap<string, { name: string; phone: string }>> {
    const result = await context.query<{ shop_id: string; name: string; phone: string }>(
      'SELECT shop_id::text AS shop_id, name, contact_phone_normalized AS phone FROM app.shops WHERE shop_id = ANY($1::uuid[])',
      [[...new Set(ids)]],
    );
    return new Map(result.rows.map((row) => [row.shop_id, { name: row.name, phone: row.phone }]));
  }

  async saveLogo(context: TransactionContext, shopId: string, logo: ShopLogo | null | undefined): Promise<void> {
    if (logo === undefined) return;
    await context.query('UPDATE app.shops SET logo = $2::jsonb WHERE shop_id = $1::uuid', [shopId, logo === null ? null : JSON.stringify(logo)]);
  }

  async saveBanner(context: TransactionContext, shopId: string, banner: ShopBanner | null | undefined): Promise<void> {
    if (banner === undefined) return;
    await context.query('UPDATE app.shops SET banner = $2::jsonb WHERE shop_id = $1::uuid', [shopId, banner === null ? null : JSON.stringify(banner)]);
  }

  async bannerOf(context: TransactionContext, shopId: string): Promise<ShopBanner | undefined> {
    const result = await context.query<{ banner: ShopBanner | null }>('SELECT banner FROM app.shops WHERE shop_id = $1::uuid', [shopId]);
    return result.rows[0]?.banner ?? undefined;
  }

  async publicLogo(context: TransactionContext, shopId: string): Promise<ShopLogo | undefined> {
    const result = await context.query<{ logo: ShopLogo }>(`SELECT s.logo FROM app.shops s
      JOIN app.service_areas a ON a.service_area_id = s.service_area_id
      WHERE s.shop_id = $1::uuid AND s.status = 'ACTIVE' AND a.status = 'ACTIVE' AND s.logo IS NOT NULL
      AND (s.pickup_lat IS NOT NULL AND s.pickup_lng IS NOT NULL AND NOT (s.pickup_lat = 0 AND s.pickup_lng = 0))
      AND EXISTS (SELECT 1 FROM app.shop_business_hours bh WHERE bh.shop_id = s.shop_id)
      AND NOT EXISTS (SELECT 1 FROM app.shop_members m JOIN app.users u ON u.user_id = m.user_id
        WHERE m.shop_id = s.shop_id AND m.member_role = 'OWNER' AND u.status <> 'ACTIVE')`, [shopId]);
    return result.rows[0]?.logo;
  }

  async ownerUserIdOfShop(context: TransactionContext, shopId: string): Promise<string | undefined> {
    const result = await context.query<{ user_id: string }>(`SELECT user_id FROM app.shop_members WHERE shop_id = $1::uuid AND member_role = $2`, [shopId, OWNER_MEMBER_ROLE]);
    return result.rows[0]?.user_id;
  }

  async isOwnerOfShop(context: TransactionContext, shopId: string, userId: string): Promise<boolean> {
    return (await this.ownerUserIdOfShop(context, shopId)) === userId;
  }

  async lockOwnedShop(context: TransactionContext, userId: string): Promise<ShopRow | undefined> {
    const membership = await context.query<{ shop_id: string }>(
      `SELECT shop_id
         FROM app.shop_members
        WHERE user_id = $1::uuid AND member_role = $2
          FOR UPDATE`,
      [userId, OWNER_MEMBER_ROLE],
    );
    const owned = membership.rows[0];
    if (owned === undefined) {
      return undefined;
    }
    const shop = await context.query<RawShop>(
      `SELECT shop_id, name, contact_phone_normalized, zalo, facebook, address_text, pickup_lat, pickup_lng,
              service_area_id, status, accepting_orders, version, logo, to_char(date_trunc('milliseconds', activated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS activated_at
         FROM app.shops
        WHERE shop_id = $1::uuid
          FOR UPDATE`,
      [owned.shop_id],
    );
    const row = shop.rows[0];
    if (row === undefined) {
      throw new TechnicalError('internal', 'Shop of an owner membership was not found');
    }
    return toShop(row);
  }

  async lockShopShared(context: TransactionContext, shopId: string): Promise<ShopRow | undefined> {
    const result = await context.query<RawShop>(
      `SELECT shop_id, name, contact_phone_normalized, zalo, facebook, address_text, pickup_lat, pickup_lng,
              service_area_id, status, accepting_orders, version, logo, to_char(date_trunc('milliseconds', activated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS activated_at
         FROM app.shops WHERE shop_id = $1::uuid FOR SHARE`,
      [shopId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toShop(row);
  }

  async lockShopForUpdate(context: TransactionContext, shopId: string): Promise<ShopRow | undefined> {
    const result = await context.query<RawShop>(
      `SELECT shop_id, name, contact_phone_normalized, zalo, facebook, address_text, pickup_lat, pickup_lng,
              service_area_id, status, accepting_orders, version, logo, to_char(date_trunc('milliseconds', activated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS activated_at
         FROM app.shops WHERE shop_id = $1::uuid FOR UPDATE`,
      [shopId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toShop(row);
  }

  async changeStatus(context: TransactionContext, shopId: string, from: 'ACTIVE' | 'DISABLED', to: 'ACTIVE' | 'DISABLED', expectedVersion: number): Promise<number> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.shops
          SET status = $4,
              version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = $2 AND version = $3::bigint
        RETURNING version`,
      [shopId, from, expectedVersion, to],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Shop status was not changed');
    }
    return toSafeInteger(row.version);
  }

  async findOwnedShop(context: TransactionContext, userId: string): Promise<ShopRow | undefined> {
    const result = await context.query<RawShop>(
      `SELECT s.shop_id, s.name, s.contact_phone_normalized, s.zalo, s.facebook, s.address_text, s.pickup_lat,
              s.pickup_lng, s.service_area_id, s.status, s.accepting_orders, s.version, s.logo, s.banner,
              to_char(date_trunc('milliseconds', s.activated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS activated_at
         FROM app.shop_members m
         JOIN app.shops s ON s.shop_id = m.shop_id
        WHERE m.user_id = $1::uuid AND m.member_role = $2`,
      [userId, OWNER_MEMBER_ROLE],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toShop(row);
  }

  async insertDraft(context: TransactionContext, shopId: string, profile: ShopProfileFields): Promise<void> {
    const result = await context.query(
      `INSERT INTO app.shops (
         shop_id, name, contact_phone_normalized, zalo, facebook, address_text, pickup_lat, pickup_lng,
         service_area_id, status, accepting_orders, version, created_at, updated_at
       )
       SELECT $1::uuid, $2, $3, $4, $5, $6, $7::double precision, $8::double precision, $9::uuid,
              'INCOMPLETE', false, 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock`,
      [
        shopId,
        profile.name,
        profile.contactPhoneNormalized,
        profile.zalo,
        profile.facebook,
        profile.addressText,
        profile.pickupLat,
        profile.pickupLng,
        profile.serviceAreaId,
      ],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Shop was not written');
    }
  }

  async insertOwnerMembership(context: TransactionContext, shopId: string, userId: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.shop_members (shop_id, user_id, member_role, created_at)
       SELECT $1::uuid, $2::uuid, $3, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT DO NOTHING`,
      [shopId, userId, OWNER_MEMBER_ROLE],
    );
    return result.rowCount === 1;
  }

  async updateDraft(
    context: TransactionContext,
    shopId: string,
    expectedVersion: number,
    profile: ShopProfileFields,
  ): Promise<number> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.shops
          SET name = $3,
              contact_phone_normalized = $4,
              zalo = $5,
              facebook = $6,
              address_text = $7,
              pickup_lat = $8::double precision,
              pickup_lng = $9::double precision,
              service_area_id = $10::uuid,
              version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = 'INCOMPLETE' AND version = $2::bigint
        RETURNING version`,
      [
        shopId,
        expectedVersion,
        profile.name,
        profile.contactPhoneNormalized,
        profile.zalo,
        profile.facebook,
        profile.addressText,
        profile.pickupLat,
        profile.pickupLng,
        profile.serviceAreaId,
      ],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Shop draft was not updated');
    }
    return toSafeInteger(row.version);
  }

  async updateActiveProfile(
    context: TransactionContext,
    shopId: string,
    expectedVersion: number,
    profile: ShopProfileFields,
  ): Promise<number> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.shops
          SET name = $3,
              contact_phone_normalized = $4,
              zalo = $5,
              facebook = $6,
              address_text = $7,
              pickup_lat = $8::double precision,
              pickup_lng = $9::double precision,
              service_area_id = $10::uuid,
              version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = 'ACTIVE' AND version = $2::bigint
        RETURNING version`,
      [
        shopId,
        expectedVersion,
        profile.name,
        profile.contactPhoneNormalized,
        profile.zalo,
        profile.facebook,
        profile.addressText,
        profile.pickupLat,
        profile.pickupLng,
        profile.serviceAreaId,
      ],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Shop profile was not updated');
    }
    return toSafeInteger(row.version);
  }

  async advanceVersion(context: TransactionContext, shopId: string, expectedVersion: number): Promise<number> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.shops
          SET version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = 'ACTIVE' AND version = $2::bigint
        RETURNING version`,
      [shopId, expectedVersion],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Shop version was not advanced');
    }
    return toSafeInteger(row.version);
  }

  async markActivated(context: TransactionContext, shopId: string): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.shops
          SET activated_at = date_trunc('milliseconds', clock_timestamp()),
              setup_request_note = NULL,
              setup_request_at = NULL,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = 'ACTIVE' AND activated_at IS NULL`,
      [shopId],
    );
    return result.rowCount === 1;
  }

  async setSetupRequest(context: TransactionContext, shopId: string, note: string): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.shops
          SET setup_request_note = $2,
              setup_request_at = date_trunc('milliseconds', clock_timestamp()),
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND setup_request_note IS DISTINCT FROM $2`,
      [shopId, note],
    );
    return result.rowCount === 1;
  }

  async clearSetupRequest(context: TransactionContext, shopId: string): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.shops
          SET setup_request_note = NULL, setup_request_at = NULL, updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND setup_request_note IS NOT NULL`,
      [shopId],
    );
    return result.rowCount === 1;
  }

  async activate(context: TransactionContext, shopId: string, expectedVersion: number): Promise<number> {
    const result = await context.query<{ version: string }>(
      `UPDATE app.shops
          SET status = 'ACTIVE',
              accepting_orders = false,
              version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE shop_id = $1::uuid AND status = 'INCOMPLETE' AND version = $2::bigint
        RETURNING version`,
      [shopId, expectedVersion],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Shop was not activated');
    }
    return toSafeInteger(row.version);
  }
}
