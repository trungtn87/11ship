import { describe, expect, it } from '@jest/globals';
import { encodeCursor } from '../../finance/wallet-topup/topup-request-validation';
import { parseAdminEinvoiceListQuery } from './admin-einvoice-validation';

const ID = '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('bộ lọc danh sách hóa đơn', () => {
  it('không có tham số thì lấy mặc định', () => {
    expect(parseAdminEinvoiceListQuery({})).toMatchObject({ states: undefined, sourceKind: undefined, fromMs: undefined, toMs: undefined, after: undefined, limit: 20 });
  });

  it('đổi ngày Việt Nam thành khoảng nửa mở, trạng thái đang gửi gồm cả đã nộp', () => {
    const filter = parseAdminEinvoiceListQuery({ status: 'SENDING', kind: 'shop', from: '2026-12-20', to: '2026-12-20', limit: '10' });
    expect(filter).toMatchObject({ states: ['SENDING', 'SUBMITTED'], sourceKind: 'SHOP_TOPUP', fromMs: Date.UTC(2026, 11, 19, 17), toMs: Date.UTC(2026, 11, 20, 17), limit: 10 });
  });

  it('tìm theo mã lần nạp hoặc số hóa đơn, con trỏ hợp lệ được giải mã', () => {
    expect(parseAdminEinvoiceListQuery({ q: ID })).toMatchObject({ topupId: ID, invoiceNumber: undefined });
    expect(parseAdminEinvoiceListQuery({ q: '00000123' })).toMatchObject({ topupId: undefined, invoiceNumber: '00000123' });
    expect(parseAdminEinvoiceListQuery({ cursor: encodeCursor(5, ID) }).after).toEqual({ createdAtMs: 5, requestId: ID });
  });

  it.each([
    [{ status: 'DONE' }], [{ kind: 'x' }], [{ from: '2026-02-30' }], [{ from: '2026-12-21', to: '2026-12-20' }], [{ q: 'abc' }], [{ q: '' }],
    [{ limit: '0' }], [{ limit: '1000' }], [{ cursor: 'zzz' }], [{ cursor: '' }], [{ extra: '1' }], [{ status: ['PENDING'] }], [null], [[]],
    [{ status: 'constructor' }], [{ status: '__proto__' }], [{ kind: 'toString' }], [{ cursor: encodeCursor(8640000000000001, ID) }],
  ])('từ chối %j', (query) => {
    expect(() => parseAdminEinvoiceListQuery(query)).toThrow();
  });
});
