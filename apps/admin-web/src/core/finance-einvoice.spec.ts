import { describe, expect, it } from '@jest/globals';
import { canOpenRoute, visibleMenu } from './menu';
import { EINVOICE_FILTERS, canRecheck, canRecord, canResend, checkReasonText, checkRecord, displayState, einvoiceMessage, errorText, isRealDay, safePdfUrl, vietnamDay } from './finance-einvoice';
import { formatRoute, parseRoute } from './routes';

const NOW = Date.parse('2026-12-27T05:00:00.000Z');
const TODAY = '2026-12-27T01:00:00.000Z';
const OLD = '2026-12-25T05:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';

describe('e-invoice screen - states and actions', () => {
  it('names each state in plain Vietnamese and treats a PENDING job from a past Vietnam day as needing a hand', () => {
    expect(displayState({ state: 'SUBMITTED', paidAt: TODAY }, NOW)).toBe('SENDING');
    expect(displayState({ state: 'PENDING', paidAt: TODAY }, NOW)).toBe('PENDING');
    expect(displayState({ state: 'PENDING', paidAt: OLD }, NOW)).toBe('MANUAL');
    expect(displayState({ state: 'PENDING', paidAt: '2026-12-26T18:00:00.000Z' }, Date.parse('2026-12-26T18:30:00.000Z'))).toBe('PENDING');
    expect(displayState({ state: 'PENDING', paidAt: '2026-12-26T16:59:00.000Z' }, Date.parse('2026-12-26T17:01:00.000Z'))).toBe('MANUAL');
    expect(displayState({ state: 'SOMETHING_NEW', paidAt: TODAY }, NOW)).toBe('UNKNOWN');
    expect(vietnamDay(Date.parse('2026-12-26T17:00:00.000Z'))).toBe('2026-12-27');
  });
  it('offers only the actions the server would accept', () => {
    const row = (state: string, paidAt = TODAY, errorCode: string | null = null, trackingCode: string | null = null) => ({ state, paidAt, errorCode, trackingCode });
    expect(['PENDING', 'SENDING', 'SUBMITTED', 'ISSUED', 'FAILED', 'MANUAL', 'RECORDED'].map((state) => canRecheck(row(state)))).toEqual([false, true, true, false, true, true, false]);
    expect(canResend(row('FAILED'), NOW)).toBe(true);
    expect(canResend(row('FAILED', OLD), NOW)).toBe(false);
    expect(canResend(row('MANUAL', TODAY, 'RESULT_UNCONFIRMED'), NOW)).toBe(false);
    expect(canResend(row('MANUAL', TODAY, 'INVOICE_MISMATCH'), NOW)).toBe(false);
    expect(canResend(row('MANUAL', TODAY, 'INVOICE_CANCELLED'), NOW)).toBe(false);
    expect(canResend(row('MANUAL', TODAY, 'PROVIDER_ACCOUNT_CHANGED'), NOW)).toBe(false);
    expect(canResend(row('FAILED', TODAY, 'BUYER_REJECTED', 'trk-1'), NOW)).toBe(false);
    expect(canResend(row('FAILED', TODAY, 'CREATION_FAILED', 'trk-1'), NOW)).toBe(true);
    expect(canResend(row('FAILED', TODAY, 'BUYER_REJECTED'), NOW)).toBe(true);
    expect(canResend(row('PENDING'), NOW)).toBe(false);
    expect(canRecord(row('FAILED'), NOW)).toBe(true);
    expect(canRecord(row('PENDING'), NOW)).toBe(false);
    expect(canRecord(row('PENDING', OLD), NOW)).toBe(true);
    expect(['SENDING', 'SUBMITTED', 'ISSUED', 'RECORDED'].map((state) => canRecord(row(state), NOW))).toEqual([false, false, false, false]);
  });
  it('turns error codes into sentences that say what to do; an unknown code gets a general sentence with the code', () => {
    expect(errorText(null)).toBeUndefined();
    expect(errorText('ISSUE_DATE_PASSED')).toContain('ghi hóa đơn làm tay');
    expect(errorText('RESULT_UNCONFIRMED')).toContain('Không gửi lại');
    expect(errorText('SOME_QUOTA_LEFT_0')).toContain('hạn mức');
    expect(errorText('TOKEN_HTTP_401')).toContain('TOKEN_HTTP_401');
    expect(errorText('BUYER_TAX_CODE_INVALID')).toContain('BUYER_TAX_CODE_INVALID');
    expect(checkReasonText('QUOTA_EXHAUSTED')).toBe('Hết hạn mức hóa đơn.');
    expect(checkReasonText('NOT_CONFIGURED_CLIENT_ID')).toContain('CLIENT_ID');
    expect(checkReasonText('SEPAY_HTTP_503')).toContain('HTTP_503');
    expect(checkReasonText('WEIRD')).toContain('WEIRD');
    expect(checkReasonText(null)).toContain('không rõ lý do');
  });
  it('never shows a server string: unknown codes get the general sentence', () => {
    expect(einvoiceMessage('EINVOICE_NUMBER_DUPLICATE')).toContain('đã được ghi');
    expect(einvoiceMessage('<b>x</b>')).toBe('Máy chủ từ chối thao tác. Không có thay đổi nào được ghi.');
  });
  it('opens a link only when it is https', () => {
    expect(safePdfUrl('https://example.test/a.pdf')).toBe('https://example.test/a.pdf');
    for (const bad of ['http://example.test/a.pdf', 'javascript:alert(1)', 'data:text/html,x', '//example.test', 'not a url', '']) {
      expect(safePdfUrl(bad)).toBeUndefined();
    }
    expect(safePdfUrl(null)).toBeUndefined();
  });
  it('checks a hand-made record before sending', () => {
    const good = { topupId: ID.toUpperCase(), kind: 'shop', series: ' c26tse ', number: ' 00000777 ', date: '2026-12-27', note: '  Xuất  tay ', reason: ' Lỗi   SePay ' };
    expect(checkRecord(good, NOW, true).ready).toEqual({ topupId: ID, reason: 'Lỗi SePay', kind: 'shop', invoiceSeries: 'C26TSE', invoiceNumber: '00000777', invoiceDate: '2026-12-27', note: 'Xuất tay' });
    expect(checkRecord({ ...good, topupId: '', note: '' }, NOW, false).ready).toMatchObject({ note: null });
    const bad = checkRecord({ topupId: 'x', kind: '', series: 'c 26', number: 'abc', date: '2026-02-30', note: 'a'.repeat(201), reason: ' ' }, NOW, true);
    expect(Object.keys(bad.errors).sort()).toEqual(['date', 'kind', 'note', 'number', 'reason', 'series', 'topupId']);
    expect(checkRecord({ ...good, date: '2026-12-28' }, NOW, true).errors.date).toBeDefined();
    expect(checkRecord({ ...good, number: '1'.repeat(33) }, NOW, true).errors.number).toBeDefined();
    expect(checkRecord({ ...good, number: '0' }, NOW, true).errors.number).toBeDefined();
    expect(checkRecord({ ...good, number: '00000000' }, NOW, true).errors.number).toBeDefined();
    expect(checkRecord({ ...good, reason: 'a\u0000b' }, NOW, true).errors.reason).toBeDefined();
    expect(isRealDay('2028-02-29')).toBe(true);
    expect(isRealDay('2027-02-29')).toBe(false);
  });
});

