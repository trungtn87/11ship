export const CONFIG_HARNESS_HTML = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="stylesheet" href="/styles.css" />
    <script type="module" src="/harness.js"></script>
  </head>
  <body>
    <div id="app"></div>
  </body>
</html>`;

export const CONFIG_HARNESS_JS = `
import { ConfigView } from '/js/dom/config-view.js';

const item = (key, label, value, unit) => (unit === undefined ? { key, label, value } : { key, label, value, unit });
const group = (key, title, owner, values, fixedRules, edit) => ({ key, title, owner, version: edit === null ? null : 3, updatedAt: null, values, fixedRules, edit });
const toggle = (key, title, kind, value, note) => group(key, title, 'M02', [item(key + '_enabled', title, value)], [], { kind, note });

const groups = () => [
  group('security', 'Bảo mật, OTP và chống spam', 'M01', [item('otp_registration_enabled', 'OTP khi đăng ký', true), item('otp_password_reset_enabled', 'OTP khi quên mật khẩu', true)], [item('cooldown_seconds', 'Chờ gửi lại mã OTP (chung mọi luồng và hai app)', 60, 'giây'), item('max_wrong_attempts', 'Số lần nhập sai trước khi hủy luồng OTP', 3, 'lần')], { kind: 'OTP', note: 'Hai công tắc OTP sửa ở đây. Sáu giới hạn gửi SMS OTP sửa ở Hệ thống › SMS & OTP (có hiệu lực ngay).' }),
  group('shipper_wallet', 'Shipper, phí dịch vụ và phí nền tảng', 'M04', [item('topup_min_vnd', 'Nạp tối thiểu mỗi yêu cầu', 50000, 'đ'), item('withdraw_min_vnd', 'Yêu cầu hoàn tối thiểu', 50000, 'đ')], [item('commission_vnd', 'Phí nền tảng mỗi đơn giao thành công', 2000, 'đ')], { kind: 'WALLET', note: 'Mức mới áp dụng cho yêu cầu mới; yêu cầu đang xử lý giữ điều kiện đã ghi nhận.' }),
  group('delivery_policy', 'Phí và điều kiện giao hàng', 'M06', [item('external_max_deliveries', 'Số đơn tối đa shipper ngoài giữ cùng lúc', 3, 'đơn'), item('batch_max_delay_seconds', 'Chậm tối đa khi ghép đơn', 600, 'giây'), item('pickup_service_seconds', 'Thời gian phục vụ lấy hàng', 180, 'giây'), item('handoff_service_seconds', 'Thời gian phục vụ giao hàng', 120, 'giây'), item('fee_table_version', 'Bảng giá đang áp dụng', 'Phiên bản 4')], [item('search_radius_m', 'Bán kính tìm shipper', 3000, 'm'), item('search_window_minutes', 'Thời gian tìm shipper', 30, 'phút')], { kind: 'ELIGIBILITY', note: 'Bảng giá mới không đổi phí đã chốt của các delivery cũ (bảng giá có trang riêng).' }),
  group('orders', 'Đơn hàng', 'M06', [item('fee_answer_minutes', 'Thời gian trả lời đề xuất phí', 5, 'phút')], [item('search_window_minutes', 'Thời gian tìm shipper', 30, 'phút')], { kind: 'ORDER', note: 'Mức mới chỉ áp dụng cho đề xuất phí tạo sau khi lưu.' }),
  group('notifications', 'Thông báo', 'M08', [item('push_enabled', 'Bật thông báo đẩy', true), item('default_sound', 'Âm thanh mặc định', true), item('visible_days', 'Số ngày hiển thị trong hộp thư', 30, 'ngày'), item('purge_days', 'Số ngày giữ trước khi dọn', 90, 'ngày')], [item('pickup_reminder_minutes', 'Nhắc shipper chưa lấy hàng', 5, 'phút')], { kind: 'NOTIFICATION', note: null }),
  toggle('ranking', 'Bảng xếp hạng (BXH) 11Food', 'RANKING', false, 'Bật: app 11Food hiện tab BXH khi mở lại. Tắt: ẩn hẳn tab.'),
  toggle('remember_phone', 'Ghi nhớ số điện thoại đăng nhập', 'REMEMBER_PHONE', true, 'Bật: app 11Food và 11Ship nhớ số điện thoại đã đăng nhập thành công và điền sẵn ở lần mở sau. Tắt: như cũ.'),
  toggle('menu_moderation', 'Kiểm duyệt món trước khi hiển thị', 'MENU_MODERATION', false, 'Bật: món mới và món sửa tên, ảnh, mô tả được lọc từ cấm, tự duyệt hoặc chờ Admin duyệt. Tắt: món hiện ngay như cũ.'),
  group('map_gps', 'Bản đồ và GPS', 'M14', [], [item('location_live_seconds', 'Vị trí được coi là trực tiếp', 30, 'giây'), item('location_max_accuracy_m', 'Sai số tối đa chấp nhận', 100, 'm')], null),
  group('storage_backup', 'Lưu trữ và sao lưu', 'M12-F', [], [item('backup_daily', 'Chu kỳ sao lưu', 'Hằng ngày'), item('backup_keep_daily', 'Giữ bản ngày', 7, 'bản')], null),
];

window.mount = async (options) => {
  document.querySelectorAll('.dialog-overlay').forEach((node) => node.remove());
  const app = document.getElementById('app');
  app.removeAttribute('inert');
  const list = groups().filter((g) => !(options.without ?? []).includes(g.key));
  if (options.extra) list.push(group('brand_new', 'Nhóm mới từ máy chủ', 'M99', [item('x', 'Tham số mới', 1)], [], null));
  const results = [...(options.results ?? [])];
  let keys = 0;
  let held;
  const hub = {
    saves: [],
    reads: 0,
    release: (kind) => held({ kind }),
    serverValue: (key, value) => { list.find((g) => g.key === key).values[0].value = value; },
  };
  const source = {
    read: async () => { hub.reads += 1; return { kind: 'ready', groups: structuredClone(list), editable: options.editable ?? true, generatedAt: '2026-12-20T03:00:00.000Z' }; },
    history: async () => ({ kind: 'ready', items: [] }),
    save: (command) => {
      hub.saves.push(command);
      const kind = results.shift() ?? 'ok';
      const apply = () => { for (const [key, value] of Object.entries(command.values)) for (const g of list) for (const v of g.values) if (v.key === key) v.value = value; };
      if (kind === 'hold') return new Promise((resolve) => { held = (result) => { if (result.kind === 'ok') apply(); resolve(result); }; });
      if (kind === 'ok') apply();
      return Promise.resolve(kind === 'conflict' ? { kind, code: 'SYSTEM_SETTING_VERSION_CONFLICT' } : { kind });
    },
  };
  const noop = () => {};
  hub.view = new ConfigView(app, { source, newKey: () => 'key-' + (keys += 1), onSessionLost: noop, onForbidden: noop, login: noop, home: noop, openFeeTable: noop });
  window.hub = hub;
  await hub.view.load();
};
document.getElementById('app').append(document.createElement('div'));
`;
