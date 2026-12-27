import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceConfig, EinvoiceEnvironment } from './einvoice-config';

export const CLAIM_LEASE_SECONDS = 300;

export type EinvoiceOpenState = 'PENDING' | 'SENDING' | 'SUBMITTED';
export type EinvoiceJobState = EinvoiceOpenState | 'ISSUED' | 'FAILED' | 'MANUAL' | 'RECORDED';

export interface EinvoiceJob {
  readonly environment: EinvoiceEnvironment;
  readonly topupId: string;
  readonly providerAccountId: string;
  readonly amountVnd: number;
  readonly sourceKind: NewEinvoiceJob['sourceKind'];
  readonly paidAtMs: number;
  readonly sentAtMs: number | null;
  readonly state: EinvoiceOpenState;
  readonly attempts: number;
  readonly trackingCode: string | null;
  readonly asConsumer: boolean;
}

export interface NewEinvoiceJob {
  readonly topupId: string;
  readonly sourceKind: 'SHIPPER_TOPUP' | 'SHOP_TOPUP';
  readonly amountVnd: number;
  readonly paidAtIso: string;
}

export interface EinvoiceJobUpdate {
  readonly state: EinvoiceJobState;
  readonly delaySeconds?: number;
  readonly trackingCode?: string;
  readonly invoiceNumber?: string;
  readonly pdfUrl?: string | null;
  readonly error?: string;
}

interface JobRow {
  environment: EinvoiceEnvironment;
  topup_id: string;
  provider_account_id: string;
  amount_vnd: string;
  source_kind: NewEinvoiceJob['sourceKind'];
  paid_at: Date;
  sent_at: Date | null;
  state: EinvoiceOpenState;
  attempts: number;
  tracking_code: string | null;
  as_consumer: boolean;
}

const INSERT_SQL = `
  INSERT INTO app.einvoice_jobs (environment, provider_account_id, source_kind, topup_id, amount_vnd, paid_at)
  SELECT $1, $2, n.* FROM unnest($3::varchar[], $4::uuid[], $5::bigint[], $6::timestamptz[]) n
  ON CONFLICT (environment, topup_id) DO NOTHING`;

const CLAIM_SQL = `
  UPDATE app.einvoice_jobs
     SET attempts = attempts + 1, next_attempt_at = clock_timestamp() + make_interval(secs => $2), updated_at = clock_timestamp()
   WHERE (environment, topup_id) = (
     SELECT environment, topup_id
       FROM app.einvoice_jobs
      WHERE environment = $1 AND (state IN ('SENDING', 'SUBMITTED') OR ($3 AND state = 'PENDING')) AND next_attempt_at <= clock_timestamp()
      ORDER BY next_attempt_at
      LIMIT 1
        FOR UPDATE SKIP LOCKED)
  RETURNING environment, topup_id, provider_account_id, amount_vnd, source_kind, paid_at, sent_at, state, attempts, tracking_code, as_consumer`;

const MARK_SENDING_SQL = `
  UPDATE app.einvoice_jobs
     SET state = 'SENDING', sent_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2 AND attempts = $3 AND state = 'PENDING' AND next_attempt_at > clock_timestamp()`;

export const STUCK_AFTER_MINUTES = 30;

const STUCK_SQL = `
  SELECT last_error FROM app.einvoice_jobs
   WHERE environment = $1 AND state = 'PENDING' AND attempts > 0 AND last_error IS NOT NULL AND last_error <> 'SWITCH_OFF'
     AND created_at <= clock_timestamp() - make_interval(mins => $2::int)
     AND (paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;

const UNRESOLVED_SQL = `
  SELECT CASE WHEN state = 'PENDING' THEN 'ISSUE_DATE_PASSED' ELSE COALESCE(last_error, state) END AS code FROM app.einvoice_jobs
   WHERE environment = $1
     AND (state IN ('FAILED', 'MANUAL')
          OR (state = 'PENDING' AND (paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date < (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date))`;

const FINISH_SQL = `
  UPDATE app.einvoice_jobs
     SET state = $4, next_attempt_at = clock_timestamp() + make_interval(secs => $5), tracking_code = COALESCE($6, tracking_code),
         invoice_number = $7, pdf_url = $8, last_error = $9, updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2 AND attempts = $3 AND state IN ('PENDING', 'SENDING', 'SUBMITTED')`;

@Injectable()
export class EinvoiceRepository {
  async insert(context: TransactionContext, config: EinvoiceConfig, jobs: readonly NewEinvoiceJob[]): Promise<void> {
    if (jobs.length === 0) {
      return;
    }
    await context.query(INSERT_SQL, [
      config.environment,
      config.providerAccountId,
      jobs.map((job) => job.sourceKind),
      jobs.map((job) => job.topupId),
      jobs.map((job) => job.amountVnd),
      jobs.map((job) => job.paidAtIso),
    ]);
  }

  async claimNext(context: TransactionContext, environment: EinvoiceEnvironment, includePending: boolean): Promise<EinvoiceJob | null> {
    const row = (await context.query<JobRow>(CLAIM_SQL, [environment, CLAIM_LEASE_SECONDS, includePending])).rows[0];
    return row === undefined
      ? null
      : {
          environment: row.environment,
          topupId: row.topup_id,
          providerAccountId: row.provider_account_id,
          amountVnd: Number(row.amount_vnd),
          sourceKind: row.source_kind,
          paidAtMs: row.paid_at.getTime(),
          sentAtMs: row.sent_at === null ? null : row.sent_at.getTime(),
          state: row.state,
          attempts: row.attempts,
          trackingCode: row.tracking_code,
          asConsumer: row.as_consumer,
        };
  }

  async hasOpen(context: TransactionContext, environment: EinvoiceEnvironment): Promise<boolean> {
    return (await context.query("SELECT 1 FROM app.einvoice_jobs WHERE environment = $1 AND state IN ('PENDING', 'SENDING', 'SUBMITTED') LIMIT 1", [environment])).rowCount === 1;
  }

  async unresolvedReasons(context: TransactionContext, environment: EinvoiceEnvironment): Promise<string[]> {
    return (await context.query<{ code: string }>(UNRESOLVED_SQL, [environment])).rows.map((row) => row.code);
  }

  async stuckReasons(context: TransactionContext, environment: EinvoiceEnvironment): Promise<string[]> {
    const result = await context.query<{ last_error: string }>(STUCK_SQL, [environment, STUCK_AFTER_MINUTES]);
    return result.rows.map((row) => row.last_error);
  }

  async markSending(context: TransactionContext, job: EinvoiceJob): Promise<boolean> {
    return (await context.query(MARK_SENDING_SQL, [job.environment, job.topupId, job.attempts])).rowCount === 1;
  }

  async finish(context: TransactionContext, job: EinvoiceJob, update: EinvoiceJobUpdate): Promise<boolean> {
    const result = await context.query(FINISH_SQL, [
      job.environment,
      job.topupId,
      job.attempts,
      update.state,
      update.delaySeconds ?? 0,
      update.trackingCode ?? null,
      update.invoiceNumber ?? null,
      update.pdfUrl ?? null,
      update.error ?? null,
    ]);
    return result.rowCount === 1;
  }
}
