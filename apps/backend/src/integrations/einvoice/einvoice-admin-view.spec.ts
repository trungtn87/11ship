import { describe, expect, it } from '@jest/globals';
import { buyerDetail, einvoiceRowView, maskEmail, maskNationalId } from './einvoice-admin-view';
import { EinvoiceAdminRow } from './einvoice-admin-reader';

const row: EinvoiceAdminRow = {
  topupId: 't-1',
  sourceKind: 'SHOP_TOPUP',
  ownerName: 'Quán A',
  amountVnd: 100000,
  paidAtMs: Date.UTC(2026, 11, 20),
  state: 'FAILED',
  invoiceNumber: null,
  pdfUrl: null,
  errorCode: 'X',
  attempts: 1,
  sentAtMs: null,
  updatedAtMs: 0,
  trackingCode: null,
  invoiceSeries: null,
  invoiceDate: null,
  manualNote: null,
  buyer: undefined,
};

describe('che thông tin người mua cho Web Admin', () => {
  it('số định danh chỉ còn 3 số cuối, email giữ ký tự đầu và tên miền', () => {
    expect(maskNationalId('012345678901')).toBe('*********901');
    expect(maskNationalId('12')).toBe('12');
    expect(maskEmail('ketoan@example.test')).toBe('k***@example.test');
    expect(maskEmail('@x')).toBe('***');
    expect(maskEmail('khong-co-a-cong')).toBe('***');
    expect(maskEmail(null)).toBeNull();
  });

  it('cá nhân không lộ số định danh đầy đủ, doanh nghiệp hiện đủ mã số thuế và tên', () => {
    const personal = buyerDetail({ type: 'personal', name: 'Nguyễn Văn A', nationalId: '012345678901', address: '1 Lê Lợi', email: 'a@b.test' });
    expect(personal).toEqual({ type: 'personal', name: 'Nguyễn Văn A', address: '1 Lê Lợi', email_masked: 'a***@b.test', national_id_masked: '*********901' });
    expect(JSON.stringify(personal)).not.toContain('012345678');
    expect(buyerDetail({ type: 'company', name: 'Công ty ABC', taxCode: '0101234567-001', address: '2 Hai Bà Trưng', email: null })).toEqual({ type: 'company', name: 'Công ty ABC', address: '2 Hai Bà Trưng', email_masked: null, tax_code: '0101234567-001' });
    expect(buyerDetail(undefined)).toBeNull();
  });

  it('dòng danh sách chỉ có loại người mua, không có thông tin cá nhân', () => {
    const view = einvoiceRowView({ ...row, buyer: { type: 'personal', name: 'Nguyễn Văn A', nationalId: '012345678901', address: 'x', email: null } });
    expect(view).toMatchObject({ kind: 'shop', owner_name: 'Quán A', buyer_type: 'personal', paid_at: '2026-12-20T00:00:00.000Z' });
    expect(JSON.stringify(view)).not.toMatch(/012345678901|Nguyễn Văn A/);
    expect(einvoiceRowView(row)).toMatchObject({ buyer_type: 'consumer' });
  });
});
