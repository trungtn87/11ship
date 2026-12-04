// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BusinessApi } from '../../apps/admin-web/src/core/business-api.ts';
import { BusinessDashboard } from '../../apps/admin-web/src/dom/business-view.ts';

const id = '12345678-1234-4123-8123-123456789abc';
const requestPath = '/v1/admin/business/requests/' + id;
let dashboard;

afterEach(() => {
  dashboard?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each([
  ['TOPUP', 'Nạp ví · S123', '/v1/admin/finance/topup-requests/' + id],
  ['SHOP_PAYMENT', 'Quán Lan', requestPath],
])('requires a chosen reason and explicit confirmation before rejecting a %s', async (kind, label, base) => {
  history.replaceState(null, '', '/business/finance?request=' + id);
  const api = vi.spyOn(BusinessApi.prototype, 'call').mockImplementation(async path => {
    if (path === requestPath) return {
      request: { request_id: id, kind, label, state: 'PENDING', version: 3, amount_requested_vnd: 175000, actual_amount_vnd: null },
      messages: { items: [] }, capabilities: { can_record: true },
    };
    if (path.endsWith('/receiving-accounts')) return { accounts: [] };
    if (path.endsWith('/notifications')) return { unread: 0 };
    if (path === base + '/reject') return {};
    throw new Error('Unexpected call to ' + path);
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  dashboard = new BusinessDashboard({});
  dashboard.mount({ layout: { root: document.body }, role: 'SYSTEM' });
  const reason = await vi.waitFor(() => {
    const select = document.querySelector('select[aria-label="Lý do từ chối"]');
    expect(select).toBeTruthy();
    return select;
  });
  const reject = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Từ chối yêu cầu');
  const requests = () => api.mock.calls.filter(([path]) => path.endsWith('/reject'));
  expect(reason.value).toBe('');
  reject.click();
  expect(confirm).not.toHaveBeenCalled();
  expect(requests()).toHaveLength(0);

  reason.value = 'AMOUNT_MISMATCH';
  reason.dispatchEvent(new Event('change'));
  reject.click();
  expect(confirm).toHaveBeenCalledTimes(1);
  const [prompt] = confirm.mock.calls[0];
  for (const detail of [id, label, '175.000 đ', 'Số tiền chưa khớp']) expect(prompt).toContain(detail);
  expect(requests()).toHaveLength(0);

  confirm.mockReturnValue(true);
  reject.click();
  expect(requests()).toEqual([[base + '/reject', { expected_version: 3, reason_code: 'AMOUNT_MISMATCH' }]]);
});
