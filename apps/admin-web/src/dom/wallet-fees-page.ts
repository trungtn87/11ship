import { ApiClient, fetchTransport } from '../core/api.js';
import { bounds, feeKeys, feeLabels, parseFees, reminderLevelsAscend, WalletFees, WalletFeesApi } from '../core/wallet-fees.js';
import { h, formActions, labelledNumber, primary, secondary } from './dom.js';

interface FeesRead {
  fees: WalletFees;
  shipper?: boolean;
  shop?: boolean;
}

class FeesReader extends ApiClient {
  read() {
    return this.call({ method: 'GET', path: '/admin/system-settings/wallet-fees' }, (data): FeesRead | undefined => {
      const fees = parseFees(data);
      if (!fees) return undefined;
      return {
        fees,
        ...(typeof data.shipper_fee_enabled === 'boolean' ? { shipper: data.shipper_fee_enabled } : {}),
        ...(typeof data.shop_fee_enabled === 'boolean' ? { shop: data.shop_fee_enabled } : {}),
      };
    });
  }
}

function switchText(name: string, on: boolean | undefined): string {
  return `${name}: ${on === undefined ? 'chưa rõ' : on ? 'đang BẬT thu phí' : 'đang TẮT (miễn phí 0đ)'}`;
}

export function walletFeesPage(root: HTMLElement, canEdit: boolean, csrf: () => string | undefined, sessionLost: () => void): void {
  const transport = fetchTransport(window.fetch.bind(window), { base: '/v1' });
  const api = new WalletFeesApi(transport);
  const reader = new FeesReader(transport);
  const switches = h('p', { class: 'message message-warning', role: 'status' });
  switches.hidden = true;
  const status = h('p', { role: 'status', class: 'hint' });
  const fields = h('div', { class: 'form-grid config-form' });
  const reload = secondary('Tải lại giá trị');
  const save = primary('Lưu thay đổi', 'submit');
  const form = h('form', { class: 'detail-block' }, fields, status, formActions([reload], canEdit ? [save] : []));
  root.replaceChildren(h('section', { class: 'content content-narrow' },
    h('h1', { class: 'title' }, 'Phí và khuyến mãi'),
    switches,
    h('p', { class: 'lead' }, canEdit ? 'Các mức phí và khuyến mãi áp dụng cho phí dịch vụ quán và phí dịch vụ shipper.' : 'Bạn có quyền xem. Chỉ tài khoản hệ thống được sửa các tham số này.'),
    form));
  let saved: WalletFees | undefined;
  let pending: { fees: WalletFees; key: string } | undefined;
  let busy = false;
  let conflict = false;
  const inputs = new Map<typeof feeKeys[number], HTMLInputElement>();
  const changed = () => feeKeys.filter((key) => inputs.get(key)?.valueAsNumber !== saved?.values[key]);
  function controls() {
    reload.disabled = busy;
    for (const input of inputs.values()) {
      input.readOnly = !canEdit;
      input.disabled = busy || conflict || !!pending;
    }
    save.disabled = !canEdit || !saved || busy || conflict || changed().length === 0;
    save.textContent = pending && !busy ? 'Thử lại yêu cầu lưu' : 'Lưu thay đổi';
  }
  function draw(data: WalletFees) {
    saved = data;
    pending = undefined;
    conflict = false;
    fields.replaceChildren(...feeKeys.map((key) => {
      const [min, max] = bounds(key);
      const input = h('input', { id: key, type: 'number', class: 'input', min: String(min), max: String(max), step: '1', required: '' });
      input.value = String(data.values[key]);
      inputs.set(key, input);
      return labelledNumber(input, feeLabels[key]);
    }));
  }
  async function load() {
    if (busy) return;
    busy = true;
    controls();
    status.textContent = 'Đang tải các tham số…';
    const result = await reader.read();
    if (!form.isConnected) return;
    if (result.kind === 'ok') {
      draw(result.data.fees);
      const { shipper, shop } = result.data;
      switches.hidden = shipper === undefined && shop === undefined;
      switches.textContent = `${switchText('Phí shipper', shipper)} · ${switchText('Phí quán', shop)}. Các mức bên dưới chỉ hiệu lực khi công tắc tương ứng đang bật.`;
      status.textContent = '';
    } else if (result.kind === 'error' && result.status === 401) {
      sessionLost();
    } else {
      status.textContent = result.kind === 'error' && result.status === 403 ? 'Bạn chưa được cấp quyền xem các tham số này.' : 'Chưa tải được tham số. Kiểm tra kết nối rồi tải lại.';
    }
    busy = false;
    controls();
  }
  async function submit() {
    if (!canEdit || busy || conflict || !saved || !form.reportValidity()) return;
    const changes = changed();
    if (!changes.length) return;
    const token = csrf();
    if (!token) return sessionLost();
    if (!pending) {
      const values = { ...saved.values };
      const lines = changes.map((key) => {
        values[key] = inputs.get(key)!.valueAsNumber;
        return `${feeLabels[key]}: ${saved!.values[key].toLocaleString('vi-VN')} → ${values[key].toLocaleString('vi-VN')}`;
      });
      if (!reminderLevelsAscend(values)) {
        status.textContent = 'Các mốc nhắc nợ lớn hơn 0 phải tăng dần.';
        return;
      }
      if (!window.confirm(['Lưu các thay đổi sau?', ...lines].join('\n'))) return;
      pending = { fees: { version: saved.version, values }, key: window.crypto.randomUUID() };
    }
    busy = true;
    controls();
    status.textContent = 'Đang lưu…';
    const result = await api.save(token, pending.fees, pending.key);
    if (!form.isConnected) return;
    if (result.kind === 'ok') {
      draw(result.data);
      status.textContent = 'Đã lưu phí và khuyến mãi.';
    } else if (result.kind === 'error' && result.status === 401) {
      sessionLost();
    } else if (result.kind === 'error' && result.code === 'WALLET_FEE_PARAMETER_VERSION_CONFLICT') {
      conflict = true;
      pending = undefined;
      status.textContent = 'Tham số đã thay đổi ở phiên khác. Hãy tải lại trước khi sửa.';
    } else if (result.kind === 'network' || result.status >= 500 || result.code === 'IDEMPOTENCY_BUSY') {
      status.textContent = 'Chưa xác nhận được kết quả lưu. Hãy tải lại giá trị hoặc thử lại đúng yêu cầu vừa gửi.';
    } else {
      pending = undefined;
      status.textContent = result.status === 403 ? 'Bạn chưa được cấp quyền lưu thay đổi.' : 'Máy chủ từ chối yêu cầu. Kiểm tra các giá trị rồi thử lại.';
    }
    busy = false;
    controls();
  }
  form.addEventListener('input', controls);
  form.addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
  reload.addEventListener('click', () => void load());
  void load();
}
