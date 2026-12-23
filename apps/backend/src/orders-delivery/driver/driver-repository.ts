import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CLOCK_CTE, toSafeInteger } from './driver-db';
import { DriverReviewState, DriverStatus, DriverType } from './driver-types';

export interface DriverRow {
  readonly driverId: string;
  readonly userId: string;
  readonly fullName: string;
  readonly plateNumber: string | null;
  readonly driverType: DriverType;
  readonly status: DriverStatus;
  readonly acceptingDeliveries: boolean;
  readonly version: number;
  readonly shipperCode: string;
  readonly reviewState: DriverReviewState;
  readonly initialFundingRequired?: boolean;
  readonly submittedAtMs: number | null;
  readonly reviewedAtMs: number | null;
  readonly reviewedBy: string | null;
  readonly rejectionReason: string | null;
  readonly suspensionReason: string | null;
  readonly suspendedAtMs: number | null;
  readonly statusBeforeClosing: 'ACTIVE' | 'SUSPENDED' | null;
  readonly closureRequestedAtMs: number | null;
  readonly closureNote: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface NewDriverFields {
  readonly driverId: string;
  readonly userId: string;
  readonly fullName: string;
  readonly plateNumber: string | null;
}

export interface RawDriver {
  driver_id: string;
  user_id: string;
  full_name: string;
  plate_number: string | null;
  driver_type: DriverType;
  status: DriverStatus;
  accepting_deliveries: boolean;
  version: string;
  shipper_code: string;
  review_state: DriverReviewState;
  initial_funding_required: boolean;
  submitted_ms: string | null;
  reviewed_ms: string | null;
  reviewed_by: string | null;
  rejection_reason: string | null;
  suspension_reason: string | null;
  suspended_ms: string | null;
  status_before_closing: 'ACTIVE' | 'SUSPENDED' | null;
  closure_requested_ms: string | null;
  closure_note: string | null;
  created_ms: string;
  updated_ms: string;
}

const ms = (column: string): string => `(extract(epoch FROM ${column}) * 1000)::bigint::text`;

export const DRIVER_COLUMNS = `d.driver_id, d.user_id, d.full_name, d.plate_number, d.driver_type, d.status, d.accepting_deliveries, d.version,
  d.shipper_code, d.review_state, d.initial_funding_required, ${ms('d.submitted_at')} AS submitted_ms, ${ms('d.reviewed_at')} AS reviewed_ms, d.reviewed_by::text AS reviewed_by,
  d.rejection_reason, d.suspension_reason, ${ms('d.suspended_at')} AS suspended_ms, d.status_before_closing,
  ${ms('d.closure_requested_at')} AS closure_requested_ms, d.closure_note, ${ms('d.created_at')} AS created_ms, ${ms('d.updated_at')} AS updated_ms`;

const optionalMs = (raw: string | null): number | null => (raw === null ? null : toSafeInteger(raw));

export function toDriver(row: RawDriver): DriverRow {
  return {
    driverId: row.driver_id,
    userId: row.user_id,
    fullName: row.full_name,
    plateNumber: row.plate_number,
    driverType: row.driver_type,
    status: row.status,
    acceptingDeliveries: row.accepting_deliveries,
    version: toSafeInteger(row.version),
    shipperCode: row.shipper_code,
    reviewState: row.review_state,
    initialFundingRequired: row.initial_funding_required,
    submittedAtMs: optionalMs(row.submitted_ms),
    reviewedAtMs: optionalMs(row.reviewed_ms),
    reviewedBy: row.reviewed_by,
    rejectionReason: row.rejection_reason,
    suspensionReason: row.suspension_reason,
    suspendedAtMs: optionalMs(row.suspended_ms),
    statusBeforeClosing: row.status_before_closing,
    closureRequestedAtMs: optionalMs(row.closure_requested_ms),
    closureNote: row.closure_note,
    createdAtMs: toSafeInteger(row.created_ms),
    updatedAtMs: toSafeInteger(row.updated_ms),
  };
}

export const NOW = Symbol('now');
type PatchValue = string | boolean | null | typeof NOW;

export interface DriverPatch {
  readonly fullName?: string;
  readonly plateNumber?: string | null;
  readonly driverType?: DriverType;
  readonly status?: DriverStatus;
  readonly reviewState?: DriverReviewState;
  readonly acceptingDeliveries?: boolean;
  readonly submittedAt?: typeof NOW | null;
  readonly reviewedAt?: typeof NOW | null;
  readonly reviewedBy?: string | null;
  readonly rejectionReason?: string | null;
  readonly suspensionReason?: string | null;
  readonly suspendedAt?: typeof NOW | null;
  readonly statusBeforeClosing?: 'ACTIVE' | 'SUSPENDED' | null;
  readonly closureRequestedAt?: typeof NOW | null;
  readonly closureNote?: string | null;
}

const PATCH_COLUMNS: Readonly<Record<keyof DriverPatch, { column: string; cast?: string }>> = {
  fullName: { column: 'full_name' },
  plateNumber: { column: 'plate_number' },
  driverType: { column: 'driver_type' },
  status: { column: 'status' },
  reviewState: { column: 'review_state' },
  acceptingDeliveries: { column: 'accepting_deliveries' },
  submittedAt: { column: 'submitted_at' },
  reviewedAt: { column: 'reviewed_at' },
  reviewedBy: { column: 'reviewed_by', cast: '::uuid' },
  rejectionReason: { column: 'rejection_reason' },
  suspensionReason: { column: 'suspension_reason' },
  suspendedAt: { column: 'suspended_at' },
  statusBeforeClosing: { column: 'status_before_closing' },
  closureRequestedAt: { column: 'closure_requested_at' },
  closureNote: { column: 'closure_note' },
};

@Injectable()
export class DriverRepository {
  async codesForUsers(context:TransactionContext,ids:readonly string[]):Promise<ReadonlyMap<string,string>> {
    const rows=(await context.query<{user_id:string;shipper_code:string}>('SELECT user_id,shipper_code FROM app.drivers WHERE user_id=ANY($1::uuid[])',[ids])).rows;
    return new Map(rows.map(r=>[r.user_id,r.shipper_code]));
  }

