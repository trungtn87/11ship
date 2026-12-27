import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceConfig, EinvoiceEnvironment } from './einvoice-config';

export const CLAIM_LEASE_SECONDS = 300;

export type EinvoiceOpenState = 'PENDING' | 'SENDING' | 'SUBMITTED';
export type EinvoiceJobState = EinvoiceOpenState | 'ISSUED' | 'FAILED' | 'MANUAL';

export interface EinvoiceJob {
  readonly environment: EinvoiceEnvironment;
  readonly topupId: string;
  readonly providerAccountId: string;
  readonly amountVnd: number;
  readonly buyerName: string;
  readonly buyerPhone: string;
  readonly paidAtMs: number;
  readonly sentAtMs: number | null;
  readonly state: EinvoiceOpenState;
  readonly attempts: number;
  readonly trackingCode: string | null;
}

export interface NewEinvoiceJob {
  readonly topupId: string;
  readonly sourceKind: 'SHIPPER_TOPUP' | 'SHOP_TOPUP';
  readonly amountVnd: number;
  readonly buyerName: string;
  readonly buyerPhone: string;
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
  buyer_name: string;
  buyer_phone: string;
  paid_at: Date;
  sent_at: Date | null;
  state: EinvoiceOpenState;
  attempts: number;
  tracking_code: string | null;
}

const INSERT_SQL = `
  INSERT INTO app.einvoice_jobs (environment, provider_account_id, source_kind, topup_id, amount_vnd, buyer_name, buyer_phone, paid_at)
  SELECT $1, $2, n.* FROM unnest($3::varchar[], $4::uuid[], $5::bigint[], $6::varchar[], $7::varchar[], $8::timestamptz[]) n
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
  RETURNING environment, topup_id, provider_account_id, amount_vnd, buyer_name, buyer_phone, paid_at, sent_at, state, attempts, tracking_code`;

const MARK_SENDING_SQL = `
  UPDATE app.einvoice_jobs
     SET state = 'SENDING', sent_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2 AND attempts = $3 AND state = 'PENDING' AND next_attempt_at > clock_timestamp()`;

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
      jobs.map((job) => job.buyerName),
      jobs.map((job) => job.buyerPhone),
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
          buyerName: row.buyer_name,
          buyerPhone: row.buyer_phone,
          paidAtMs: row.paid_at.getTime(),
          sentAtMs: row.sent_at === null ? null : row.sent_at.getTime(),
          state: row.state,
          attempts: row.attempts,
          trackingCode: row.tracking_code,
        };
  }

  async markSending(context: TransactionContext, job: EinvoiceJob): Promise<boolean> {
    return (await context.query(MARK_SENDING_SQL, [job.environment, job.topupId, job.attempts])).rowCount === 1;
  }

  async finish(context: TransactionContext, job: EinvoiceJob, update: EinvoiceJobUpdate): Promise<void> {
    await context.query(FINISH_SQL, [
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
  }
}
