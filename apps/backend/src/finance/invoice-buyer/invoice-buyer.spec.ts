import { describe, expect, it } from '@jest/globals';
import { InvoiceBuyerInvalidError } from '../../platform/common/app-errors';
import { invoiceBuyerView, parseInvoiceBuyer, parseOptionalInvoiceBuyer, parseTopupAmountBody } from './invoice-buyer';

const PERSONAL = { type: 'personal', name: '  Nguyễn Văn A ', national_id: '012345678901', address: '1 Lê Lợi, Quận 1' };
const COMPANY = { type: 'company', name: 'Công ty ABC', tax_code: '0101234567', address: '2 Hai Bà Trưng', email: 'ketoan@example.test' };

function fieldOf(raw: unknown): string | undefined {
  try {
    parseInvoiceBuyer(raw);
    return undefined;
  } catch (error) {
    if (error instanceof InvoiceBuyerInvalidError) {
      return error.details.field;
    }
    throw error;
  }
}

describe('parseInvoiceBuyer', () => {
  it.each(['a@b.com', 'a.b+c@mail.example.co.uk', 'ketoan@xn--abc.vn', 'A_b-c@sub.domain-x.vn'])('accepts the ordinary email %s', (email) => {
    expect(parseInvoiceBuyer({ ...COMPANY, email })).toMatchObject({ email });
  });

  it('accepts a personal buyer, trims the text and keeps the email optional', () => {
    expect(parseInvoiceBuyer(PERSONAL)).toEqual({ type: 'personal', name: 'Nguyễn Văn A', nationalId: '012345678901', address: '1 Lê Lợi, Quận 1', email: null });
  });

  it('accepts a company buyer with 10, 12 and 10-3 digit tax codes', () => {
    for (const taxCode of ['0101234567', '012345678901', '0101234567-001']) {
      expect(parseInvoiceBuyer({ ...COMPANY, tax_code: taxCode })).toMatchObject({ type: 'company', taxCode, email: 'ketoan@example.test' });
    }
  });

  it('round-trips through the view used for the idempotency fingerprint and the pre-filled answer', () => {
    expect(invoiceBuyerView(parseInvoiceBuyer(COMPANY))).toEqual(COMPANY);
    expect(invoiceBuyerView(parseInvoiceBuyer(PERSONAL))).toEqual({ ...PERSONAL, name: 'Nguyễn Văn A' });
  });

  it.each<[string, unknown, string]>([
    ['not an object', 'x', 'invoice_buyer'],
    ['an array', [], 'invoice_buyer'],
    ['an unknown type', { ...PERSONAL, type: 'other' }, 'invoice_buyer.type'],
    ['a missing type', { name: 'A' }, 'invoice_buyer.type'],
    ['an extra field', { ...PERSONAL, phone: '0900000000' }, 'invoice_buyer'],
    ['a tax code on a personal buyer', { ...PERSONAL, tax_code: '0101234567' }, 'invoice_buyer'],
    ['an empty name', { ...PERSONAL, name: '   ' }, 'invoice_buyer.name'],
    ['a name of the wrong kind', { ...PERSONAL, name: 5 }, 'invoice_buyer.name'],
    ['a name with a control character', { ...PERSONAL, name: 'A\u0000B' }, 'invoice_buyer.name'],
    ['a name with a line break', { ...PERSONAL, name: 'A\nB' }, 'invoice_buyer.name'],
    ['a name over 100 characters', { ...PERSONAL, name: 'a'.repeat(101) }, 'invoice_buyer.name'],
    ['an empty address', { ...PERSONAL, address: '' }, 'invoice_buyer.address'],
    ['an address over 200 characters', { ...PERSONAL, address: 'a'.repeat(201) }, 'invoice_buyer.address'],
    ['a missing national id', { type: 'personal', name: 'A', address: 'B' }, 'invoice_buyer.national_id'],
    ['a national id of 11 digits', { ...PERSONAL, national_id: '01234567890' }, 'invoice_buyer.national_id'],
    ['a national id with letters', { ...PERSONAL, national_id: '01234567890a' }, 'invoice_buyer.national_id'],
    ['a tax code of 11 digits', { ...COMPANY, tax_code: '01012345678' }, 'invoice_buyer.tax_code'],
    ['a branch tax code with the wrong suffix', { ...COMPANY, tax_code: '0101234567-01' }, 'invoice_buyer.tax_code'],
    ['an empty email', { ...COMPANY, email: '' }, 'invoice_buyer.email'],
    ['a malformed email', { ...COMPANY, email: 'not-an-email' }, 'invoice_buyer.email'],
    ...['a@b..com', 'a@.example.com', 'a@b.com.', '.a@b.com', 'a.@b.com', 'a..b@b.com', 'a@-b.com', 'a@b-.com', 'a@b.c', 'a@b', 'a@b@c.com'].map((email) => [`the email ${email}`, { ...COMPANY, email }, 'invoice_buyer.email'] as [string, unknown, string]),
    ['an email over 100 characters', { ...COMPANY, email: `${'a'.repeat(95)}@e.test` }, 'invoice_buyer.email'],
    ['a null email', { ...COMPANY, email: null }, 'invoice_buyer.email'],
  ])('rejects %s and names the field', (_name, raw, field) => {
    expect(fieldOf(raw)).toBe(field);
  });

  it('never repeats the value the user typed in the error', () => {
    try {
      parseInvoiceBuyer({ ...PERSONAL, national_id: '999-SECRET-ID' });
      throw new Error('should reject');
    } catch (error) {
      expect(JSON.stringify([(error as Error).message, (error as InvoiceBuyerInvalidError).details])).not.toContain('SECRET');
    }
  });

  it('treats an absent or null buyer as no buyer', () => {
    expect(parseOptionalInvoiceBuyer(undefined)).toBeUndefined();
    expect(parseOptionalInvoiceBuyer(null)).toBeUndefined();
  });
});

describe('parseTopupAmountBody', () => {
  const fail = (): never => {
    throw new Error('bad');
  };

  it('keeps the old body valid and reads the optional buyer', () => {
    expect(parseTopupAmountBody({ amount_vnd: 100000 }, fail)).toEqual({ amountVnd: 100000, invoiceBuyer: undefined });
    expect(parseTopupAmountBody({ amount_vnd: 100000, invoice_buyer: PERSONAL }, fail).invoiceBuyer).toMatchObject({ type: 'personal' });
  });

  it.each([[null], [[]], [{}], [{ amount_vnd: 0 }], [{ amount_vnd: 1.5 }], [{ amount_vnd: 1, extra: 1 }]])('rejects %j as before', (body) => {
    expect(() => parseTopupAmountBody(body, fail)).toThrow('bad');
  });
});
