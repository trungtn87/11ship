#!/usr/bin/env node
// 11Ship — báo cáo vận hành cuối ngày gửi MỘT tin vào Discord (timer 22:00 Asia/Ho_Chi_Minh).
//
// Số liệu do SQL tính (report.sql). File này chỉ: đọc JSON số liệu, áp luật bất thường bằng ngưỡng hằng số, dựng tin và gửi.
// AI (Claude Haiku) chỉ viết tối đa 4 dòng nhận xét khi có bất thường; TẮT mặc định (REPORT_AI_ENABLED=true và có khóa mới bật).
//
// Cấu hình bằng biến môi trường. File bí mật được đọc từ đường dẫn và KHÔNG bao giờ in ra:
//   REPORT_DB_URL_FILE            chuỗi kết nối postgres của role chỉ đọc ship11_report (xem 01-report-reader.sql)
//   REPORT_DISCORD_WEBHOOK_FILE   webhook Discord RIÊNG của báo cáo (không phải BUSINESS_DISCORD_WEBHOOK_URL, không phải webhook M13)
//   REPORT_ANTHROPIC_KEY_FILE     (tùy chọn) file chứa ANTHROPIC_API_KEY
//   REPORT_AI_ENABLED             true | false (mặc định false)
//   REPORT_STATE_DIR              thư mục trạng thái (systemd StateDirectory; mặc định $STATE_DIRECTORY)
//   REPORT_PSQL                   đường dẫn psql (mặc định psql)
//
// Cờ:
//   --dry-run   in tin và đầu vào AI ra stdout. Không gọi Discord, không gọi AI, không ghi trạng thái.
//               Dùng DB nếu đã cấu hình (chỉ đọc), không thì dùng dữ liệu mẫu.
//   --sample    luôn dùng dữ liệu mẫu (ops/report/sample-data.json), không chạm DB.
//
// Chống chạy trùng: report-state.json ghi ngày đã gửi; cùng ngày thì bỏ qua (exit 0). report.lock ngăn hai tiến trình chạy cùng lúc (exit 75).
// Webhook lỗi → exit 1 để systemd ghi lỗi. Không bao giờ báo "đã gửi" khi Discord không nhận.

import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TZ = 'Asia/Ho_Chi_Minh';
export const AI_MODEL = 'claude-haiku-5-5';
export const AI_URL = 'https://api.anthropic.com/v1/messages';
export const AI_TIMEOUT_MS = 20_000;
export const AI_MAX_TOKENS = 800;
export const DISCORD_TIMEOUT_MS = 15_000;
export const DB_TIMEOUT_MS = 30_000;
const LOCK_STALE_MS = 60 * 60 * 1000;

const HERE = dirname(fileURLToPath(import.meta.url));
export const SQL_FILE = join(HERE, 'report.sql');
export const SAMPLE_FILE = join(HERE, 'sample-data.json');

// Ngưỡng bất thường. Đổi số ở đây và chạy tests/ops-report.
export const THRESHOLDS = Object.freeze({
  ORDER_DROP_RATIO: 0.6,          // đơn hôm nay < 60% trung vị 7 ngày (giảm > 40%) → CẢNH BÁO; hôm nay = 0 → NGHIÊM TRỌNG
  ORDER_DROP_MIN_BASELINE: 5,     // trung vị dưới 5 đơn/ngày thì không so sánh (quá ít để kết luận)
  CANCEL_RATIO: 2,                // tỉ lệ huỷ hôm nay ≥ 2 lần trung vị 7 ngày → CẢNH BÁO
  CANCEL_MIN_COUNT: 3,            // và có ít nhất 3 đơn huỷ
  OTP_MIN_TOTAL: 10,              // OTP lỗi chỉ đánh giá khi có ≥ 10 tin trong ngày
  OTP_FAIL_RATE: 0.10,            // > 10% → CẢNH BÁO
  OTP_FAIL_CRITICAL_RATE: 0.30,   // > 30% → NGHIÊM TRỌNG
  TOPUP_ERROR_CRITICAL: 3,        // ≥ 1 giao dịch nạp lỗi → CẢNH BÁO; ≥ 3 → NGHIÊM TRỌNG
  BACKUP_MAX_AGE_HOURS: 26,       // sao lưu cũ hơn 26 giờ → NGHIÊM TRỌNG
  GATEWAY_WINDOW_SECONDS: 90,     // khớp SMS_GATEWAY_ONLINE_WINDOW_SECONDS mặc định của backend
});

