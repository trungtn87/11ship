import { InvoiceBuyer, invoiceBuyerView } from '../../finance/invoice-buyer/invoice-buyer';
import { EinvoiceConfig } from './einvoice-config';

export const EINVOICE_ITEM_NAME = 'Phí dịch vụ nền tảng 11Ship';
export const EINVOICE_ITEM_CODE = 'PDV11SHIP';
export const EINVOICE_ITEM_UNIT = 'Lần';
export const EINVOICE_BUYER_NAME = 'Bán cho người tiêu dùng';
const VIETNAM_OFFSET_MS = 7 * 60 * 60_000;

export interface EinvoiceSale {
  readonly topupId: string;
  readonly amountVnd: number;
  readonly paidAtMs: number;
  readonly buyer?: InvoiceBuyer;
}

export function vietnamDateTime(ms: number): string {
  return new Date(ms + VIETNAM_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

export function einvoiceReference(topupId: string): string {
  return topupId;
}

export function splitTax(totalVnd: number, taxRate: number): { readonly beforeTaxVnd: number; readonly taxVnd: number } {
  if (taxRate <= 0) {
    return { beforeTaxVnd: totalVnd, taxVnd: 0 };
  }
  const divisor = BigInt(100 + taxRate);
  const beforeTaxVnd = Number((BigInt(totalVnd) * 200n + divisor) / (divisor * 2n));
  return { beforeTaxVnd, taxVnd: totalVnd - beforeTaxVnd };
}

export function buyerOf(buyer: InvoiceBuyer | undefined): Record<string, string> {
  if (buyer === undefined) {
    return { type: 'personal', name: EINVOICE_BUYER_NAME };
  }
  const view = invoiceBuyerView(buyer);
  return buyer.type === 'company' ? { ...view, legal_name: buyer.name } : view;
}

export function buildInvoiceRequest(config: EinvoiceConfig, sale: EinvoiceSale, series: string): Record<string, unknown> {
  const line = { line_number: 1, line_type: 1, item_code: EINVOICE_ITEM_CODE, item_name: EINVOICE_ITEM_NAME, unit: EINVOICE_ITEM_UNIT, quantity: 1 };
  const { beforeTaxVnd, taxVnd } = splitTax(sale.amountVnd, config.taxRate);
  const item =
    config.templateCode === '2'
      ? { ...line, unit_price: sale.amountVnd }
      : { ...line, unit_price: beforeTaxVnd, tax_rate: config.taxRate, tax_amount: taxVnd };
  return {
    template_code: config.templateCode,
    invoice_series: series,
    issued_date: vietnamDateTime(sale.paidAtMs),
    currency: 'VND',
    provider_account_id: config.providerAccountId,
    reference_code: einvoiceReference(sale.topupId),
    payment_method: 'CK',
    is_draft: false,
    buyer: buyerOf(sale.buyer),
    items: [item],
    total_amount: sale.amountVnd,
  };
}
