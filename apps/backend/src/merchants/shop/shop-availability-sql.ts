
export const AVAILABILITY_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export const PRODUCTION_CLOCK = 'clock_timestamp()';

export type SnapshotSource = 'owner' | 'shop';

export function inHoursSql(shopIdRef: string): string {
  return `EXISTS (
         SELECT 1
           FROM app.shop_business_hours h
          CROSS JOIN LATERAL (
            SELECT (h.weekday - 1) * 1440 + h.start_minute AS open_at,
                   (h.weekday - 1 + h.end_day_offset) * 1440 + h.end_minute AS close_at
          ) w
          WHERE h.shop_id = ${shopIdRef}
            AND ((l.week_minute >= w.open_at AND l.week_minute < w.close_at)
              OR (l.week_minute + 10080 >= w.open_at AND l.week_minute + 10080 < w.close_at))
       )`;
}

export function hasHoursSql(shopIdRef: string): string {
  return `EXISTS (SELECT 1 FROM app.shop_business_hours bh WHERE bh.shop_id = ${shopIdRef})`;
}

export function hasPickupPointSql(shopAlias: string): string {
  return `(${shopAlias}.pickup_lat IS NOT NULL AND ${shopAlias}.pickup_lng IS NOT NULL AND NOT (${shopAlias}.pickup_lat = 0 AND ${shopAlias}.pickup_lng = 0))`;
}

export const EARTH_RADIUS_M = 6371008.8;

export function pinInAreaSql(shopAlias: string, areaAlias: string): string {
  return `(${areaAlias}.coverage_radius_m IS NULL OR ${shopAlias}.pickup_lat IS NULL OR ${shopAlias}.pickup_lng IS NULL
     OR ${pinInCircleSql(shopAlias, `${areaAlias}.coverage_lat`, `${areaAlias}.coverage_lng`, `${areaAlias}.coverage_radius_m`)})`;
}

export function pinInCircleSql(shopAlias: string, latExpr: string, lngExpr: string, radiusExpr: string): string {
  return `(${EARTH_RADIUS_M} * 2 * asin(sqrt(least(1.0, greatest(0.0,
          power(sin(radians(${shopAlias}.pickup_lat - ${latExpr}) / 2), 2)
          + cos(radians(${shopAlias}.pickup_lat)) * cos(radians(${latExpr})) * power(sin(radians(${shopAlias}.pickup_lng - ${lngExpr}) / 2), 2))))) <= ${radiusExpr})`;
}

export function localTimeCtes(clockExpression: string): string {
  return `WITH clock AS MATERIALIZED (
  SELECT ${clockExpression} AS instant
),
local_time AS MATERIALIZED (
  SELECT c.instant,
         EXTRACT(EPOCH FROM (
           (c.instant AT TIME ZONE '${AVAILABILITY_TIME_ZONE}')
           - date_trunc('week', c.instant AT TIME ZONE '${AVAILABILITY_TIME_ZONE}')
         )) / 60 AS week_minute
    FROM clock c
)`;
}

const SELECT_LIST = `
SELECT s.logo, (s.banner IS NOT NULL) AS has_banner, s.shop_id, s.name, s.contact_phone_normalized, s.zalo, s.facebook, s.address_text, s.pickup_lat, s.pickup_lng,
       s.service_area_id, s.status, s.version,
       a.status AS area_status,
       ${hasPickupPointSql('s')} AS has_pickup_point,
       -- Issue #252: the pin lies inside the circle configured for the area (true while the area has no geometry: not provable, legacy-compatible).
       ${pinInAreaSql('s', 'a')} AS pickup_in_area,
       to_char(date_trunc('milliseconds', s.activated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS activated_at,
       s.setup_request_note,
       to_char(date_trunc('milliseconds', s.setup_request_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS setup_request_at,
       to_char(date_trunc('milliseconds', l.instant) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS evaluated_at,
       COALESCE(
         (SELECT json_agg(
                   json_build_object(
                     'weekday', h.weekday,
                     'start_minute', h.start_minute,
                     'end_minute', h.end_minute,
                     'end_day_offset', h.end_day_offset
                   )
                   ORDER BY h.weekday, h.start_minute, h.end_minute, h.end_day_offset
                 )
            FROM app.shop_business_hours h
           WHERE h.shop_id = s.shop_id),
         '[]'::json
       ) AS hours,
       EXISTS (SELECT 1 FROM app.shop_business_hours h WHERE h.shop_id = s.shop_id) AS has_hours,
       -- Owner decision 2026-10-14: a shop whose OWNER account is locked takes no new orders (availability reads SHOP_DISABLED).
       -- Unlocking the account restores this answer only; the shop row itself is never touched by a lock or an unlock.
       EXISTS (
         SELECT 1 FROM app.shop_members om JOIN app.users ou ON ou.user_id = om.user_id
          WHERE om.shop_id = s.shop_id AND om.member_role = 'OWNER' AND (ou.status <> 'ACTIVE' OR ou.delete_requested_at IS NOT NULL)
       ) AS owner_locked,
       ${inHoursSql('s.shop_id')} AS in_hours`;

const FROM_OWNER = `
  FROM app.shop_members m
  JOIN app.shops s ON s.shop_id = m.shop_id
  LEFT JOIN app.service_areas a ON a.service_area_id = s.service_area_id
 CROSS JOIN local_time l
 WHERE m.user_id = $1::uuid AND m.member_role = 'OWNER'`;

const FROM_SHOP = `
  FROM app.shops s
  LEFT JOIN app.service_areas a ON a.service_area_id = s.service_area_id
 CROSS JOIN local_time l
 WHERE s.shop_id = $1::uuid`;

export function buildAvailabilitySnapshotSql(clockExpression: string, source: SnapshotSource): string {
  return `
${localTimeCtes(clockExpression)}${SELECT_LIST}${source === 'owner' ? FROM_OWNER : FROM_SHOP}`;
}

export const OWNER_SNAPSHOT_SQL = buildAvailabilitySnapshotSql(PRODUCTION_CLOCK, 'owner');
export const SHOP_SNAPSHOT_SQL = buildAvailabilitySnapshotSql(PRODUCTION_CLOCK, 'shop');
