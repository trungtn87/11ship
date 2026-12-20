import { describe, expect, it } from '@jest/globals';
import { TERMS_PAGE_HTML, TERMS_PAGE_PATH, TERMS_PAGE_VERSION } from './terms-page';

describe('public terms page', () => {
  it('is a self-contained Vietnamese document with a effective policy content', () => {
    expect(TERMS_PAGE_PATH).toBe('dieu-khoan-su-dung');
    expect(TERMS_PAGE_VERSION).toBe('terms-20261216-v4');
    expect(TERMS_PAGE_HTML).toContain('<html lang="vi">');
    expect(TERMS_PAGE_HTML).toContain('index,follow');
    expect(TERMS_PAGE_HTML).not.toMatch(/DỰ THẢO|CHƯA CÓ HIỆU LỰC|CHỜ OWNER/);
    expect(TERMS_PAGE_HTML).not.toContain('<script');
    expect(TERMS_PAGE_HTML).not.toContain('<form');
  });
  it('covers all roles, money, privacy, complaints and account deletion', () => {
    for (const topic of ['khách hàng', 'chủ quán', 'shipper', 'Tiền thu hộ', 'hoàn tiền', 'Dữ liệu cá nhân', 'khiếu nại', 'xóa tài khoản']) {
      expect(TERMS_PAGE_HTML.toLowerCase()).toContain(topic.toLowerCase());
    }
    expect((TERMS_PAGE_HTML.match(/<section id=/g) ?? []).length).toBe(16);
  });
  it('has the Article 17 additions: shop moderation, account-lock notice, record requests', () => {
    for (const phrase of [
      'phải qua bước kiểm duyệt của 11Food trước khi hiển thị công khai',
      '11Food có quyền từ chối hoặc gỡ món vi phạm pháp luật',
      'yêu cầu xuất dữ liệu giao dịch của quán',
      '11Local không khóa im lặng',
      'yêu cầu 11Local gửi lại bản sao điều khoản đã đồng ý'
    ]) {
      expect(TERMS_PAGE_HTML).toContain(phrase);
    }
    expect(TERMS_PAGE_HTML.split('trong vòng 5 ngày làm việc').length - 1).toBe(2);
  });
});
