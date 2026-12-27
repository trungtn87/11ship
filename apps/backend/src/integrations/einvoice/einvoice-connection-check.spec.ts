import { describe, expect, it } from '@jest/globals';
import { EinvoiceAccountSource } from './einvoice-account';
import { AccountResult, EinvoiceClient, UsageResult } from './einvoice-client';
import { EinvoiceConnectionCheck } from './einvoice-connection-check';

const ENV = { EINVOICE_CLIENT_ID: 'unit-client-id', EINVOICE_CLIENT_SECRET: 'unit-secret-value', EINVOICE_PROVIDER_ACCOUNT_ID: 'unit-provider' } as NodeJS.ProcessEnv;
const NOW = Date.parse('2026-12-27T10:00:00+07:00');
const good = (overrides: Partial<{ active: boolean; taxApprovedDate: string | null; templates: { templateCode: string; invoiceSeries: string }[] }> = {}): AccountResult => ({
  kind: 'OK',
  account: { active: true, taxApprovedDate: '2026-04-20', templates: [{ templateCode: '1', invoiceSeries: 'C26TSE' }], ...overrides },
});

function check(account: AccountResult | Error, usage: UsageResult | Error = { kind: 'OK', quotaRemaining: 534 }, env: NodeJS.ProcessEnv = ENV) {
  const client = {
    account: async () => {
      if (account instanceof Error) throw account;
      return account;
    },
    usage: async () => {
      if (usage instanceof Error) throw usage;
      return usage;
    },
  } as unknown as EinvoiceClient;
  return new EinvoiceConnectionCheck(new EinvoiceAccountSource(client), client).check(env, NOW);
}

describe('the e-invoice connection check', () => {
  it('passes with the environment, account, approval date, series for the year and quota', async () => {
    expect(await check(good())).toEqual({ ok: true, reason: null, environment: 'SANDBOX', accountActive: true, taxApprovedDate: '2026-04-20', invoiceSeries: 'C26TSE', quotaRemaining: 534 });
  });

  it('refuses a switch that has no keys, without calling SePay', async () => {
    expect(await check(new Error('must not be called'), undefined, {})).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED_EINVOICE_CLIENT_ID', environment: null });
  });

  it.each<[string, AccountResult | Error, string]>([
    ['login refused (401)', { kind: 'UNKNOWN', code: 'TOKEN_HTTP_401' }, 'SEPAY_TOKEN_HTTP_401'],
    ['network error', new Error('ECONNRESET'), 'SEPAY_UNKNOWN'],
    ['account not found', { kind: 'UNKNOWN', code: 'HTTP_404' }, 'SEPAY_HTTP_404'],
    ['inactive account', good({ active: false }), 'ACCOUNT_INACTIVE'],
    ['approval date still ahead', good({ taxApprovedDate: '2026-12-28' }), 'TAX_APPROVAL_PENDING'],
    ['no series at all', good({ templates: [] }), 'SERIES_NOT_FOUND'],
    ['series of the old year only', good({ templates: [{ templateCode: '1', invoiceSeries: 'C25TSE' }] }), 'SERIES_NOT_FOUND'],
    ['two series for the year', good({ templates: [{ templateCode: '1', invoiceSeries: 'C26TSE' }, { templateCode: '1', invoiceSeries: 'C26TAB' }] }), 'SERIES_AMBIGUOUS'],
  ])('fails on %s', async (_name, account, reason) => {
    expect(await check(account)).toMatchObject({ ok: false, reason });
  });

  it.each<[string, UsageResult | Error, string]>([
    ['no quota left', { kind: 'OK', quotaRemaining: 0 }, 'QUOTA_EXHAUSTED'],
    ['quota unreadable', { kind: 'UNKNOWN', code: 'QUOTA_INVALID' }, 'SEPAY_QUOTA_INVALID'],
    ['quota call breaks', new Error('timeout'), 'SEPAY_UNKNOWN'],
  ])('fails on %s', async (_name, usage, reason) => {
    expect(await check(good(), usage)).toMatchObject({ ok: false, reason });
  });

  it('accepts a missing approval date in the sandbox only', async () => {
    expect((await check(good({ taxApprovedDate: null }))).ok).toBe(true);
    const production = { ...ENV, EINVOICE_BASE_URL: 'https://einvoice-api.sepay.vn' } as NodeJS.ProcessEnv;
    expect(await check(good({ taxApprovedDate: null }), undefined, production)).toMatchObject({ ok: false, environment: 'PRODUCTION', reason: 'TAX_APPROVAL_UNKNOWN' });
  });

  it('never carries the client id, the secret or a token', async () => {
    const reports = [await check(good()), await check({ kind: 'UNKNOWN', code: 'TOKEN_HTTP_401' }), await check(new Error('unit-secret-value')), await check(good({ active: false }))];
    for (const report of reports) {
      expect(JSON.stringify(report)).not.toMatch(/unit-secret-value|unit-client-id|Bearer|access_token/);
    }
  });
});
