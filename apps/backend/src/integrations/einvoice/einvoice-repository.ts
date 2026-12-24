import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export type EinvoiceJobState = 'PENDING' | 'SUBMITTED' | 'ISSUED' | 'FAILED' | 'MANUAL';

export interface EinvoiceJob {
  readonly topupId: string;
  readonly amountVnd: number;
  readonly buyerName: string;
  readonly buyerPhone: string;
  readonly paidAtMs: number;
  readonly state: 'PENDING' | 'SUBMITTED';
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
  readonly invoiceNumber?: string | null;
  readonly pdfUrl?: string | null;
  readonly error?: string;
}

interface DueRow {
  topup_id: string;
  amount_vnd: string;
  buyer_name: string;
  buyer_phone: string;
  paid_at_ms: string;
  state: 'PENDING' | 'SUBMITTED';
  attempts: number;
  tracking_code: string | null;
}

const INSERT_SQL = `
  INSERT INTO app.einvoice_jobs (topup_id, source_kind, amount_vnd, buyer_name, buyer_phone, paid_at)
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (topup_id) DO NOTHING`;

const DUE_SQL = `
  SELECT topup_id, amount_vnd, buyer_name, buyer_phone, (extract(epoch FROM paid_at) * 1000)::bigint AS paid_at_ms, state, attempts, tracking_code
    FROM app.einvoice_jobs
   WHERE state IN ('PENDING', 'SUBMITTED') AND next_attempt_at <= now()
   ORDER BY next_attempt_at
   LIMIT $1`;

const UPDATE_SQL = `
  UPDATE app.einvoice_jobs
     SET state = $3, attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => $4), tracking_code = COALESCE($5, tracking_code),
         invoice_number = $6, pdf_url = $7, last_error = $8, updated_at = now()
   WHERE topup_id = $1 AND state = $2`;

@Injectable()
export class EinvoiceRepository {
  async insert(context: TransactionContext, job: NewEinvoiceJob): Promise<void> {
    await context.query(INSERT_SQL, [job.topupId, job.sourceKind, job.amountVnd, job.buyerName, job.buyerPhone, job.paidAtIso]);
  }

  async due(context: TransactionContext, limit: number): Promise<EinvoiceJob[]> {
    const result = await context.query<DueRow>(DUE_SQL, [limit]);
    return result.rows.map((row) => ({
      topupId: row.topup_id,
      amountVnd: Number(row.amount_vnd),
      buyerName: row.buyer_name,
      buyerPhone: row.buyer_phone,
      paidAtMs: Number(row.paid_at_ms),
      state: row.state,
      attempts: row.attempts,
      trackingCode: row.tracking_code,
    }));
  }

  async update(context: TransactionContext, job: EinvoiceJob, update: EinvoiceJobUpdate): Promise<void> {
    await context.query(UPDATE_SQL, [job.topupId, job.state, update.state, update.delaySeconds ?? 0, update.trackingCode ?? null, update.invoiceNumber ?? null, update.pdfUrl ?? null, update.error ?? null]);
  }
}
