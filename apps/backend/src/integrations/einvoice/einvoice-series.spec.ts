import { describe, expect, it, jest } from '@jest/globals';
import { EinvoiceAccountSource, ACCOUNT_CACHE_MS } from './einvoice-account';
import { AccountResult, EinvoiceClient } from './einvoice-client';
import { EinvoiceConfig } from './einvoice-config';
import { chooseSeries, vietnamShortYear } from './einvoice-series';

const t = (templateCode: string, invoiceSeries: string) => ({ templateCode, invoiceSeries });
const LAST_SECOND_OF_2026 = Date.parse('2026-12-31T23:59:59+07:00');
const FIRST_SECOND_OF_2027 = Date.parse('2027-01-01T00:00:00+07:00');

describe('choosing the invoice series by the Vietnam year of the send', () => {
  const both = [t('1', 'C26TSE'), t('2', 'C26TSE'), t('1', 'C27TSE'), t('2', 'C27TSE')];

  it('switches from C26 to C27 exactly at midnight in Vietnam', () => {
    expect(chooseSeries(both, '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'OK', series: 'C26TSE' });
    expect(chooseSeries(both, '1', FIRST_SECOND_OF_2027)).toEqual({ kind: 'OK', series: 'C27TSE' });
    expect(vietnamShortYear(Date.parse('2026-12-31T17:00:00Z'))).toBe('27');
    expect(vietnamShortYear(Date.parse('2026-12-31T16:59:59Z'))).toBe('26');
  });

  it('does not guess when the account has no series for the new year', () => {
    expect(chooseSeries([t('1', 'C26TSE'), t('2', 'C26TSE')], '1', FIRST_SECOND_OF_2027)).toEqual({ kind: 'SERIES_NOT_FOUND' });
  });

  it('does not guess when the template list is empty or has no row of the template code', () => {
    expect(chooseSeries([], '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'SERIES_NOT_FOUND' });
    expect(chooseSeries([t('2', 'C26TSE')], '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'SERIES_NOT_FOUND' });
  });

  it('refuses a series of another kind than the commercial year series', () => {
    expect(chooseSeries([t('1', 'K26TSE'), t('1', 'C25TSE')], '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'SERIES_NOT_FOUND' });
  });

  it('refuses two different valid series and accepts the same series listed twice', () => {
    expect(chooseSeries([t('1', 'C26TSE'), t('1', 'C26TAB')], '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'SERIES_AMBIGUOUS' });
    expect(chooseSeries([t('1', 'C26TSE'), t('1', 'C26TSE')], '1', LAST_SECOND_OF_2026)).toEqual({ kind: 'OK', series: 'C26TSE' });
  });
});

describe('the short cache of the SePay account', () => {
  const config = { baseUrl: 'https://einvoice-api-sandbox.sepay.vn', clientId: 'c', providerAccountId: 'p' } as EinvoiceConfig;
  const account: AccountResult = { kind: 'OK', account: { active: true, taxApprovedDate: null, templates: [t('1', 'C26TSE')] } };

  function source(results: AccountResult[] = [account]): { source: EinvoiceAccountSource; calls: () => number } {
    const account_ = jest.fn(async () => results.shift() ?? account);
    return { source: new EinvoiceAccountSource({ account: account_ } as unknown as EinvoiceClient), calls: () => account_.mock.calls.length };
  }

  it('is reused within the cache time and refetched after it', async () => {
    const { source: accounts, calls } = source();
    const start = Date.parse('2026-12-20T10:00:00+07:00');
    await accounts.read(config, start);
    await accounts.read(config, start + ACCOUNT_CACHE_MS - 1);
    expect(calls()).toBe(1);
    await accounts.read(config, start + ACCOUNT_CACHE_MS);
    expect(calls()).toBe(2);
  });

  it('is never used across the new year, even a second after midnight', async () => {
    const { source: accounts, calls } = source();
    await accounts.read(config, LAST_SECOND_OF_2026 - 1000);
    await accounts.read(config, LAST_SECOND_OF_2026);
    expect(calls()).toBe(1);
    await accounts.read(config, FIRST_SECOND_OF_2027);
    expect(calls()).toBe(2);
  });

  it('keeps no failed answer and is bypassed on demand', async () => {
    const { source: accounts, calls } = source([{ kind: 'UNKNOWN', code: 'HTTP_503' }, account]);
    const now = Date.parse('2026-12-20T10:00:00+07:00');
    expect(await accounts.read(config, now)).toEqual({ kind: 'UNKNOWN', code: 'HTTP_503' });
    expect((await accounts.read(config, now)).kind).toBe('OK');
    await accounts.read(config, now);
    expect(calls()).toBe(2);
    await accounts.read(config, now, true);
    expect(calls()).toBe(3);
  });

  it('is not shared with another account or another login', async () => {
    const { source: accounts, calls } = source();
    const now = Date.parse('2026-12-20T10:00:00+07:00');
    await accounts.read(config, now);
    await accounts.read({ ...config, providerAccountId: 'other' }, now);
    await accounts.read({ ...config, clientId: 'other' }, now);
    expect(calls()).toBe(3);
  });
});