const DISCORD_WEBHOOK_HOSTS = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'];
const SEVERITY_LABEL = { CRITICAL: 'NGHIÊM TRỌNG', WARNING: 'CẢNH BÁO' };
const COLOR = { OK: 0x2ecc71, WARNING: 0xf1c40f, CRITICAL: 0xe74c3c };
const NA = 'Chưa có dữ liệu';
const MAX_FIELDS_ANOMALY = 5;

export class ReportError extends Error {}

// ---------- Discord webhook: cùng luật với apps/backend/src/config/business-discord-config.ts (bản sao, không import) ----------
export function isDiscordWebhook(raw) {
  if (typeof raw !== 'string' || raw.length < 40 || raw.length > 220) return false;
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      DISCORD_WEBHOOK_HOSTS.includes(url.hostname) &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      /^\/api\/(?:v\d+\/)?webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

// ---------- Tiện ích ----------
export function median(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/** YYYY-MM-DD theo giờ Việt Nam (UTC+7, không có giờ mùa hè). */
export function vnDay(date) {
  return new Date(date + 7 * 3600_000).toISOString().slice(0, 10);
}

/** "HH:mm dd/mm" theo giờ Việt Nam. */
export function vnTime(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return NA;
  const s = new Date(ms + 7 * 3600_000).toISOString(); // YYYY-MM-DDTHH:mm...
  return `${s.slice(11, 16)} ${s.slice(8, 10)}/${s.slice(5, 7)}`;
}

export function fmtInt(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
export const fmtVnd = (n) => `${fmtInt(n)} đ`;
export const fmtPct = (r) => `${(r * 100).toFixed(1).replace('.', ',')}%`;

// ---------- Luật bất thường (SỐ LIỆU ĐÃ TÍNH SẴN; không dùng AI) ----------
// days: 8 ngày, phần tử cuối là hôm nay; 7 ngày trước đó là nền so sánh.
export function evaluate(data, nowMs) {
  const T = THRESHOLDS;
  const days = data.daily;
  const today = days[days.length - 1];
  const prior = days.slice(0, -1);
  const yesterday = prior[prior.length - 1];
  const anomalies = [];
  const add = (code, severity, text) => anomalies.push({ code, severity, text });

  // Đơn giảm so với trung vị 7 ngày.
  const baseOrders = median(prior.map((d) => d.orders));
  if (baseOrders !== null && baseOrders >= T.ORDER_DROP_MIN_BASELINE && today.orders < baseOrders * T.ORDER_DROP_RATIO) {
    add(
      'ORDERS_DROP',
      today.orders === 0 ? 'CRITICAL' : 'WARNING',
      `Đơn hôm nay ${fmtInt(today.orders)}, trung vị 7 ngày ${fmtInt(baseOrders)} (giảm ${fmtPct(1 - today.orders / baseOrders)})`,
    );
  }

  // Tỉ lệ huỷ tăng gấp đôi so với trung vị 7 ngày.
  const baseRate = median(prior.filter((d) => d.orders > 0).map((d) => d.cancelled / d.orders));
  if (today.orders > 0 && baseRate !== null && today.cancelled >= T.CANCEL_MIN_COUNT) {
    const rate = today.cancelled / today.orders;
    if (rate >= baseRate * T.CANCEL_RATIO) {
      add('CANCEL_SPIKE', 'WARNING', `Tỉ lệ huỷ ${fmtPct(rate)} (${today.cancelled}/${today.orders} đơn), trung vị 7 ngày ${fmtPct(baseRate)}`);
    }
  }

  // OTP lỗi.
  if (today.otp_total >= T.OTP_MIN_TOTAL) {
    const rate = today.otp_failed / today.otp_total;
    if (rate > T.OTP_FAIL_RATE) {
      add(
        'OTP_FAILURE',
        rate > T.OTP_FAIL_CRITICAL_RATE ? 'CRITICAL' : 'WARNING',
        `Tỉ lệ OTP lỗi ${fmtPct(rate)} (${today.otp_failed}/${today.otp_total} tin)`,
      );
    }
  }

  // Nạp tiền lỗi (giao dịch SePay cần admin xử lý).
  if (today.topup_error >= 1) {
    add('TOPUP_ERROR', today.topup_error >= T.TOPUP_ERROR_CRITICAL ? 'CRITICAL' : 'WARNING', `${today.topup_error} giao dịch nạp tiền cần admin xử lý`);
  }

  // Incident chưa đóng.
  const inc = data.open_incidents;
  if (inc && inc.total > 0) {
    add('INCIDENT_OPEN', inc.critical > 0 ? 'CRITICAL' : 'WARNING', `${inc.total} incident chưa đóng (nghiêm trọng: ${inc.critical})`);
  }

  // SMS Gateway: không thiết bị nào sẵn sàng → không gửi được OTP.
  if (data.gateway_ready === 0) {
    add('GATEWAY_OFFLINE', 'CRITICAL', 'Không có SMS Gateway nào sẵn sàng gửi OTP');
  }

  // Sao lưu: thiếu, thất bại hoặc quá cũ.
  const b = data.backup;
  if (!b) {
    add('BACKUP_MISSING', 'CRITICAL', 'Chưa có báo cáo sao lưu nào');
  } else if (!b.ok) {
    add('BACKUP_FAILED', 'CRITICAL', `Sao lưu gần nhất thất bại${b.detail_code ? ` (mã ${b.detail_code})` : ''}`);
  } else {
    const ageH = (nowMs - Date.parse(b.finished_at)) / 3600_000;
    if (ageH > T.BACKUP_MAX_AGE_HOURS) {
      add('BACKUP_STALE', 'CRITICAL', `Sao lưu gần nhất cách đây ${Math.floor(ageH)} giờ (quá ${T.BACKUP_MAX_AGE_HOURS} giờ)`);
    }
  }

  anomalies.sort((x, y) => (x.severity === 'CRITICAL' ? 0 : 1) - (y.severity === 'CRITICAL' ? 0 : 1));
  const level = anomalies.some((a) => a.severity === 'CRITICAL') ? 'CRITICAL' : anomalies.length ? 'WARNING' : 'OK';
  return {
    level,
    anomalies,
    baseline: { orders: baseOrders, cancel_rate: baseRate },
    yesterday,
  };
}

// ---------- Tin Discord ----------
export function buildPayload({ data, evaluation, ai, nowMs }) {
  const t = data.daily[data.daily.length - 1];
  const inc = data.open_incidents;
  const show = (x, f) => (x === null || x === undefined ? NA : f(x));
  const [y, m, d] = data.today.split('-');
  const cancelRate = t.orders > 0 ? fmtPct(t.cancelled / t.orders) : fmtPct(0);
  const otpRate = t.otp_total > 0 ? fmtPct(t.otp_failed / t.otp_total) : 'không có tin';
  const backupText = data.backup
    ? `${data.backup.ok ? 'OK' : 'THẤT BẠI'} ${vnTime(data.backup.finished_at)}`
    : NA;
  const deployText = data.deploy
    ? `${data.deploy.component} ${data.deploy.to_version} ${data.deploy.status} ${vnTime(data.deploy.started_at)}`
    : NA;
  const wd = data.withdrawals_pending;

  const lines = [
    `Đơn: ${fmtInt(t.orders)} · chờ xác nhận ${t.pending} · đang chuẩn bị ${t.preparing} · hoàn tất ${t.completed} · huỷ ${t.cancelled} (${cancelRate}) · không hoàn tất ${t.not_completed}`,
    `Doanh thu (đơn hoàn tất): ${fmtVnd(t.revenue_vnd)} · hoa hồng: ${fmtVnd(t.commission_vnd)} · nạp tiền: ${fmtInt(t.topup_count)} lượt, ${fmtVnd(t.topup_vnd)} · tiền chờ rút: ${show(wd, (w) => `${fmtInt(w.count)} yêu cầu, ${fmtVnd(w.amount_vnd)}`)}`,
    `Hoạt động: ${show(data.active_shops, fmtInt)} quán · ${show(data.active_shippers, fmtInt)} shipper · đơn mới ${t.orders} · tài khoản mới ${t.new_users} · nạp lỗi cần admin ${t.topup_error}`,
    `Vận hành: incident mở ${show(inc, (i) => `${i.total} (nghiêm trọng ${i.critical})`)} · SMS Gateway online ${show(data.gateway_ready, (g) => String(g))} · OTP lỗi ${otpRate}`,
    `Sao lưu: ${backupText} · Deploy gần nhất: ${deployText}`,
  ];

  const fields = [];
  if (evaluation.anomalies.length > 0) {
    const shown = evaluation.anomalies.slice(0, MAX_FIELDS_ANOMALY);
    const more = evaluation.anomalies.length - shown.length;
    const body = shown.map((a) => `• [${SEVERITY_LABEL[a.severity]}] ${a.text}`).join('\n') + (more > 0 ? `\n… và ${more} mục khác` : '');
    fields.push({ name: 'Cần chú ý', value: body.slice(0, 1000), inline: false });
    const aiText = ai && ai.text ? ai.text : `không có (${ai ? ai.reason : 'AI tắt'})`;
    fields.push({ name: 'Nhận xét AI', value: aiText.slice(0, 1000), inline: false });
  }

  const embed = {
    title: `Báo cáo vận hành ${d}/${m}/${y}`,
    description: lines.join('\n'),
    color: COLOR[evaluation.level],
    fields,
    footer: { text: 'Số liệu do SQL tính; AI chỉ viết nhận xét. Ngày theo giờ Việt Nam.' },
    timestamp: new Date(nowMs).toISOString(),
  };
  // allowed_mentions rỗng: tin không bao giờ ping ai.
  return { allowed_mentions: { parse: [] }, embeds: [embed] };
}

// ---------- AI: đầu vào chỉ có số tổng hợp và nhãn bất thường (không tên, SĐT, địa chỉ, id, token, nội dung chat) ----------
export function buildAiInput(data, evaluation) {
  const pick = (d) => ({
    don: d.orders,
    cho_xac_nhan: d.pending,
    dang_chuan_bi: d.preparing,
    hoan_tat: d.completed,
    huy: d.cancelled,
    khong_hoan_tat: d.not_completed,
    doanh_thu_vnd: d.revenue_vnd,
    hoa_hong_vnd: d.commission_vnd,
    luot_nap: d.topup_count,
    tien_nap_vnd: d.topup_vnd,
    nap_loi: d.topup_error,
    otp_tin: d.otp_total,
    otp_loi: d.otp_failed,
    tai_khoan_moi: d.new_users,
  });
  const today = data.daily[data.daily.length - 1];
  return {
    ngay: data.today,
    hom_nay: pick(today),
    hom_qua: pick(evaluation.yesterday),
    trung_vi_7_ngay: { don: evaluation.baseline.orders, ti_le_huy: evaluation.baseline.cancel_rate },
    tong_hop: {
      quan_hoat_dong: data.active_shops,
      shipper_hoat_dong: data.active_shippers,
      incident_mo: data.open_incidents,
      gateway_san_sang: data.gateway_ready,
      rut_cho_duyet: data.withdrawals_pending,
    },
    bat_thuong: evaluation.anomalies.map((a) => ({ muc: SEVERITY_LABEL[a.severity], noi_dung: a.text })),
  };
}

const AI_SYSTEM = [
  'Bạn là trợ lý vận hành của nền tảng 11Ship. Viết nhận xét tiếng Việt ngắn gọn cho báo cáo cuối ngày.',
  'Quy tắc bắt buộc:',
  '- Chỉ nêu điều có trong JSON người dùng gửi. Không suy diễn nguyên nhân, không thêm sự kiện, không bịa số.',
  '- Không nêu tên, số điện thoại, địa chỉ hay mã định danh.',
  '- SMS Gateway là cổng gửi SMS (OTP), KHÔNG phải cổng thanh toán. Không gắn nó với nạp tiền hay thanh toán.',
  '- Không khuyên "kiểm tra luồng đặt đơn" khi trung vị 7 ngày bằng 0 đơn hoặc không có số liệu nền.',
  '- Nếu mọi chỉ số đều bình thường, chỉ trả lời đúng một câu.',
  '- Tối đa 4 dòng. Không mở đầu, không kết luận dài.',
  'Thứ tự khi có bất thường: (1) điều gì đang xảy ra theo số liệu; (2) so với hôm qua và trung vị 7 ngày; (3) việc nên làm ngay, chỉ dựa trên mục trong "bat_thuong".',
].join('\n');

/** Mã ngắn từ API (stop_reason, type khối) để đưa vào lý do: chỉ chữ thường và gạch dưới, tối đa 40 ký tự. */
export function safeToken(value) {
  if (typeof value !== 'string') return 'unknown';
  const clean = value.replace(/[^a-z_]/g, '').slice(0, 40);
  return clean || 'unknown';
}

export function aiErrorReason(status) {
  if (status === 401 || status === 403) return 'khóa API bị từ chối';
  if (status === 402) return 'hết số dư';
  if (status === 429) return 'vượt hạn mức hoặc quá tải';
  return `HTTP ${status}`;
}

/** Trả { text, reason }. Không bao giờ ném lỗi: mọi lỗi thành lý do ngắn để báo cáo vẫn được gửi. */
export async function requestAiComment({ enabled, apiKey, input, fetchImpl }) {
  if (!enabled) return { text: null, reason: 'AI tắt' };
  if (!apiKey) return { text: null, reason: 'chưa có khóa API' };
  let res;
  try {
    res = await fetchImpl(AI_URL, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: AI_MAX_TOKENS,
        // Haiku 5.5 bật suy luận mặc định: khi tắt, toàn bộ ngân sách token dành cho câu trả lời.
        thinking: { type: 'disabled' },
        system: AI_SYSTEM,
        messages: [{ role: 'user', content: `Số liệu (JSON):\n${JSON.stringify(input)}` }],
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { text: null, reason: timeout ? 'quá 20 giây' : 'lỗi kết nối' };
  }
  if (!res.ok) return { text: null, reason: aiErrorReason(res.status) };
  try {
    const body = await res.json();
    const blocks = Array.isArray(body.content) ? body.content : [];
    const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n').trim();
    if (!text) {
      // Chỉ ghi stop_reason và loại khối, KHÔNG ghi nội dung (có thể là suy luận hoặc dữ liệu nhạy cảm).
      const stop = safeToken(body.stop_reason);
      const types = blocks.map((b) => safeToken(b && b.type)).join(',') || 'none';
      return { text: null, reason: `phản hồi rỗng (stop=${stop}, blocks=${types})` };
    }
    return { text: text.slice(0, 900), reason: null };
  } catch {
    return { text: null, reason: 'phản hồi không đọc được' };
  }
}

// ---------- Discord ----------
export async function postDiscord({ fetchImpl, webhookUrl, payload }) {
  let res;
  try {
    res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
    });
  } catch (err) {
    // Không đưa URL hay thông điệp gốc (có thể chứa URL) vào lỗi.
    throw new ReportError('Không gửi được tới Discord (lỗi kết nối hoặc quá thời gian)');
  }
  if (!res.ok) throw new ReportError(`Discord từ chối tin (HTTP ${res.status})`);
}

// ---------- Cơ sở dữ liệu ----------
/** Chuỗi kết nối postgres → biến môi trường cho psql (mật khẩu đi qua env, KHÔNG qua dòng lệnh). */
export function parseDbUrl(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ReportError('Chuỗi kết nối DB không hợp lệ');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw new ReportError('Chuỗi kết nối DB phải bắt đầu bằng postgresql://');
  const env = {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
  };
  if (!env.PGHOST || !env.PGUSER || !env.PGDATABASE) throw new ReportError('Chuỗi kết nối DB thiếu host, user hoặc tên database');
  const sslmode = url.searchParams.get('sslmode');
  const sslroot = url.searchParams.get('sslrootcert');
  if (sslmode) env.PGSSLMODE = sslmode;
  if (sslroot) env.PGSSLROOTCERT = sslroot;
  return env;
}

export function runReportSql({ psql = 'psql', dbEnv, day, gatewayWindowSeconds = THRESHOLDS.GATEWAY_WINDOW_SECONDS, sqlFile = SQL_FILE }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ReportError('Ngày báo cáo không hợp lệ');
  const args = [
    '-X', '-q', '-t', '-A',
    '-v', 'ON_ERROR_STOP=1',
    '-v', `report_day=${day}`,
    '-v', `gateway_window_s=${gatewayWindowSeconds}`,
    '-f', sqlFile,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      psql,
      args,
      { env: { ...process.env, ...dbEnv, PGCONNECT_TIMEOUT: '10' }, timeout: DB_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        // stderr của psql không đưa ra: có thể chứa chi tiết kết nối.
        if (err) return reject(new ReportError(`Truy vấn báo cáo thất bại${err.code ? ` (mã ${err.code})` : ''}`));
        try {
          const line = String(stdout).trim().split('\n').filter(Boolean).pop();
          resolve(JSON.parse(line));
        } catch {
          reject(new ReportError('Kết quả báo cáo không đọc được'));
        }
      },
    );
  });
}

