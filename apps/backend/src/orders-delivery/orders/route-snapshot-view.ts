import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { RouteSnapshotRepository, RouteSnapshotRow } from './route-snapshot-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface RouteFields {
  readonly route: JsonObject | null;
  readonly legacy_reference_only: boolean;
}

export function routeView(row: RouteSnapshotRow | undefined, withGeometry: boolean): JsonObject | null {
  if (row === undefined) {
    return null;
  }
  return {
    status: 'ROUTE',
    distance_m: row.distanceM,
    duration_s: row.durationS,
    route_version: row.routeVersion,
    ...(withGeometry ? { geometry: row.geometry } : {}),
  };
}

export async function routeFieldsOf(snapshots: RouteSnapshotRepository, context: TransactionContext, snapshotId: string | null, withGeometry: boolean, customerCreated: boolean): Promise<RouteFields> {
  if (!customerCreated) {
    return { route: null, legacy_reference_only: false };
  }
  if (snapshotId === null) {
    return { route: null, legacy_reference_only: true };
  }
  const row = await snapshots.read(context, snapshotId);
  return { route: routeView(row, withGeometry), legacy_reference_only: false };
}