  async dashboardCounts(context:TransactionContext):Promise<{total:number;acceptingIds:string[]}> {
    const r=(await context.query<{total:string;accepting_ids:string[]|null}>("SELECT count(*)::text AS total,array_agg(driver_id) FILTER(WHERE status='ACTIVE' AND accepting_deliveries) AS accepting_ids FROM app.drivers")).rows[0]!;
    const total=toSafeInteger(r.total);
    return {total,acceptingIds:r.accepting_ids??[]};
  }

  async lockByUserId(context: TransactionContext, userId: string): Promise<DriverRow | undefined> {
    const result = await context.query<RawDriver>(
      `SELECT ${DRIVER_COLUMNS}
         FROM app.drivers d
        WHERE d.user_id = $1::uuid
          FOR UPDATE`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }

  async findByUserId(context: TransactionContext, userId: string): Promise<DriverRow | undefined> {
    const result = await context.query<RawDriver>(
      `SELECT ${DRIVER_COLUMNS}
         FROM app.drivers d
        WHERE d.user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }

  async insertPending(context: TransactionContext, driver: NewDriverFields): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.drivers (
         driver_id, user_id, full_name, plate_number, driver_type, status, accepting_deliveries, version,
         created_at, updated_at
       )
       SELECT $1::uuid, $2::uuid, $3, $4, 'EXTERNAL', 'ACTIVE', false, 1, clock.t, clock.t
         FROM (${CLOCK_CTE}) AS clock
       ON CONFLICT (user_id) DO NOTHING`,
      [driver.driverId, driver.userId, driver.fullName, driver.plateNumber],
    );
    return result.rowCount === 1;
  }

  async listAcceptingAmong(context: TransactionContext, driverIds: readonly string[]): Promise<{ driverId: string; userId: string }[]> {
    if (driverIds.length === 0) {
      return [];
    }
    const result = await context.query<{ driver_id: string; user_id: string }>(
      `SELECT driver_id, user_id FROM app.drivers WHERE driver_id = ANY($1::uuid[]) AND status = 'ACTIVE' AND accepting_deliveries`,
      [driverIds],
    );
    return result.rows.map((r) => ({ driverId: r.driver_id, userId: r.user_id }));
  }

  async listAcceptingIds(context: TransactionContext, limit: number): Promise<string[]> {
    const result = await context.query<{ driver_id: string }>(
      `SELECT driver_id::text AS driver_id FROM app.drivers WHERE status = 'ACTIVE' AND accepting_deliveries ORDER BY driver_id LIMIT $1`,
      [limit + 1],
    );
    return result.rows.map((row) => row.driver_id);
  }

  async identitiesOf(context: TransactionContext, driverIds: readonly string[]): Promise<Map<string, { shipperCode: string; fullName: string }>> {
    const result = await context.query<{ driver_id: string; shipper_code: string; full_name: string }>(
      `SELECT driver_id::text AS driver_id, shipper_code, full_name FROM app.drivers WHERE driver_id = ANY($1::uuid[])`,
      [driverIds],
    );
    return new Map(result.rows.map((row) => [row.driver_id, { shipperCode: row.shipper_code, fullName: row.full_name }]));
  }

  async findById(context: TransactionContext, driverId: string): Promise<DriverRow | undefined> {
    const result = await context.query<RawDriver>(`SELECT ${DRIVER_COLUMNS} FROM app.drivers d WHERE d.driver_id = $1::uuid`, [driverId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }

  async shareById(context: TransactionContext, driverId: string): Promise<void> {
    await context.query('SELECT 1 FROM app.drivers WHERE driver_id = $1::uuid FOR KEY SHARE', [driverId]);
  }

  async tryLockById(context: TransactionContext, driverId: string): Promise<DriverRow | undefined> {
    const result = await context.query<RawDriver>(
      `SELECT ${DRIVER_COLUMNS} FROM app.drivers d WHERE d.driver_id = $1::uuid FOR UPDATE SKIP LOCKED`,
      [driverId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }

  async lockById(context: TransactionContext, driverId: string): Promise<DriverRow | undefined> {
    const result = await context.query<RawDriver>(
      `SELECT ${DRIVER_COLUMNS}
         FROM app.drivers d
        WHERE d.driver_id = $1::uuid
          FOR UPDATE`,
      [driverId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }

  async update(context: TransactionContext, driverId: string, expectedVersion: number, patch: DriverPatch): Promise<DriverRow | undefined> {
    const params: unknown[] = [driverId, expectedVersion];
    const sets: string[] = [];
    for (const key of Object.keys(patch) as (keyof DriverPatch)[]) {
      const spec = PATCH_COLUMNS[key];
      const value = patch[key] as PatchValue | undefined;
      if (spec === undefined || value === undefined) {
        continue;
      }
      if (value === NOW) {
        sets.push(`${spec.column} = clock.t`);
      } else {
        params.push(value);
        sets.push(`${spec.column} = $${params.length}${spec.cast ?? ''}`);
      }
    }
    sets.push('version = d.version + 1', 'updated_at = clock.t');
    const result = await context.query<RawDriver>(
      `UPDATE app.drivers AS d
          SET ${sets.join(', ')}
         FROM (${CLOCK_CTE}) AS clock
        WHERE d.driver_id = $1::uuid AND d.version = $2::bigint
    RETURNING ${DRIVER_COLUMNS}`,
      params,
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDriver(row);
  }
}