// ---------- Trạng thái, khóa, bí mật ----------
export function readState(file) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export function writeState(file, state) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, file);
}

/** Trả hàm giải phóng khóa, hoặc null nếu đang có tiến trình khác giữ khóa (khóa cũ hơn 1 giờ được coi là treo). */
export function acquireLock(file, nowMs) {
  try {
    const fd = openSync(file, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return () => {
      try {
        unlinkSync(file);
      } catch {
        // đã mất: không sao
      }
    };
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (nowMs - statSync(file).mtimeMs > LOCK_STALE_MS) {
      unlinkSync(file);
      return acquireLock(file, nowMs);
    }
    return null;
  }
}

function readSecret(env, name, { optional = false } = {}) {
  const path = env[name];
  if (!path) {
    if (optional) return null;
    throw new ReportError(`Thiếu ${name}`);
  }
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (!value && !optional) throw new ReportError(`File của ${name} rỗng`);
    return value || null;
  } catch (err) {
    if (optional) return null;
    if (err instanceof ReportError) throw err;
    throw new ReportError(`Không đọc được file của ${name}`);
  }
}

function loadSample() {
  return JSON.parse(readFileSync(SAMPLE_FILE, 'utf8'));
}

const USAGE = 'Cách dùng: node ops/report/report.mjs [--dry-run] [--sample]\n';

