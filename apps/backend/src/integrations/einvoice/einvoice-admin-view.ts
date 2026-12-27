import { InvoiceBuyer } from '../../finance/invoice-buyer/invoice-buyer';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { EinvoiceAdminRow } from './einvoice-admin-reader';

const iso = (ms: number): string => new Date(ms).toISOString();

export function maskNationalId(value: string): string {
  return `${'*'.repeat(Math.max(value.length - 3, 0))}${value.slice(-3)}`;
}

export function maskEmail(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const at = value.lastIndexOf('@');
  return at < 1 ? '***' : `${[...value][0] ?? ''}***${value.slice(at)}`;
}

export function buyerDetail(buyer: InvoiceBuyer | undefined): JsonObject | null {
  if (buyer === undefined) {
    return null;
  }
  const common = { name: buyer.name, address: buyer.address, email_masked: maskEmail(buyer.email) };
  return buyer.type === 'personal' ? { type: 'personal', ...common, national_id_masked: maskNationalId(buyer.nationalId) } : { type: 'company', ...common, tax_code: buyer.taxCode };
}

export function einvoiceRowView(row: EinvoiceAdminRow): JsonObject {
  return {
    topup_id: row.topupId,
    kind: row.sourceKind === 'SHIPPER_TOPUP' ? 'shipper' : 'shop',
    owner_name: row.ownerName,
    amount_vnd: row.amountVnd,
    paid_at: iso(row.paidAtMs),
    state: row.state,
    invoice_number: row.invoiceNumber,
    pdf_url: row.pdfUrl,
    error_code: row.errorCode,
    buyer_type: row.buyer === undefined ? 'consumer' : row.buyer.type,
  };
}

export function einvoiceDetailView(row: EinvoiceAdminRow): JsonObject {
  return {
    ...einvoiceRowView(row),
    attempts: row.attempts,
    sent_at: row.sentAtMs === null ? null : iso(row.sentAtMs),
    updated_at: iso(row.updatedAtMs),
    tracking_code: row.trackingCode,
    invoice_series: row.invoiceSeries,
    invoice_date: row.invoiceDate,
    manual_note: row.manualNote,
    buyer: buyerDetail(row.buyer),
  };
}
