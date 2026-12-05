import { BROADCAST_AUDIENCE_LABEL, BroadcastInput, BroadcastResult } from '../core/notifications.js';
import { h, message, primary, secondary, setMessage } from './dom.js';
import type { NotificationHost } from './notifications-view.js';

type BroadcastHost = Pick<NotificationHost, 'source' | 'newKey' | 'onSessionLost' | 'onForbidden'>;

export function notificationBroadcastForm(host: BroadcastHost): HTMLElement {
  const audience = h('select', { class: 'input', id: 'broadcast-audience', required: true },
    h('option', { value: '', disabled: true, selected: true }, 'Chọn đối tượng'),
    ...Object.entries(BROADCAST_AUDIENCE_LABEL).map(([value, label]) => h('option', { value }, label)));
  const title = h('input', { class: 'input', id: 'broadcast-title', required: true, maxlength: '120' });
  const body = h('textarea', { class: 'input', id: 'broadcast-body', required: true, maxlength: '300', rows: '4', 'aria-describedby': 'broadcast-rules' });
  const preview = secondary('Xem trước');
  preview.type = 'submit';
  const send = primary('Gửi thông báo', 'button');
  const status = message('notice', 'broadcast-status');
  const error = message('error', 'broadcast-error');
  const field = (label: string, control: HTMLElement): HTMLElement =>
    h('label', { class: 'field', for: control.id }, h('span', { class: 'field-label' }, label), control);
  const form = h('form', { class: 'panel form', 'aria-label': 'Gửi thông báo' },
    field('Đối tượng', audience), field('Tiêu đề', title), field('Nội dung', body),
    h('p', { class: 'muted', id: 'broadcast-rules' }, 'Không nhập đường dẫn, mã OTP hoặc số điện thoại.'),
    status, error, h('div', { class: 'actions' }, preview, send));

  let draft: { readonly input: BroadcastInput; readonly count: number } | undefined;
  let key: string | undefined;
  let busy = false;
  const controls = () => {
    audience.disabled = title.disabled = body.disabled = preview.disabled = busy || key !== undefined;
    send.disabled = busy || !draft?.count;
    send.hidden = !draft?.count;
    send.textContent = key === undefined ? 'Gửi thông báo' : 'Thử lại đợt gửi';
  };
  controls();

  const failure = (result: Exclude<BroadcastResult<unknown>, { kind: 'ok' }>, fallback: string): void => {
    if (result.kind === 'session-expired') host.onSessionLost();
    if (result.kind === 'forbidden') host.onForbidden();
    let text = fallback;
    if (result.kind === 'invalid') text = 'Kiểm tra lại đối tượng, tiêu đề và nội dung. Không nhập đường dẫn, mã OTP hoặc số điện thoại.';
    if (result.kind === 'rate-limited') text = result.retryAfterSec === undefined ? 'Thao tác quá nhanh. Vui lòng thử lại sau.' : `Vui lòng thử lại sau ${result.retryAfterSec} giây.`;
    if (result.kind === 'not-wired') text = 'Chưa kết nối với máy chủ thông báo.';
    setMessage(error, text);
  };

  form.addEventListener('input', () => {
    if (key !== undefined) return;
    draft = undefined;
    setMessage(status, undefined);
    setMessage(error, undefined);
    controls();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || key !== undefined || !form.reportValidity()) return;
    const choice = audience.value;
    if (!Object.hasOwn(BROADCAST_AUDIENCE_LABEL, choice)) return;
    const input: BroadcastInput = { audience: choice as BroadcastInput['audience'], title: title.value.trim(), body: body.value.trim() };
    draft = undefined;
    busy = true;
    controls();
    setMessage(error, undefined);
    setMessage(status, 'Đang đếm người nhận…');
    try {
      const result = await host.source.previewBroadcast(input);
      if (result.kind === 'ok') {
        draft = { input, count: result.data.recipientCount };
        setMessage(status, result.data.recipientCount === 0 ? 'Không có người nhận phù hợp.' : `${result.data.recipientCount} người nhận.`);
      } else {
        setMessage(status, undefined);
        failure(result, 'Chưa đếm được người nhận. Vui lòng thử lại.');
      }
    } finally {
      busy = false;
      controls();
    }
  });

  send.addEventListener('click', async () => {
    if (busy || !draft?.count) return;
    if (key === undefined && !window.confirm(`Gửi cho ${draft.count} người?`)) return;
    key ??= host.newKey();
    busy = true;
    controls();
    setMessage(error, undefined);
    setMessage(status, 'Đang gửi thông báo…');
    try {
      const result = await host.source.sendBroadcast(draft.input, key);
      if (result.kind === 'ok') {
        key = undefined;
        draft = undefined;
        title.value = body.value = '';
        setMessage(status, `Đã ghi thông báo cho ${result.data.recipientCount} người. Mã đợt ${result.data.broadcastId}.`);
      } else {
        setMessage(status, undefined);
        failure(result, 'Chưa xác nhận được kết quả. Bấm “Thử lại đợt gửi” để tiếp tục cùng đợt.');
      }
    } finally {
      busy = false;
      controls();
    }
  });
  return form;
}
