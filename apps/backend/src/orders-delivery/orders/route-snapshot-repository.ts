import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { RouteLeg } from '../delivery/m14-route-client';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface RouteSnapshotRow {
  readonly id: string;
  readonly routeVersion: string;
  readonly distanceM: number;
  readonly durationS: number;
  readonly geometry: string;
}

interface RawRouteSnapshot {
  id: string;
  route_version: string;
  distance_m: number;
  duration_s: number;
  geometry: string;
}

function toRow(row: RawRouteSnapshot | undefined): RouteSnapshotRow | undefined {
  return row === undefined ? undefined : { id: row.id, routeVersion: row.route_version, distanceM: row.distance_m, durationS: row.duration_s, geometry: row.geometry };
}

export function routeSnapshotMatchesLeg(row: RouteSnapshotRow, leg: RouteLeg): boolean {
  return row.routeVersion === leg.routeVersion && row.distanceM === leg.distanceM && row.durationS === leg.seconds && row.geometry === leg.geometry;
}

@Injectable()
export class RouteSnapshotRepository {
  async create(context: TransactionContext, leg: RouteLeg): Promise<string> {
    const inserted = await context.query<{ id: string }>(
      `INSERT INTO app.route_snapshots (id, route_version, distance_m, duration_s, geometry)
       VALUES ($1::uuid, $2, $3::int, $4::int, $5)
       ON CONFLICT (content_key) DO NOTHING
       RETURNING id::text AS id`,
      [randomUUID(), leg.routeVersion, leg.distanceM, leg.seconds, leg.geometry],
    );
    if (inserted.rows[0] !== undefined) {
      return inserted.rows[0].id;
    }
    const existing = await context.query<{ id: string }>(
      `SELECT id::text AS id FROM app.route_snapshots
        WHERE route_version = $1 AND distance_m = $2::int AND duration_s = $3::int AND geometry = $4`,
      [leg.routeVersion, leg.distanceM, leg.seconds, leg.geometry],
    );
    const row = existing.rows[0];
    if (row !== undefined) {
      return row.id;
    }
    return this.create(context, leg);
  }

  async find(context: TransactionContext, id: string): Promise<RouteSnapshotRow | undefined> {
    const result = await context.query<RawRouteSnapshot>(
      `SELECT id::text AS id, route_version, distance_m, duration_s, geometry FROM app.route_snapshots WHERE id = $1::uuid`,
      [id],
    );
    return toRow(result.rows[0]);
  }

  async read(context: TransactionContext, id: string): Promise<RouteSnapshotRow | undefined> {
    const result = await context.query<RawRouteSnapshot>(
      `SELECT id::text AS id, route_version, distance_m, duration_s, geometry FROM app.route_snapshots WHERE id = $1::uuid`,
      [id],
    );
    return toRow(result.rows[0]);
  }

  async purgeUnreferenced(context: TransactionContext, olderThan: string): Promise<number> {
    const result = await context.query<{ n: number }>('SELECT app.purge_unreferenced_route_snapshots($1::interval)::int AS n', [olderThan]);
    return result.rows[0]?.n ?? 0;
  }
}
