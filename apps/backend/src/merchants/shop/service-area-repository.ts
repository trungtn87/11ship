import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EARTH_RADIUS_M } from './shop-availability-sql';
import { ServiceAreaStatus } from './shop-types';

export interface ServiceAreaRow {
  readonly serviceAreaId: string;
  readonly status: ServiceAreaStatus;
  readonly coverage?: { readonly latitude: number; readonly longitude: number; readonly radiusMeters: number };
}

export interface ActiveServiceAreaRow {
  readonly serviceAreaId: string;
  readonly name: string;
}

export interface ServiceAreaCoverage extends ActiveServiceAreaRow {
  readonly latitude: number;
  readonly longitude: number;
  readonly radiusMeters: number;
}

export type PinPlacement = 'INSIDE' | 'OUTSIDE' | 'UNCONFIGURED';

export function distanceMeters(latA: number, lngA: number, latB: number, lngB: number): number {
  const radians = Math.PI / 180;
  const sinLat = Math.sin((latA - latB) * radians / 2);
  const sinLng = Math.sin((lngA - lngB) * radians / 2);
  const haversine = sinLat ** 2 + Math.cos(latA * radians) * Math.cos(latB * radians) * sinLng ** 2;
  return EARTH_RADIUS_M * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine))));
}

export function placeOfPin(area: Pick<ServiceAreaRow, 'coverage'>, latitude: number, longitude: number): PinPlacement {
  if (area.coverage === undefined) return 'UNCONFIGURED';
  return distanceMeters(latitude, longitude, area.coverage.latitude, area.coverage.longitude) <= area.coverage.radiusMeters ? 'INSIDE' : 'OUTSIDE';
}

export function assertPinInArea(area: ServiceAreaRow, latitude: number | null, longitude: number | null): void {
  if (latitude === null || longitude === null) return;
  if (placeOfPin(area, latitude, longitude) === 'OUTSIDE') {
    throw new AppError('PICKUP_OUTSIDE_SERVICE_AREA');
  }
}

export function containingServiceArea(rows: readonly ServiceAreaCoverage[], latitude: number, longitude: number): ActiveServiceAreaRow | undefined {
  return [...rows].sort((a, b) => a.radiusMeters - b.radiusMeters || a.serviceAreaId.localeCompare(b.serviceAreaId))
    .find((row) => distanceMeters(latitude, longitude, row.latitude, row.longitude) <= row.radiusMeters);
}

@Injectable()
export class ServiceAreaRepository {
  async resolve(context: TransactionContext, latitude: number, longitude: number): Promise<ActiveServiceAreaRow | undefined> {
    const result = await context.query<{ service_area_id: string; name: string; coverage_lat: number; coverage_lng: number; coverage_radius_m: number }>(
      `SELECT service_area_id, name, coverage_lat, coverage_lng, coverage_radius_m
         FROM app.service_areas
        WHERE status = 'ACTIVE' AND coverage_radius_m IS NOT NULL`,
    );
    return containingServiceArea(result.rows.map((row) => ({
      serviceAreaId: row.service_area_id, name: row.name,
      latitude: row.coverage_lat, longitude: row.coverage_lng, radiusMeters: row.coverage_radius_m,
    })), latitude, longitude);
  }

  async lockShared(context: TransactionContext, serviceAreaId: string): Promise<ServiceAreaRow | undefined> {
    const result = await context.query<{ service_area_id: string; status: ServiceAreaStatus; coverage_lat: number | null; coverage_lng: number | null; coverage_radius_m: number | null }>(
      `SELECT service_area_id, status, coverage_lat, coverage_lng, coverage_radius_m
         FROM app.service_areas
        WHERE service_area_id = $1::uuid
          FOR SHARE`,
      [serviceAreaId],
    );
    const row = result.rows[0];
    if (row === undefined) return undefined;
    const configured = row.coverage_lat !== null && row.coverage_lng !== null && row.coverage_radius_m !== null;
    return {
      serviceAreaId: row.service_area_id,
      status: row.status,
      ...(configured ? { coverage: { latitude: Number(row.coverage_lat), longitude: Number(row.coverage_lng), radiusMeters: Number(row.coverage_radius_m) } } : {}),
    };
  }

  async listAll(context: TransactionContext): Promise<{ serviceAreaId: string; name: string; status: ServiceAreaStatus }[]> {
    const result = await context.query<{ service_area_id: string; name: string; status: ServiceAreaStatus }>(
      `SELECT service_area_id, name, status FROM app.service_areas ORDER BY name ASC, service_area_id ASC`,
    );
    return result.rows.map((row) => ({ serviceAreaId: row.service_area_id, name: row.name, status: row.status }));
  }

  async listActive(context: TransactionContext): Promise<ActiveServiceAreaRow[]> {
    const result = await context.query<{ service_area_id: string; name: string }>(
      `SELECT service_area_id, name
         FROM app.service_areas
        WHERE status = 'ACTIVE'
        ORDER BY name ASC, service_area_id ASC`,
    );
    return result.rows.map((row) => ({ serviceAreaId: row.service_area_id, name: row.name }));
  }
}
