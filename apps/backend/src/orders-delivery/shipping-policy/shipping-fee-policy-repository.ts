import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { toSafeInteger } from '../driver/driver-db';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeePolicy } from './shipping-fee-policy';

export interface LegacyTail {
  readonly baseFeeVnd: number;
  readonly stepM: number;
  readonly stepFeeVnd: number;
}

export interface PolicyVersion {
  readonly versionId: string;
  readonly versionNo: number;
  readonly schemaVersion: 1 | 2;
  readonly policy: FeePolicy;
  readonly legacyTail: LegacyTail | null;
  readonly note: string | null;
  readonly appliedBy: string;
  readonly appliedAtMs: number;
}

export interface PolicyDraft {
  readonly version: number;
  readonly policy: FeePolicy | null;
  readonly updatedBy: string | null;
  readonly updatedAtMs: number;
}

interface RawTier {
  from_m: number;
  to_m: number;
  fee_vnd: number;
}

interface RawVersion {
  version_id: string;
  version_no: string;
  schema_version: number;
  tiers: RawTier[];
  tail_base_fee_vnd: string | null;
  tail_step_m: string | null;
  tail_step_fee_vnd: string | null;
  note: string | null;
  applied_by: string;
  applied_ms: string;
}

interface RawDraft {
  version: string;
  schema_version: number;
  tiers: RawTier[] | null;
  tail_base_fee_vnd: string | null;
  tail_step_m: string | null;
  tail_step_fee_vnd: string | null;
  updated_by: string | null;
  updated_ms: string;
}

const VERSION_COLUMNS = `version_id::text AS version_id, version_no::text AS version_no, schema_version, tiers, tail_base_fee_vnd::text AS tail_base_fee_vnd,
  tail_step_m::text AS tail_step_m, tail_step_fee_vnd::text AS tail_step_fee_vnd, note, applied_by::text AS applied_by,
  (extract(epoch FROM applied_at) * 1000)::bigint::text AS applied_ms`;

const toTiers = (tiers: readonly RawTier[]): FeePolicy['tiers'] => tiers.map((t) => ({ fromM: toSafeInteger(t.from_m), toM: toSafeInteger(t.to_m), feeVnd: toSafeInteger(t.fee_vnd) }));
const tiersJson = (policy: FeePolicy): string => JSON.stringify(policy.tiers.map((t) => ({ from_m: t.fromM, to_m: t.toM, fee_vnd: t.feeVnd })));

function toVersion(row: RawVersion): PolicyVersion {
  const legacy = row.schema_version === 1 && row.tail_base_fee_vnd !== null && row.tail_step_m !== null && row.tail_step_fee_vnd !== null;
  return {
    versionId: row.version_id,
    versionNo: toSafeInteger(row.version_no),
    schemaVersion: row.schema_version === 2 ? 2 : 1,
    policy: { tiers: toTiers(row.tiers) },
    legacyTail: legacy ? { baseFeeVnd: toSafeInteger(row.tail_base_fee_vnd), stepM: toSafeInteger(row.tail_step_m), stepFeeVnd: toSafeInteger(row.tail_step_fee_vnd) } : null,
    note: row.note,
    appliedBy: row.applied_by,
    appliedAtMs: toSafeInteger(row.applied_ms),
  };
}

function toDraft(row: RawDraft): PolicyDraft {
  const policy: FeePolicy | null = row.schema_version === 2 && row.tiers !== null ? { tiers: toTiers(row.tiers) } : null;
  return { version: toSafeInteger(row.version), policy, updatedBy: row.updated_by, updatedAtMs: toSafeInteger(row.updated_ms) };
}

const DRAFT_COLUMNS = `version::text AS version, schema_version, tiers, tail_base_fee_vnd::text AS tail_base_fee_vnd, tail_step_m::text AS tail_step_m,
  tail_step_fee_vnd::text AS tail_step_fee_vnd, updated_by::text AS updated_by, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms`;

@Injectable()
export class ShippingFeePolicyRepository {
  async active(context: TransactionContext): Promise<PolicyVersion | undefined> {
    const result = await context.query<RawVersion>(`SELECT ${VERSION_COLUMNS} FROM app.shipping_fee_policy_versions ORDER BY version_no DESC LIMIT 1`);
    return result.rows[0] === undefined ? undefined : toVersion(result.rows[0]);
  }

  async history(context: TransactionContext, limit: number): Promise<PolicyVersion[]> {
    const result = await context.query<RawVersion>(`SELECT ${VERSION_COLUMNS} FROM app.shipping_fee_policy_versions ORDER BY version_no DESC LIMIT $1::int`, [limit]);
    return result.rows.map(toVersion);
  }

  async readDraft(context: TransactionContext): Promise<PolicyDraft> {
    const result = await context.query<RawDraft>(`SELECT ${DRAFT_COLUMNS} FROM app.shipping_fee_policy_drafts`);
    return toDraft(requireRow(result.rows[0]));
  }

  async lockDraft(context: TransactionContext): Promise<PolicyDraft> {
    const result = await context.query<RawDraft>(`SELECT ${DRAFT_COLUMNS} FROM app.shipping_fee_policy_drafts FOR UPDATE`);
    return toDraft(requireRow(result.rows[0]));
  }

  async writeDraft(context: TransactionContext, policy: FeePolicy | null, actorUserId: string): Promise<void> {
    await context.query(
      `UPDATE app.shipping_fee_policy_drafts
          SET version = version + 1, schema_version = 2, tiers = $1::jsonb, tail_base_fee_vnd = NULL, tail_step_m = NULL, tail_step_fee_vnd = NULL,
              updated_by = $2::uuid, updated_at = date_trunc('milliseconds', clock_timestamp())`,
      [policy === null ? null : tiersJson(policy), actorUserId],
    );
  }

  async insertVersion(context: TransactionContext, input: { versionId: string; policy: FeePolicy; note: string | null; actorUserId: string; requestId: string | undefined }): Promise<PolicyVersion> {
    const result = await context.query<RawVersion>(
      `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, note, applied_by, applied_at, request_id)
       VALUES ($1::uuid, (SELECT COALESCE(MAX(version_no), 0) + 1 FROM app.shipping_fee_policy_versions), 2, $2::jsonb, $3, $4::uuid,
               date_trunc('milliseconds', clock_timestamp()), $5::uuid)
       RETURNING ${VERSION_COLUMNS}`,
      [input.versionId, tiersJson(input.policy), input.note, input.actorUserId, input.requestId ?? null],
    );
    return toVersion(requireRow(result.rows[0]));
  }
}

function requireRow<T>(row: T | undefined): T {
  if (row === undefined) {
    throw new TechnicalError('internal', 'Shipping fee policy tables are not in the expected state');
  }
  return row;
}

@Injectable()
export class ShippingFeePolicyReader {
  constructor(private readonly policies: ShippingFeePolicyRepository) {}

  async active(context: TransactionContext): Promise<{ versionNo: number; policy: FeePolicy } | null> {
    const version = await this.policies.active(context);
    return version === undefined || version.schemaVersion !== 2 ? null : { versionNo: version.versionNo, policy: version.policy };
  }
}
