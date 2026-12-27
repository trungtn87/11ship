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
