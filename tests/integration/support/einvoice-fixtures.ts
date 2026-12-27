import { TopupInvoiceBuyers } from '../../../apps/backend/src/finance/invoice-buyer/topup-invoice-buyers';
import { ShopWalletInvoiceSourceReader } from '../../../apps/backend/src/finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../../apps/backend/src/finance/wallet/wallet-invoice-source-reader';
import { EinvoiceBuyerSource } from '../../../apps/backend/src/integrations/einvoice/einvoice-buyer-source';
import { AccountResult, EinvoiceClient } from '../../../apps/backend/src/integrations/einvoice/einvoice-client';
import { vietnamShortYear } from '../../../apps/backend/src/integrations/einvoice/einvoice-series';

export const ACCOUNT_WITH_SERIES: AccountResult = {
  kind: 'OK',
  account: { active: true, taxApprovedDate: '2026-04-20', templates: [{ templateCode: '1', invoiceSeries: `C${vietnamShortYear(Date.now())}TSE` }] },
};

export const accountParts: Pick<EinvoiceClient, 'account' | 'usage'> = {
  account: async () => ACCOUNT_WITH_SERIES,
  usage: async () => ({ kind: 'OK', quotaRemaining: 100 }),
};

export function switchStub(enabled: boolean, sinceMs: number): never {
  return {
    stateIn: async () => ({ key: 'einvoice_enabled', value: enabled, version: 1, updatedAtMs: sinceMs, updatedBy: null }),
    sharedStateIn: async () => ({ key: 'einvoice_enabled', value: enabled, version: 1, updatedAtMs: sinceMs, updatedBy: null }),
  } as never;
}

export function buyerSource(): EinvoiceBuyerSource {
  return new EinvoiceBuyerSource(new TopupInvoiceBuyers(undefined as never), new WalletInvoiceSourceReader(), new ShopWalletInvoiceSourceReader());
}
