import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceEnvironment } from './einvoice-config';
import { EinvoiceJobState, EinvoiceJobUpdate, NewEinvoiceJob } from './einvoice-repository';

export interface AdminJob {
  readonly topupId: string;
  readonly sourceKind: NewEinvoiceJob['sourceKind'];
  readonly providerAccountId: string;
  readonly state: EinvoiceJobState;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly trackingCode: string | null;
  readonly amountVnd: number;
  readonly paidAtMs: number;
}

export interface RecordedInvoice {
  readonly invoiceSeries: string;
  readonly invoiceNumber: string;
  readonly invoiceDate: string;
  readonly note: string | null;
  readonly userId: string;
}

export interface NewRecordedJob extends RecordedInvoice {
  readonly topupId: string;
  readonly sourceKind: NewEinvoiceJob['sourceKind'];
  readonly amountVnd: number;
  readonly paidAtIso: string;
}

interface Row {
  topup_id: string;
  source_kind: NewEinvoiceJob['sourceKind'];
  provider_account_id: string;
  state: EinvoiceJobState;
  attempts: number;
  last_error: string | null;
  tracking_code: string | null;
  amount_vnd: string;
  paid_at: Date;
}

const COLUMNS = 'topup_id, source_kind, provider_account_id, state, attempts, last_error, tracking_code, amount_vnd, paid_at';
const ONE_SQL = `SELECT ${COLUMNS} FROM app.einvoice_jobs WHERE environment = $1 AND topup_id = $2::uuid`;

const SETTLE_SQL = `
  UPDATE app.einvoice_jobs
     SET state = $4, invoice_number = $5, pdf_url = $6, last_error = $7, updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2::uuid AND attempts = $3 AND state IN ('SENDING', 'SUBMITTED', 'FAILED', 'MANUAL')`;

const REQUEUE_SQL = `
  UPDATE app.einvoice_jobs
     SET state = 'PENDING', next_attempt_at = clock_timestamp(), as_consumer = $3, last_error = NULL, tracking_code = NULL, sent_at = NULL,
         invoice_number = NULL, pdf_url = NULL, updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2::uuid AND state IN ('FAILED', 'MANUAL')`;

const RECORD_SQL = `
  UPDATE app.einvoice_jobs
     SET state = 'RECORDED', invoice_series = $3, invoice_number = $4, invoice_date = $5::date, manual_note = $6, recorded_by = $7::uuid,
         pdf_url = NULL, last_error = NULL, updated_at = clock_timestamp()
   WHERE environment = $1 AND topup_id = $2::uuid AND state IN ('FAILED', 'MANUAL', 'PENDING')`;

const INSERT_RECORDED_SQL = `
  INSERT INTO app.einvoice_jobs (environment, topup_id, provider_account_id, source_kind, amount_vnd, paid_at, state, invoice_series, invoice_number, invoice_date, manual_note, recorded_by)
  VALUES ($1, $2::uuid, 'MANUAL', $3, $4, $5::timestamptz, 'RECORDED', $6, $7, $8::date, $9, $10::uuid)
  ON CONFLICT (environment, topup_id) DO NOTHING`;

function jobOf(row: Row): AdminJob {
  return {
    topupId: row.topup_id,
    sourceKind: row.source_kind,
    providerAccountId: row.provider_account_id,
    state: row.state,
    attempts: row.attempts,
    lastError: row.last_error,
    trackingCode: row.tracking_code,
    amountVnd: Number(row.amount_vnd),
    paidAtMs: row.paid_at.getTime(),
  };
}

@Injectable()
export class EinvoiceAdminWriter {
  async peek(context: TransactionContext, environment: EinvoiceEnvironment, topupId: string): Promise<AdminJob | undefined> {
    const row = (await context.query<Row>(ONE_SQL, [environment, topupId])).rows[0];
    return row === undefined ? undefined : jobOf(row);
  }

  async lock(context: TransactionContext, environment: EinvoiceEnvironment, topupId: string): Promise<AdminJob | undefined> {
    const row = (await context.query<Row>(`${ONE_SQL} FOR UPDATE`, [environment, topupId])).rows[0];
    return row === undefined ? undefined : jobOf(row);
  }

  async settle(
    context: TransactionContext,
    environment: EinvoiceEnvironment,
    job: AdminJob,
    update: EinvoiceJobUpdate,
  ): Promise<boolean> {
    const result = await context.query(SETTLE_SQL, [environment, job.topupId, job.attempts, update.state, update.invoiceNumber ?? null, update.pdfUrl ?? null, update.error ?? null]);
    return result.rowCount === 1;
  }

  async requeue(context: TransactionContext, environment: EinvoiceEnvironment, topupId: string, asConsumer: boolean): Promise<boolean> {
    return (await context.query(REQUEUE_SQL, [environment, topupId, asConsumer])).rowCount === 1;
  }

  async record(context: TransactionContext, environment: EinvoiceEnvironment, topupId: string, invoice: RecordedInvoice): Promise<boolean> {
    const result = await context.query(RECORD_SQL, [environment, topupId, invoice.invoiceSeries, invoice.invoiceNumber, invoice.invoiceDate, invoice.note, invoice.userId]);
    return result.rowCount === 1;
  }

  async insertRecorded(context: TransactionContext, environment: EinvoiceEnvironment, job: NewRecordedJob): Promise<boolean> {
    const result = await context.query(INSERT_RECORDED_SQL, [environment, job.topupId, job.sourceKind, job.amountVnd, job.paidAtIso, job.invoiceSeries, job.invoiceNumber, job.invoiceDate, job.note, job.userId]);
    return result.rowCount === 1;
  }
}
