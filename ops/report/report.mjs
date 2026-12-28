#!/usr/bin/env node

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

export const THRESHOLDS = Object.freeze({
  ORDER_DROP_RATIO: 0.6,
  ORDER_DROP_MIN_BASELINE: 5,
  CANCEL_RATIO: 2,
  CANCEL_MIN_COUNT: 3,
  TOPUP_ERROR_CRITICAL: 3,
  GATEWAY_WINDOW_SECONDS: 90,
});

const DISCORD_WEBHOOK_HOSTS = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'];
const SEVERITY_LABEL = { CRITICAL: 'NGHIÊM TRỌNG', WARNING: 'CẢNH BÁO' };
const COLOR = { OK: 0x2ecc71, WARNING: 0xf1c40f, CRITICAL: 0xe74c3c };
const NA = 'Chưa có dữ liệu';
const MAX_FIELDS_ANOMALY = 5;

export class ReportError extends Error {}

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

export function median(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function vnDay(date) {
  return new Date(date + 7 * 3600_000).toISOString().slice(0, 10);
}

export function vnTime(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return NA;
  const s = new Date(ms + 7 * 3600_000).toISOString();
  return `${s.slice(11, 16)} ${s.slice(8, 10)}/${s.slice(5, 7)}`;
}

export function fmtInt(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
export const fmtVnd = (n) => `${fmtInt(n)} đ`;
export const fmtPct = (r) => `${(r * 100).toFixed(1).replace('.', ',')}%`;

const FOLD_FROM = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const FOLD_TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

export function foldVietnamese(input) {
  let out = '';
  for (const ch of String(input).toLowerCase()) {
    const at = FOLD_FROM.indexOf(ch);
    out += at >= 0 ? FOLD_TO[at] : ch;
  }
  return out.replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

export function findBannedItems(data) {
  const terms = Array.isArray(data.banned_terms) ? data.banned_terms.filter((t) => typeof t === 'string' && t !== '') : [];
  const items = Array.isArray(data.menu_items) ? data.menu_items : [];
  const hits = [];
  if (terms.length === 0) return hits;
  for (const item of items) {
    const text = foldVietnamese(`${item.name ?? ''} ${item.description ?? ''}`);
    const term = terms.find((t) => text.includes(t));
    if (term !== undefined) hits.push({ name: String(item.name ?? ''), term });
  }
  return hits;
}

export function evaluate(data) {
  const T = THRESHOLDS;
  const days = data.daily;
  const today = days[days.length - 1];
  const prior = days.slice(0, -1);
  const yesterday = prior[prior.length - 1];
  const anomalies = [];
  const add = (code, severity, text) => anomalies.push({ code, severity, text });

  const baseOrders = median(prior.map((d) => d.orders));
  if (baseOrders !== null && baseOrders >= T.ORDER_DROP_MIN_BASELINE && today.orders < baseOrders * T.ORDER_DROP_RATIO) {
    add(
      'ORDERS_DROP',
      today.orders === 0 ? 'CRITICAL' : 'WARNING',
      `Đơn hôm nay ${fmtInt(today.orders)}, trung vị 7 ngày ${fmtInt(baseOrders)} (giảm ${fmtPct(1 - today.orders / baseOrders)})`,
    );
  }

  const baseRate = median(prior.filter((d) => d.orders > 0).map((d) => d.cancelled / d.orders));
  if (today.orders > 0 && baseRate !== null && today.cancelled >= T.CANCEL_MIN_COUNT) {
    const rate = today.cancelled / today.orders;
    if (rate >= baseRate * T.CANCEL_RATIO) {
      add('CANCEL_SPIKE', 'WARNING', `Tỉ lệ huỷ ${fmtPct(rate)} (${today.cancelled}/${today.orders} đơn), trung vị 7 ngày ${fmtPct(baseRate)}`);
    }
  }

  if (today.topup_error >= 1) {
    add('TOPUP_ERROR', today.topup_error >= T.TOPUP_ERROR_CRITICAL ? 'CRITICAL' : 'WARNING', `${today.topup_error} giao dịch nạp tiền cần admin xử lý`);
  }

  const bannedHits = findBannedItems(data);
  if (bannedHits.length > 0) {
    const shown = bannedHits.slice(0, 3).map((h) => `"${h.name.slice(0, 40)}" (${h.term})`).join(', ');
    const more = bannedHits.length - 3;
    add('MENU_BANNED_TERM', 'WARNING', `${fmtInt(bannedHits.length)} món đang bán có từ cấm: ${shown}${more > 0 ? ` … và ${fmtInt(more)} món khác` : ''}`);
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

const LEVEL_EMOJI = { OK: '🟢', WARNING: '🟡', CRITICAL: '🔴' };
const has = (x) => x !== null && x !== undefined && !Number.isNaN(x);

export function buildPayload({ data, evaluation, ai, nowMs }) {
  const t = data.daily[data.daily.length - 1];
  const [y, m, d] = data.today.split('-');
  const line = (segments) => segments.filter(Boolean).join(' · ');
  const wd = data.withdrawals_pending;

  const lines = [
    line([
      has(t.orders) && `📦 Đơn: ${fmtInt(t.orders)} (huỷ ${fmtInt(t.cancelled)}, hoàn tất ${fmtInt(t.completed)})`,
    ]),
    line([
      has(t.revenue_vnd) && `💰 Doanh thu ${fmtVnd(t.revenue_vnd)}`,
      has(t.commission_vnd) && `Phí nền tảng ${fmtVnd(t.commission_vnd)}`,
    ]),
    line([
      has(t.topup_count) && `🏦 Nạp tiền ${fmtInt(t.topup_count)} lượt${has(t.topup_vnd) ? ` (${fmtVnd(t.topup_vnd)})` : ''}`,
      has(wd) && `Chờ hoàn ${fmtInt(wd.count)}`,
    ]),
    line([
      has(data.active_shops) && `🏪 ${fmtInt(data.active_shops)} quán`,
      has(data.active_shippers) && `🛵 ${fmtInt(data.active_shippers)} shipper`,
      has(t.new_users) && `👤 ${fmtInt(t.new_users)} tài khoản mới`,
    ]),
  ].filter(Boolean);

  const fields = [];
  if (evaluation.anomalies.length > 0) {
    const shown = evaluation.anomalies.slice(0, MAX_FIELDS_ANOMALY);
    const more = evaluation.anomalies.length - shown.length;
    const body = shown.map((a) => `• [${SEVERITY_LABEL[a.severity]}] ${a.text}`).join('\n') + (more > 0 ? `\n… và ${more} mục khác` : '');
    fields.push({ name: '⚠️ Cần chú ý', value: body.slice(0, 1000), inline: false });
    if (ai) {
      const aiText = ai.text ? ai.text : `không có (${ai.reason})`;
      fields.push({ name: '🤖 Nhận xét AI', value: aiText.slice(0, 1000), inline: false });
    }
  }

  const embed = {
    title: `${LEVEL_EMOJI[evaluation.level]} Báo cáo vận hành ${d}/${m}/${y}`,
    description: lines.join('\n'),
    color: COLOR[evaluation.level],
    fields,
    footer: { text: 'Số liệu do SQL tính. Ngày theo giờ Việt Nam.' },
    timestamp: new Date(nowMs).toISOString(),
  };
  return { allowed_mentions: { parse: [] }, embeds: [embed] };
}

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
      rut_cho_duyet: data.withdrawals_pending,
    },
    bat_thuong: evaluation.anomalies.map((a) => ({ muc: SEVERITY_LABEL[a.severity], noi_dung: a.text })),
  };
}

const AI_SYSTEM = [
  'Bạn là trợ lý kinh doanh của nền tảng 11Ship. Viết nhận xét tiếng Việt ngắn gọn cho báo cáo cuối ngày.',
  'Quy tắc bắt buộc:',
  '- Chỉ nêu điều có trong JSON người dùng gửi. Không suy diễn nguyên nhân, không thêm sự kiện, không bịa số.',
  '- Chỉ nói về kinh doanh (đơn, doanh thu, phí nền tảng, nạp và yêu cầu hoàn, quán, shipper, tài khoản mới). Không nói về hệ thống, máy chủ, OTP hay sao lưu.',
  '- Không nêu tên, số điện thoại, địa chỉ hay mã định danh.',
  '- Không khuyên "kiểm tra luồng đặt đơn" khi trung vị 7 ngày bằng 0 đơn hoặc không có số liệu nền.',
  '- Nếu mọi chỉ số đều bình thường, chỉ trả lời đúng một câu.',
  '- Tối đa 4 dòng. Không mở đầu, không kết luận dài.',
  'Thứ tự khi có bất thường: (1) điều gì đang xảy ra theo số liệu; (2) so với hôm qua và trung vị 7 ngày; (3) việc nên làm ngay, chỉ dựa trên mục trong "bat_thuong".',
].join('\n');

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
      const stop = safeToken(body.stop_reason);
      const types = blocks.map((b) => safeToken(b && b.type)).join(',') || 'none';
      return { text: null, reason: `phản hồi rỗng (stop=${stop}, blocks=${types})` };
    }
    return { text: text.slice(0, 900), reason: null };
  } catch {
    return { text: null, reason: 'phản hồi không đọc được' };
  }
}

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
    throw new ReportError('Không gửi được tới Discord (lỗi kết nối hoặc quá thời gian)');
  }
  if (!res.ok) throw new ReportError(`Discord từ chối tin (HTTP ${res.status})`);
}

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

export function acquireLock(file, nowMs) {
  try {
    const fd = openSync(file, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return () => {
      try {
        unlinkSync(file);
      } catch {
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
  if (out.sample && !out.dryRun) throw new ReportError(`--sample chỉ dùng cùng --dry-run. ${USAGE}`);
  return out;
}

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
    const day = useSample ? data.today : today;
    const clock = useSample ? Date.parse(data.generated_at) : now;

    const evaluation = evaluate(data);

    const aiOn = env.REPORT_AI_ENABLED === 'true';
    let ai = null;
    if (aiOn && evaluation.anomalies.length > 0) {
      if (args.dryRun) {
        ai = { text: null, reason: 'dry-run: không gọi AI' };
      } else {
        ai = await requestAiComment({
          enabled: true,
          apiKey: readSecret(env, 'REPORT_ANTHROPIC_KEY_FILE', { optional: true }),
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
      const msg = err instanceof ReportError ? err.message : `lỗi không xác định (${err && (err.code || err.name)})`;
      console.error(`${new Date().toISOString()} LỖI báo cáo: ${msg}`);
      process.exitCode = 1;
    },
  );
}
