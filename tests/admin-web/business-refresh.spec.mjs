// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BusinessApi } from '../../apps/admin-web/src/core/business-api.ts';
import { BusinessDashboard } from '../../apps/admin-web/src/dom/business-view.ts';

const oid = '12345678-1234-4123-8123-123456789abc';
let dashboard;

afterEach(() => {
  dashboard?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const cancelReason = () => document.querySelector('textarea[aria-label="Lý do cho Hủy đơn món"]');
const contentHeading = () => document.querySelector('.business-content h2')?.textContent;

it('the 30 s refresh keeps an open order: same DOM and typed reason when nothing changed, reason and view kept when it changed, force returns to the list', async () => {
  history.replaceState(null, '', '/business/orders');
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  let version = 1;
  const detail = () => ({
    shop: { name: 'Quán A' }, recipient: { name: 'Khách', address_text: 'Hà Nội' },
    money: { items_total_vnd: 100000, fee: { amount_vnd: null } }, display_status: 'Đang tìm shipper',
    created_at: '2026-12-07T02:00:00Z', version, can: ['cancel-order'], items: [],
  });
  vi.spyOn(BusinessApi.prototype, 'call').mockImplementation(async path => {
    if (path.startsWith('/v1/admin/orders?')) return { items: [{ order_id: oid, shop_name: 'Quán A', items_total_vnd: 100000, status: 'NEW', display_status: 'NEW', created_at: '2026-12-07T02:00:00Z' }], total: 1 };
    if (path === '/v1/admin/orders/' + oid) return detail();
    if (path.endsWith('/notifications')) return { unread: 0 };
    throw new Error('Unexpected call to ' + path);
  });
  dashboard = new BusinessDashboard({});
  dashboard.mount({ layout: { root: document.body }, role: 'ADMIN' });
  const card = await vi.waitFor(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.includes('Quán A'));
    expect(b).toBeTruthy();
    return b;
  });
  card.click();
  const reason = await vi.waitFor(() => {
    const t = cancelReason();
    expect(t).toBeTruthy();
    return t;
  });
  expect(contentHeading()).toBe('Chi tiết đơn hàng');
  reason.value = 'Khách hẹn lại';

  await dashboard.refresh(false);
  expect(cancelReason()).toBe(reason);
  expect(reason.value).toBe('Khách hẹn lại');
  expect(contentHeading()).toBe('Chi tiết đơn hàng');

  version = 2;
  await dashboard.refresh(false);
  expect(contentHeading()).toBe('Chi tiết đơn hàng');
  expect(cancelReason()?.value).toBe('Khách hẹn lại');

  await dashboard.refresh(true);
  expect(contentHeading()).toBe('Đơn món');
});

it('an invalid shop code shows a message under the field, focuses it, and sends nothing', async () => {
  history.replaceState(null, '', '/business/finance');
  const api = vi.spyOn(BusinessApi.prototype, 'call').mockImplementation(async path => {
    if (path.startsWith('/v1/admin/business/requests')) return { items: [], next_before: null };
    if (path.startsWith('/v1/admin/business/reports')) return { reports: {}, trade: { shop_payments: { status: 'UNAVAILABLE' } } };
    if (path.endsWith('/notifications')) return { unread: 0 };
    throw new Error('Unexpected call to ' + path);
  });
  dashboard = new BusinessDashboard({});
  dashboard.mount({ layout: { root: document.body }, role: 'ADMIN' });
  const input = await vi.waitFor(() => {
    const el = document.querySelector('input[aria-label="Mã quán"]');
    expect(el).toBeTruthy();
    return el;
  });
  input.value = 'quan-sai';
  input.closest('form').dispatchEvent(new Event('submit', { cancelable: true }));

  const message = 'Mã quán là UUID 36 ký tự, lấy trong chi tiết quán.';
  const alert = input.closest('form').querySelector('[role="alert"]');
  expect(alert.textContent).toBe(message);
  expect(alert.hidden).toBe(false);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(input);
  expect(api.mock.calls.some(([path]) => path.includes('/entitlement'))).toBe(false);
});
