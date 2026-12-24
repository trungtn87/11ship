import { EinvoiceConfig } from './einvoice-config';

export const EINVOICE_ITEM_NAME = 'Phí dịch vụ nền tảng 11Ship';
const VIETNAM_OFFSET_MS = 7 * 60 * 60_000;

export interface EinvoiceSale {
  readonly topupId: string;
  readonly amountVnd: number;
  readonly buyerName: string;
  readonly buyerPhone: string;
  readonly paidAtMs: number;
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

export function buildInvoiceRequest(config: EinvoiceConfig, sale: EinvoiceSale): Record<string, unknown> {
  const line = { line_number: 1, line_type: 1, item_name: EINVOICE_ITEM_NAME, quantity: 1 };
  const { beforeTaxVnd, taxVnd } = splitTax(sale.amountVnd, config.taxRate);
  const item =
    config.templateCode === '2'
      ? { ...line, unit_price: sale.amountVnd }
      : { ...line, unit_price: beforeTaxVnd, tax_rate: config.taxRate, tax_amount: taxVnd };
  return {
    template_code: config.templateCode,
    invoice_series: config.series,
    issued_date: vietnamDateTime(sale.paidAtMs),
    currency: 'VND',
    provider_account_id: config.providerAccountId,
    reference_code: einvoiceReference(sale.topupId),
    payment_method: 'CK',
    is_draft: false,
    buyer: { type: 'personal', name: sale.buyerName, phone: sale.buyerPhone },
    items: [item],
    total_amount: sale.amountVnd,
  };
}