export function parseArgs(argv) {
  const out = { dryRun: false, sample: false, help: false };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--sample') out.sample = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new ReportError(`Tham số không hợp lệ. ${USAGE}`);
  }
  // Dữ liệu mẫu không bao giờ được gửi lên Discord: --sample chỉ đi cùng --dry-run.
  if (out.sample && !out.dryRun) throw new ReportError(`--sample chỉ dùng cùng --dry-run. ${USAGE}`);
  return out;
}

// ---------- Luồng chính ----------
/** Trả mã thoát. deps (tùy chọn, dùng cho test): fetch, runSql, now, log, out. */
export async function main(argv, env = process.env, deps = {}) {
  const log = deps.log ?? ((m) => console.log(`${new Date().toISOString()} ${m}`));
  const out = deps.out ?? ((s) => process.stdout.write(s));
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const args = parseArgs(argv);
  if (args.help) {
    out(USAGE);
    return 0;
  }

  const now = deps.now ?? Date.now();
  const stateDir = env.REPORT_STATE_DIR || env.STATE_DIRECTORY || null;
  const stateFile = stateDir ? join(stateDir, 'report-state.json') : null;
  const lockFile = stateDir ? join(stateDir, 'report.lock') : null;
  const today = vnDay(now);

  let releaseLock = null;
  if (!args.dryRun) {
    if (!stateDir) throw new ReportError('Thiếu REPORT_STATE_DIR (systemd StateDirectory)');
    if (readState(stateFile).sent_day === today) {
      log(`Báo cáo ngày ${today} đã gửi trước đó; bỏ qua. (Muốn gửi lại: xóa report-state.json)`);
      return 0;
    }
    releaseLock = acquireLock(lockFile, now);
    if (!releaseLock) {
      log('Một tiến trình báo cáo khác đang chạy; thoát (75).');
      return 75;
    }
  }

  try {
    let webhookUrl = null;
    if (!args.dryRun) {
      webhookUrl = readSecret(env, 'REPORT_DISCORD_WEBHOOK_FILE');
      if (!isDiscordWebhook(webhookUrl)) throw new ReportError('Webhook Discord của báo cáo không hợp lệ (REPORT_DISCORD_WEBHOOK_FILE)');
    }

    // Dữ liệu: mẫu (--sample, hoặc --dry-run chưa có DB), hoặc SQL chỉ đọc.
    const useSample = args.sample || (args.dryRun && !env.REPORT_DB_URL_FILE && !deps.runSql);
    let data;
    if (useSample) {
      data = loadSample();
    } else {
      const runSql = deps.runSql ?? ((day) => runReportSql({
        psql: env.REPORT_PSQL || 'psql',
        dbEnv: parseDbUrl(readSecret(env, 'REPORT_DB_URL_FILE')),
        day,
      }));
      data = await runSql(today);
    }
    // Ngày báo cáo: của dữ liệu mẫu khi dùng mẫu, còn lại là hôm nay.
    const day = useSample ? data.today : today;
    const clock = useSample ? Date.parse(data.generated_at) : now;

    const evaluation = evaluate(data, clock);

    let ai = null;
    if (evaluation.anomalies.length > 0) {
      if (args.dryRun) {
        ai = { text: null, reason: 'dry-run: không gọi AI' };
      } else {
        ai = await requestAiComment({
          enabled: env.REPORT_AI_ENABLED === 'true',
          apiKey: env.REPORT_AI_ENABLED === 'true' ? readSecret(env, 'REPORT_ANTHROPIC_KEY_FILE', { optional: true }) : null,
          input: buildAiInput(data, evaluation),
          fetchImpl,
        });
      }
    }

    const payload = buildPayload({ data: { ...data, today: day }, evaluation, ai, nowMs: clock });

    if (args.dryRun) {
      out(
        JSON.stringify(
          {
            ngay: day,
            muc: evaluation.level,
            bat_thuong: evaluation.anomalies,
            dau_vao_ai: evaluation.anomalies.length > 0 ? buildAiInput(data, evaluation) : null,
            tin_discord: payload,
          },
          null,
          2,
        ) + '\n',
      );
      return 0;
    }

    await postDiscord({ fetchImpl, webhookUrl, payload });
    writeState(stateFile, { sent_day: day, level: evaluation.level, sent_at: new Date(now).toISOString() });
    log(`Đã gửi báo cáo ngày ${day} (mức ${evaluation.level}, ${evaluation.anomalies.length} bất thường).`);
    return 0;
  } finally {
    if (releaseLock) releaseLock();
  }
}

const isEntry = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      // Chỉ in thông điệp đã kiểm soát hoặc tên lỗi; không in thông điệp gốc có thể chứa đường dẫn/URL.
      const msg = err instanceof ReportError ? err.message : `lỗi không xác định (${err && (err.code || err.name)})`;
      console.error(`${new Date().toISOString()} LỖI báo cáo: ${msg}`);
      process.exitCode = 1;
    },
  );
}
