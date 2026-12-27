import { Injectable } from '@nestjs/common';
import { InvoiceBuyer } from '../../finance/invoice-buyer/invoice-buyer';
import { TopupInvoiceBuyers } from '../../finance/invoice-buyer/topup-invoice-buyers';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { DriverNameReader } from '../../orders-delivery/driver/driver-name-reader';
import { ShopNameReader } from '../../merchants/shop/shop-name-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceEnvironment } from './einvoice-config';
import { EinvoiceJobState, NewEinvoiceJob } from './einvoice-repository';

export type EinvoiceSourceKind = NewEinvoiceJob['sourceKind'];

export interface EinvoiceAdminFilter {
  readonly states: readonly EinvoiceJobState[] | undefined;
  readonly attention?: boolean;
  readonly sourceKind: EinvoiceSourceKind | undefined;
  readonly fromMs: number | undefined;
  readonly toMs: number | undefined;
  readonly topupId: string | undefined;
  readonly invoiceNumber: string | undefined;
  readonly after: { readonly createdAtMs: number; readonly requestId: string } | undefined;
  readonly limit: number;
}

export interface EinvoiceAdminRow {
  readonly topupId: string;
  readonly sourceKind: EinvoiceSourceKind;
  readonly ownerName: string | null;
  readonly amountVnd: number;
  readonly paidAtMs: number;
  readonly state: EinvoiceJobState;
  readonly invoiceNumber: string | null;
  readonly pdfUrl: string | null;
  readonly errorCode: string | null;
  readonly attempts: number;
  readonly sentAtMs: number | null;
  readonly updatedAtMs: number;
  readonly trackingCode: string | null;
  readonly invoiceSeries: string | null;
  readonly invoiceDate: string | null;
  readonly manualNote: string | null;
  readonly buyer: InvoiceBuyer | undefined;
}

interface Row {
  topup_id: string;
  source_kind: EinvoiceSourceKind;
  amount_vnd: string;
  paid_at: Date;
  state: EinvoiceJobState;
  invoice_number: string | null;
  pdf_url: string | null;
  last_error: string | null;
  attempts: number;
  sent_at: Date | null;
  updated_at: Date;
  tracking_code: string | null;
  invoice_series: string | null;
  invoice_date: string | null;
  manual_note: string | null;
}

const COLUMNS = "topup_id, source_kind, amount_vnd, paid_at, state, invoice_number, pdf_url, last_error, attempts, sent_at, updated_at, tracking_code, invoice_series, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date, manual_note";

const STALE_PENDING = "(state = 'PENDING' AND paid_at < date_trunc('day', clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
const NEEDS_HAND = `(state IN ('FAILED', 'MANUAL') OR ${STALE_PENDING})`;

const LIST_SQL = `
  SELECT ${COLUMNS} FROM app.einvoice_jobs
   WHERE environment = $1
     AND ($2::text[] IS NULL OR state = ANY($2))
     AND ($11::boolean IS NOT TRUE OR ${NEEDS_HAND})
     AND ($3::text IS NULL OR source_kind = $3)
     AND ($4::timestamptz IS NULL OR paid_at >= $4)
     AND ($5::timestamptz IS NULL OR paid_at < $5)
     AND ($6::uuid IS NULL OR topup_id = $6)
     AND ($7::text IS NULL OR invoice_number = $7)
     AND ($8::timestamptz IS NULL OR (paid_at, topup_id) < ($8, $9::uuid))
   ORDER BY paid_at DESC, topup_id DESC
   LIMIT $10`;

const ONE_SQL = `SELECT ${COLUMNS} FROM app.einvoice_jobs WHERE environment = $1 AND topup_id = $2::uuid`;
const ATTENTION_SQL = `SELECT count(*)::int AS total FROM app.einvoice_jobs WHERE environment = $1 AND ${NEEDS_HAND}`;

@Injectable()
export class EinvoiceAdminReader {
  constructor(
    private readonly buyers: TopupInvoiceBuyers,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
    private readonly driverNames: DriverNameReader,
    private readonly shopNames: ShopNameReader,
  ) {}

  async list(context: TransactionContext, environment: EinvoiceEnvironment, filter: EinvoiceAdminFilter): Promise<EinvoiceAdminRow[]> {
    const after = filter.after;
    const result = await context.query<Row>(LIST_SQL, [
      environment,
      filter.states === undefined ? null : [...filter.states],
      filter.sourceKind ?? null,
      filter.fromMs === undefined ? null : new Date(filter.fromMs).toISOString(),
      filter.toMs === undefined ? null : new Date(filter.toMs).toISOString(),
      filter.topupId ?? null,
      filter.invoiceNumber ?? null,
      after === undefined ? null : new Date(after.createdAtMs).toISOString(),
      after?.requestId ?? null,
      filter.limit,
      filter.attention === true,
    ]);
    return this.#enrich(context, result.rows);
  }

  async find(context: TransactionContext, environment: EinvoiceEnvironment, topupId: string): Promise<EinvoiceAdminRow | undefined> {
    return (await this.#enrich(context, (await context.query<Row>(ONE_SQL, [environment, topupId])).rows))[0];
  }

  async attentionCount(context: TransactionContext, environment: EinvoiceEnvironment): Promise<number> {
    return (await context.query<{ total: number }>(ATTENTION_SQL, [environment])).rows[0]?.total ?? 0;
  }

  async #enrich(context: TransactionContext, rows: readonly Row[]): Promise<EinvoiceAdminRow[]> {
    const owners = new Map<string, string>();
    const buyers = new Map<string, InvoiceBuyer>();
    for (const [kind, reader, owner, names] of [['SHIPPER_TOPUP', this.shipperTopups, 'DRIVER', this.driverNames], ['SHOP_TOPUP', this.shopTopups, 'SHOP', this.shopNames]] as const) {
      const ids = rows.filter((row) => row.source_kind === kind).map((row) => row.topup_id);
      if (ids.length === 0) {
        continue;
      }
      const found = await reader.factsOf(context, ids);
      const requestIds = found.flatMap((fact) => (fact.requestId === null ? [] : [fact.requestId]));
      const byRequest = requestIds.length === 0 ? new Map<string, InvoiceBuyer>() : await this.buyers.forRequests(context, owner, requestIds);
      const nameOf = await names.namesOf(context, [...new Set(found.map((fact) => fact.ownerId))]);
      for (const fact of found) {
        owners.set(fact.topupId, nameOf.get(fact.ownerId) ?? '');
        const buyer = fact.requestId === null ? undefined : byRequest.get(fact.requestId);
        if (buyer !== undefined) {
          buyers.set(fact.topupId, buyer);
        }
      }
    }
    return rows.map((row) => ({
      topupId: row.topup_id,
      sourceKind: row.source_kind,
      ownerName: owners.get(row.topup_id) ?? null,
      amountVnd: Number(row.amount_vnd),
      paidAtMs: row.paid_at.getTime(),
      state: row.state,
      invoiceNumber: row.invoice_number,
      pdfUrl: row.pdf_url,
      errorCode: row.last_error,
      attempts: row.attempts,
      sentAtMs: row.sent_at === null ? null : row.sent_at.getTime(),
      updatedAtMs: row.updated_at.getTime(),
      trackingCode: row.tracking_code,
      invoiceSeries: row.invoice_series,
      invoiceDate: row.invoice_date,
      manualNote: row.manual_note,
      buyer: buyers.get(row.topup_id),
    }));
  }
}