describe('e-invoice screen - routes and menu', () => {
  it('reads the filters from the address and drops anything invalid', () => {
    expect(parseRoute('/finance/einvoices', '?status=ATTENTION&kind=shop&from=2026-12-01&to=2026-12-27&q=00000123')).toEqual({ name: 'finance-einvoices', status: 'ATTENTION', kind: 'shop', from: '2026-12-01', to: '2026-12-27', q: '00000123' });
    expect(parseRoute('/finance/einvoices', '?status=NOPE&kind=x&from=2026-02-30&to=abc')).toEqual({ name: 'finance-einvoices' });
    expect(parseRoute('/finance/einvoices', `?q=${'1'.repeat(65)}`)).toEqual({ name: 'finance-einvoices' });
    expect(parseRoute(`/finance/einvoices/${ID}`)).toEqual({ name: 'finance-einvoice', id: ID });
    expect(parseRoute('/finance/einvoices/not-a-uuid').name).not.toBe('finance-einvoice');
    expect(formatRoute({ name: 'finance-einvoices' })).toBe('/finance/einvoices');
    expect(formatRoute({ name: 'finance-einvoices', status: 'FAILED', q: 'a b' })).toBe('/finance/einvoices?status=FAILED&q=a+b');
    expect(formatRoute({ name: 'finance-einvoice', id: ID })).toBe(`/finance/einvoices/${ID}`);
  });
  it('has no separate tab for the hand-work state; the attention tab covers it', () => {
    expect(EINVOICE_FILTERS).not.toContain('MANUAL');
    expect(parseRoute('/finance/einvoices', '?status=MANUAL')).toEqual({ name: 'finance-einvoices' });
  });
  it('the finance READ right opens the screen, an application right does not, and it shows in the menu', () => {
    expect(canOpenRoute('ADMIN', new Set(['topups'] as const), { name: 'finance-einvoices' })).toBe(true);
    expect(canOpenRoute('ADMIN', new Set(['topups'] as const), { name: 'finance-einvoice', id: ID })).toBe(true);
    expect(canOpenRoute('ADMIN', new Set(['users', 'shops', 'drivers'] as const), { name: 'finance-einvoices' })).toBe(false);
    expect(canOpenRoute('SYSTEM', new Set(), { name: 'finance-einvoices' })).toBe(true);
    expect(visibleMenu('ADMIN', new Set(['topups'] as const)).flatMap((group) => group.items.flatMap((item) => [item.id, ...(item.children?.map((child) => child.id) ?? [])]))).toContain('finance-einvoices');
  });
});
