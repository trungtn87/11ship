import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AI_URL,
  ReportError,
  SAMPLE_FILE,
  SQL_FILE,
  acquireLock,
  buildAiInput,
  buildPayload,
  evaluate,
  fmtPct,
  isDiscordWebhook,
  main,
  median,
  parseDbUrl,
  requestAiComment,
  safeToken,
  vnDay,
  vnTime,
} from '../../ops/report/report.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz-ABCDE';
const NOW = Date.parse('2026-11-30T15:00:00Z');

const sample = () => JSON.parse(readFileSync(SAMPLE_FILE, 'utf8'));

function cleanData() {
  const day = (d) => ({
    day: d, orders: 44, pending: 0, preparing: 0, completed: 42, cancelled: 2, not_completed: 0,
    revenue_vnd: 7980000, commission_vnd: 1050000, topup_count: 5, topup_vnd: 2500000, topup_error: 0,
    otp_total: 30, otp_failed: 1, new_users: 7,
  });
  const days = Array.from({ length: 8 }, (_, i) => day(`2026-11-${String(23 + i).padStart(2, '0')}`));
  return {
    today: '2026-11-30',
    generated_at: '2026-11-30T22:00:00+07:00',
    daily: days,
    active_shops: 12,
    active_shippers: 6,
    open_incidents: { total: 0, critical: 0 },
    gateway_ready: 2,
    backup: { ok: true, finished_at: '2026-11-30T03:00:00+07:00', detail_code: null },
    deploy: null,
    withdrawals_pending: { count: 0, amount_vnd: 0 },
  };
}

function withToday(data, patch) {
  const daily = data.daily.slice();
  daily[daily.length - 1] = { ...daily[daily.length - 1], ...patch };
  return { ...data, daily };
}

const codes = (ev) => ev.anomalies.map((a) => a.code);

describe('median and time helpers', () => {
  it('median of odd, even, empty and non-numeric input', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    assert.equal(median([]), null);
    assert.equal(median([null, undefined, 5]), 5);
  });

  it('vnDay uses Vietnam calendar (UTC+7): 16:59Z is still the same day, 17:00Z is the next day', () => {
    assert.equal(vnDay(Date.parse('2026-11-30T16:59:59Z')), '2026-11-30');
    assert.equal(vnDay(Date.parse('2026-11-30T17:00:00Z')), '2026-12-01');
  });

  it('vnTime prints HH:mm dd/mm in Vietnam time and a placeholder for bad input', () => {
    assert.equal(vnTime('2026-11-30T03:00:41+07:00'), '03:00 30/11');
    assert.equal(vnTime('not-a-date'), 'Chưa có dữ liệu');
    assert.equal(fmtPct(0.4), '40,0%');
  });
});

describe('abnormal-day rules (hard thresholds, no AI)', () => {
  it('clean data has no anomaly and level OK', () => {
    const ev = evaluate(cleanData());
    assert.deepEqual(codes(ev), []);
    assert.equal(ev.level, 'OK');
  });

  it('flags visible dishes containing a banned term, accent-insensitive; no terms or no hits is clean', () => {
    const base = cleanData();
    const items = [{ name: 'Cơm gà', description: null }, { name: 'Bánh Đặc Biệt', description: 'có THUỐC lắc' }];
    assert.deepEqual(codes(evaluate({ ...base, banned_terms: [], menu_items: items })), []);
    assert.deepEqual(codes(evaluate({ ...base, banned_terms: ['ma tuy'], menu_items: items })), []);
    const ev = evaluate({ ...base, banned_terms: ['thuoc lac'], menu_items: items });
    const hit = ev.anomalies.find((a) => a.code === 'MENU_BANNED_TERM');
    assert.equal(hit.severity, 'WARNING');
    assert.match(hit.text, /1 món.*Bánh Đặc Biệt/);
  });

  it('orders more than 40% below the 7-day median is WARNING; zero orders is CRITICAL', () => {
    const warn = evaluate(withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 }));
    assert.equal(warn.anomalies.find((a) => a.code === 'ORDERS_DROP').severity, 'WARNING');
    const crit = evaluate(withToday(cleanData(), { orders: 0, completed: 0, cancelled: 0 }));
    assert.equal(crit.anomalies.find((a) => a.code === 'ORDERS_DROP').severity, 'CRITICAL');
  });

  it('a drop of less than 40% is not flagged; a small baseline is never compared', () => {
    assert.ok(!codes(evaluate(withToday(cleanData(), { orders: 27, completed: 27, cancelled: 0 }))).includes('ORDERS_DROP'));
    const tiny = cleanData();
    tiny.daily = tiny.daily.map((d) => ({ ...d, orders: 3, completed: 2, cancelled: 1 }));
    tiny.daily[7] = { ...tiny.daily[7], orders: 0, completed: 0, cancelled: 0 };
    assert.ok(!codes(evaluate(tiny)).includes('ORDERS_DROP'));
  });

  it('cancellation rate at least double the 7-day median (with ≥3 cancels) is WARNING', () => {
    const ev = evaluate(withToday(cleanData(), { orders: 20, completed: 15, cancelled: 5, not_completed: 0 }));
    assert.ok(codes(ev).includes('CANCEL_SPIKE'));
  });

  it('two cancels only, even at a high rate, does not trigger the spike rule', () => {
    const ev = evaluate(withToday(cleanData(), { orders: 6, completed: 4, cancelled: 2 }));
    assert.ok(!codes(ev).includes('CANCEL_SPIKE'));
  });

  it('top-up errors: 1 is WARNING, 3 or more is CRITICAL', () => {
    const one = evaluate(withToday(cleanData(), { topup_error: 1 }));
    assert.equal(one.anomalies.find((a) => a.code === 'TOPUP_ERROR').severity, 'WARNING');
    const three = evaluate(withToday(cleanData(), { topup_error: 3 }));
    assert.equal(three.anomalies.find((a) => a.code === 'TOPUP_ERROR').severity, 'CRITICAL');
  });

  it('system signals are NOT business rules: open incident, offline gateway, failed or missing backup, OTP failures never flag', () => {
    const noisy = {
      ...cleanData(),
      open_incidents: { total: 3, critical: 2 },
      gateway_ready: 0,
      backup: { ok: false, finished_at: '2026-11-20T03:00:00+07:00', detail_code: 'DRIVE_QUOTA' },
      deploy: { component: 'BACKEND', to_version: '1.4.2', status: 'FAILED', started_at: '2026-11-30T10:00:00+07:00', health_result: 'FAILED' },
      daily: cleanData().daily.map((d, i, all) => (i === all.length - 1 ? { ...d, otp_total: 40, otp_failed: 30 } : d)),
    };
    assert.deepEqual(codes(evaluate(noisy)), []);
    assert.equal(evaluate(noisy).level, 'OK');
  });

  it('level is CRITICAL when any business anomaly is CRITICAL, and CRITICAL items come first', () => {
    const ev = evaluate(withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0, topup_error: 3 }));
    assert.equal(ev.level, 'CRITICAL');
    const severities = ev.anomalies.map((a) => a.severity);
    const firstWarning = severities.indexOf('WARNING');
    assert.ok(firstWarning > 0, 'at least one CRITICAL before the first WARNING');
    assert.ok(severities.slice(0, firstWarning).every((s) => s === 'CRITICAL'));
    assert.ok(severities.slice(firstWarning).every((s) => s === 'WARNING'));
  });
});

describe('Discord payload format (business layout)', () => {
  const build = (data, ai = null) => buildPayload({ data, evaluation: evaluate(data), ai, nowMs: NOW });

  it('normal day: green border, 🟢 title, four business lines, no fields, no mentions', () => {
    const payload = build(cleanData());
    const [embed] = payload.embeds;
    assert.deepEqual(payload.allowed_mentions, { parse: [] });
    assert.equal(payload.embeds.length, 1);
    assert.equal(embed.color, 0x2ecc71);
    assert.equal(embed.title, '🟢 Báo cáo vận hành 30/11/2026');
    assert.deepEqual(embed.fields, []);
    assert.deepEqual(embed.description.split('\n'), [
      '📦 Đơn: 44 (huỷ 2, hoàn tất 42)',
      '💰 Doanh thu 7.980.000 đ · Phí nền tảng 1.050.000 đ',
      '🏦 Nạp tiền 5 lượt (2.500.000 đ) · Chờ hoàn 0',
      '🏪 12 quán · 🛵 6 shipper · 👤 7 tài khoản mới',
    ]);
  });

  it('no system or ops wording appears in the business message', () => {
    const text = build(cleanData()).embeds[0].description;
    for (const word of ['OTP', 'Gateway', 'incident', 'Sao lưu', 'Deploy', 'Chưa có dữ liệu']) {
      assert.ok(!text.includes(word), `message must not contain ${word}`);
    }
  });

  it('warnings: yellow border, 🟡 title, "⚠️ Cần chú ý" lists the rule, and the AI field appears only when AI ran', () => {
    const data = withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 });
    const withAi = build(data, { text: 'Đơn giảm.', reason: null }).embeds[0];
    assert.equal(withAi.color, 0xf1c40f);
    assert.match(withAi.title, /^🟡 /);
    assert.match(withAi.fields.find((f) => f.name === '⚠️ Cần chú ý').value, /\[CẢNH BÁO\] Đơn hôm nay 25/);
    assert.equal(withAi.fields.find((f) => f.name === '🤖 Nhận xét AI').value, 'Đơn giảm.');
    const noAi = build(data, null).embeds[0];
    assert.equal(noAi.fields.length, 1);
    assert.ok(!noAi.fields.some((f) => f.name === '🤖 Nhận xét AI'));
  });

  it('AI failure shows "không có (lý do)" in the AI field', () => {
    const data = withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 });
    const embed = build(data, { text: null, reason: 'quá 20 giây' }).embeds[0];
    assert.equal(embed.fields.find((f) => f.name === '🤖 Nhận xét AI').value, 'không có (quá 20 giây)');
  });

  it('a critical business rule gives a red border and 🔴 title', () => {
    const embed = build(withToday(cleanData(), { orders: 0, completed: 0, cancelled: 0 })).embeds[0];
    assert.equal(embed.color, 0xe74c3c);
    assert.match(embed.title, /^🔴 /);
  });

  it('shows at most five anomalies and says how many more there are', () => {
    const data = cleanData();
    const evaluation = {
      level: 'WARNING',
      anomalies: Array.from({ length: 7 }, (_, i) => ({ code: `X${i}`, severity: 'WARNING', text: `mục ${i}` })),
      baseline: {},
      yesterday: data.daily[6],
    };
    const payload = buildPayload({ data, evaluation, ai: null, nowMs: NOW });
    const attention = payload.embeds[0].fields.find((f) => f.name === '⚠️ Cần chú ý').value;
    assert.equal(attention.split('\n').filter((l) => l.startsWith('•')).length, 5);
    assert.match(attention, /… và 2 mục khác/);
  });

  it('hides lines and segments with no real data (no placeholder text)', () => {
    const data = { ...cleanData(), active_shops: null, active_shippers: null, withdrawals_pending: null };
    const lines = build(data).embeds[0].description.split('\n');
    assert.deepEqual(lines, [
      '📦 Đơn: 44 (huỷ 2, hoàn tất 42)',
      '💰 Doanh thu 7.980.000 đ · Phí nền tảng 1.050.000 đ',
      '🏦 Nạp tiền 5 lượt (2.500.000 đ)',
      '👤 7 tài khoản mới',
    ]);
  });

  it('the sample report renders as a yellow business message with the three business rules', () => {
    const data = sample();
    const embed = buildPayload({ data, evaluation: evaluate(data), ai: null, nowMs: NOW }).embeds[0];
    assert.equal(embed.color, 0xf1c40f);
    const attention = embed.fields.find((f) => f.name === '⚠️ Cần chú ý').value;
    for (const word of ['Đơn hôm nay', 'Tỉ lệ huỷ', 'giao dịch nạp tiền']) assert.ok(attention.includes(word), word);
    assert.equal(embed.description.split('\n').length, 4);
  });
});

describe('Discord webhook validation (same rule as business-discord-config)', () => {
  it('accepts a Discord webhook URL', () => {
    assert.equal(isDiscordWebhook(WEBHOOK), true);
  });

  it('rejects http, other hosts, query strings, credentials, ports, short tokens and non-strings', () => {
    assert.equal(isDiscordWebhook(WEBHOOK.replace('https:', 'http:')), false);
    assert.equal(isDiscordWebhook(WEBHOOK.replace('discord.com', 'example.com')), false);
    assert.equal(isDiscordWebhook(`${WEBHOOK}?wait=true`), false);
    assert.equal(isDiscordWebhook(WEBHOOK.replace('https://', 'https://user:pw@')), false);
    assert.equal(isDiscordWebhook(WEBHOOK.replace('discord.com', 'discord.com:8443')), false);
    assert.equal(isDiscordWebhook('https://discord.com/api/webhooks/123456789012345678/short'), false);
    assert.equal(isDiscordWebhook(undefined), false);
    assert.equal(isDiscordWebhook(42), false);
  });
});

describe('AI comment: disabled, failure and success paths (mock fetch)', () => {
  const input = buildAiInput(cleanData(), evaluate(withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 })));

  function fetchStub(respond) {
    const calls = [];
    const fn = async (url, init) => {
      calls.push({ url, init });
      return respond(url, init);
    };
    return { fn, calls };
  }

  it('AI disabled: no network call at all', async () => {
    const f = fetchStub(() => {
      throw new Error('must not be called');
    });
    const r = await requestAiComment({ enabled: false, apiKey: 'k', input, fetchImpl: f.fn });
    assert.equal(r.text, null);
    assert.equal(r.reason, 'AI tắt');
    assert.equal(f.calls.length, 0);
  });

  it('enabled but no key: no network call', async () => {
    const f = fetchStub(() => {
      throw new Error('must not be called');
    });
    const r = await requestAiComment({ enabled: true, apiKey: null, input, fetchImpl: f.fn });
    assert.equal(r.reason, 'chưa có khóa API');
    assert.equal(f.calls.length, 0);
  });

  it('success: calls the Messages API with claude-haiku-5-5, thinking disabled, max_tokens 800 and a timeout signal', async () => {
    const f = fetchStub(() => new Response(JSON.stringify({ content: [{ type: 'text', text: 'Đơn giảm mạnh.' }] }), { status: 200 }));
    const r = await requestAiComment({ enabled: true, apiKey: 'test-key', input, fetchImpl: f.fn });
    assert.equal(r.text, 'Đơn giảm mạnh.');
    assert.equal(f.calls[0].url, AI_URL);
    const body = JSON.parse(f.calls[0].init.body);
    assert.equal(body.model, 'claude-haiku-5-5');
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.equal(body.max_tokens, 800);
    assert.equal(f.calls[0].init.headers['x-api-key'], 'test-key');
    assert.ok(f.calls[0].init.signal, 'timeout signal set');
  });

  it('HTTP errors become short reasons, never throw', async () => {
    const cases = [
      [401, 'khóa API bị từ chối'],
      [402, 'hết số dư'],
      [429, 'vượt hạn mức hoặc quá tải'],
      [500, 'HTTP 500'],
    ];
    for (const [status, reason] of cases) {
      const f = fetchStub(() => new Response('{}', { status }));
      const r = await requestAiComment({ enabled: true, apiKey: 'k', input, fetchImpl: f.fn });
      assert.deepEqual(r, { text: null, reason });
    }
  });

  it('timeout and connection errors become reasons; an empty answer is a reason', async () => {
    const timeout = Object.assign(new Error('x'), { name: 'TimeoutError' });
    const r1 = await requestAiComment({ enabled: true, apiKey: 'k', input, fetchImpl: async () => { throw timeout; } });
    assert.equal(r1.reason, 'quá 20 giây');
    const r2 = await requestAiComment({ enabled: true, apiKey: 'k', input, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
    assert.equal(r2.reason, 'lỗi kết nối');
    const r3 = await requestAiComment({ enabled: true, apiKey: 'k', input, fetchImpl: async () => new Response('{"content":[]}', { status: 200 }) });
    assert.equal(r3.reason, 'phản hồi rỗng (stop=unknown, blocks=none)');
  });

  it('empty answer names stop_reason and block types, never the block content', async () => {
    const secret = 'SUY-LUAN-BI-MAT-12345';
    const body = { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: secret, signature: 'x' }] };
    const r = await requestAiComment({
      enabled: true,
      apiKey: 'k',
      input,
      fetchImpl: async () => new Response(JSON.stringify(body), { status: 200 }),
    });
    assert.deepEqual(r, { text: null, reason: 'phản hồi rỗng (stop=max_tokens, blocks=thinking)' });
    assert.ok(!r.reason.includes(secret), 'block content must not reach the reason');
  });

  it('safeToken keeps only short lowercase codes from API values', () => {
    assert.equal(safeToken('end_turn'), 'end_turn');
    assert.equal(safeToken('end_turn\n<b>'), 'end_turnb');
    assert.equal(safeToken(undefined), 'unknown');
    assert.equal(safeToken(42), 'unknown');
    assert.equal(safeToken('a'.repeat(100)).length, 40);
  });

  it('the AI input carries numbers and anomaly labels only: no names, phones, addresses, ids, tokens or chat', () => {
    const dirty = {
      ...cleanData(),
      customer_name: 'Nguyễn Văn Trùng Tên',
      phone: '0912345678',
      address_text: '12 Đường Thử, Quận 1',
      shop_id: '3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b',
      chat_message: 'nội dung chat riêng tư',
      api_token: 'SECRET-TOKEN-VALUE',
    };
    const ai = JSON.stringify(buildAiInput(dirty, evaluate(dirty)));
    for (const leak of ['Nguyễn', '0912345678', 'Đường Thử', '3f2a9c1e', 'chat riêng tư', 'SECRET-TOKEN']) {
      assert.ok(!ai.includes(leak), `AI input must not contain ${leak}`);
    }
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ai), 'no UUID in AI input');
    assert.ok(!/\b0\d{9,10}\b/.test(ai), 'no phone-like number in AI input');
  });

  it('the AI input has no system fields (OTP, incidents, gateway, backup, deploy)', () => {
    const ai = JSON.stringify(buildAiInput(cleanData(), evaluate(cleanData())));
    assert.ok(!/otp|incident|gateway|backup|deploy/i.test(ai), ai);
  });
});

describe('database connection string', () => {
  it('turns a postgresql URL into psql environment variables (password never on the command line)', () => {
    const env = parseDbUrl('postgresql://ship11_report:p%40ss@localhost:5432/ship11_staging?sslmode=verify-full&sslrootcert=/etc/ca.crt');
    assert.deepEqual(env, {
      PGHOST: 'localhost',
      PGPORT: '5432',
      PGUSER: 'ship11_report',
      PGPASSWORD: 'p@ss',
      PGDATABASE: 'ship11_staging',
      PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/etc/ca.crt',
    });
  });

  it('rejects other schemes and missing parts without echoing the value', () => {
    const bad = 'mysql://ship11_report:SECRETPW@localhost/ship11_staging';
    assert.throws(() => parseDbUrl(bad), (e) => e instanceof ReportError && !e.message.includes('SECRETPW'));
    assert.throws(() => parseDbUrl('postgresql://localhost/ship11_staging'), ReportError);
    assert.throws(() => parseDbUrl('not a url SECRETPW'), (e) => e instanceof ReportError && !e.message.includes('SECRETPW'));
  });
});

describe('run lock', () => {
  it('a second holder is refused while the first is held, and succeeds after release', () => {
    const dir = mkdtempSync(join(tmpdir(), 'report-lock-'));
    try {
      const file = join(dir, 'report.lock');
      const release = acquireLock(file, Date.now());
      assert.equal(typeof release, 'function');
      assert.equal(acquireLock(file, Date.now()), null);
      release();
      assert.equal(typeof acquireLock(file, Date.now()), 'function');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('report.sql is read-only and matches the reader role grants', () => {
  const sql = readFileSync(SQL_FILE, 'utf8');
  const grants = readFileSync(join(ROOT, 'ops', 'report', '01-report-reader.sql'), 'utf8');

  it('runs inside BEGIN READ ONLY with a statement timeout and has no write keywords', () => {
    assert.match(sql, /BEGIN READ ONLY;/);
    assert.match(sql, /statement_timeout = '5s'/);
    const stripped = sql.replace(/--[^\n]*/g, '');
    assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT|REVOKE|COPY|VACUUM)\b/i.test(stripped));
  });

  it('every app table the SQL reads has a SELECT grant, and the grant file grants nothing else', () => {
    const used = new Set([...sql.matchAll(/\bapp\.([a-z_]+)/g)].map((m) => m[1]));
    const granted = new Set([...grants.matchAll(/GRANT SELECT ON app\.([a-z_]+) TO ship11_report/g)].map((m) => m[1]));
    assert.deepEqual([...used].sort(), [...granted].sort());
    assert.ok(!/GRANT\s+(INSERT|UPDATE|DELETE|ALL)/i.test(grants));
  });
});

describe('main: state, dry-run, Discord and AI wiring', () => {
  function setup({ aiEnabled = false, key = null, webhook = WEBHOOK } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'report-main-'));
    const hook = join(dir, 'hook');
    writeFileSync(hook, `${webhook}\n`);
    const env = { REPORT_STATE_DIR: dir, REPORT_DISCORD_WEBHOOK_FILE: hook, REPORT_AI_ENABLED: aiEnabled ? 'true' : 'false' };
    if (key !== null) {
      const kf = join(dir, 'key');
      writeFileSync(kf, `${key}\n`);
      env.REPORT_ANTHROPIC_KEY_FILE = kf;
    }
    return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  function recorder(responders = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, body: init && init.body });
      if (url === AI_URL) return responders.ai ? responders.ai() : new Response(JSON.stringify({ content: [{ type: 'text', text: 'Nhận xét thử' }] }), { status: 200 });
      return responders.discord ? responders.discord() : new Response(null, { status: 204 });
    };
    return { calls, fetchImpl };
  }

  const quietDeps = (extra) => ({ log: () => {}, out: () => {}, now: NOW, ...extra });

  it('dry-run prints the report and makes no Discord, AI or state write', async () => {
    const { dir, env, cleanup } = setup();
    try {
      const rec = recorder();
      let printed = '';
      const code = await main(['--dry-run'], env, quietDeps({ fetch: rec.fetchImpl, out: (s) => { printed += s; } }));
      assert.equal(code, 0);
      assert.equal(rec.calls.length, 0);
      const parsed = JSON.parse(printed);
      assert.equal(parsed.ngay, '2026-11-30');
      assert.ok(parsed.bat_thuong.length > 0);
      assert.ok(parsed.tin_discord.embeds[0].title);
      assert.throws(() => readFileSync(join(dir, 'report-state.json')), /ENOENT/);
    } finally {
      cleanup();
    }
  });

  it('normal run posts once, records the day, and a second run the same day does nothing', async () => {
    const { env, cleanup } = setup();
    try {
      const rec = recorder();
      const runSql = async () => cleanData();
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql })), 0);
      assert.equal(rec.calls.length, 1, 'one Discord call, no AI on a normal day');
      assert.equal(rec.calls[0].url, WEBHOOK);
      assert.deepEqual(JSON.parse(rec.calls[0].body).allowed_mentions, { parse: [] });
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql })), 0);
      assert.equal(rec.calls.length, 1, 'already sent today: skipped');
    } finally {
      cleanup();
    }
  });

  it('abnormal day with AI disabled still posts, with no AI call and no AI field', async () => {
    const { env, cleanup } = setup({ aiEnabled: false, key: 'k' });
    try {
      const rec = recorder();
      const runSql = async () => withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 });
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql })), 0);
      assert.equal(rec.calls.filter((c) => c.url === AI_URL).length, 0);
      const body = JSON.parse(rec.calls.find((c) => c.url === WEBHOOK).body);
      assert.ok(body.embeds[0].fields.some((f) => f.name === '⚠️ Cần chú ý'));
      assert.ok(!body.embeds[0].fields.some((f) => f.name === '🤖 Nhận xét AI'));
    } finally {
      cleanup();
    }
  });

  it('normal day with AI enabled: AI is not called and there is no AI field', async () => {
    const { env, cleanup } = setup({ aiEnabled: true, key: 'test-key' });
    try {
      const rec = recorder();
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql: async () => cleanData() })), 0);
      assert.equal(rec.calls.filter((c) => c.url === AI_URL).length, 0);
      const body = JSON.parse(rec.calls.find((c) => c.url === WEBHOOK).body);
      assert.deepEqual(body.embeds[0].fields, []);
    } finally {
      cleanup();
    }
  });

  it('abnormal day with AI enabled and a key: the AI comment is in the embed', async () => {
    const { env, cleanup } = setup({ aiEnabled: true, key: 'test-key' });
    try {
      const rec = recorder();
      const runSql = async () => withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 });
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql })), 0);
      const body = JSON.parse(rec.calls.find((c) => c.url === WEBHOOK).body);
      assert.equal(body.embeds[0].fields.find((f) => f.name === '🤖 Nhận xét AI').value, 'Nhận xét thử');
    } finally {
      cleanup();
    }
  });

  it('AI failure does not stop the report: it is posted with the reason', async () => {
    const { env, cleanup } = setup({ aiEnabled: true, key: 'test-key' });
    try {
      const rec = recorder({ ai: () => new Response('', { status: 503 }) });
      const runSql = async () => withToday(cleanData(), { orders: 25, completed: 25, cancelled: 0 });
      assert.equal(await main([], env, quietDeps({ fetch: rec.fetchImpl, runSql })), 0);
      const body = JSON.parse(rec.calls.find((c) => c.url === WEBHOOK).body);
      assert.equal(body.embeds[0].fields.find((f) => f.name === '🤖 Nhận xét AI').value, 'không có (HTTP 503)');
    } finally {
      cleanup();
    }
  });

  it('Discord failure exits with an error and does NOT record the day as sent', async () => {
    const { dir, env, cleanup } = setup();
    try {
      const rec = recorder({ discord: () => new Response('', { status: 404 }) });
      await assert.rejects(
        main([], env, quietDeps({ fetch: rec.fetchImpl, runSql: async () => cleanData() })),
        (e) => e instanceof ReportError && /HTTP 404/.test(e.message) && !e.message.includes('webhooks'),
      );
      assert.throws(() => readFileSync(join(dir, 'report-state.json')), /ENOENT/);
    } finally {
      cleanup();
    }
  });

  it('an invalid webhook is refused before any database or network call', async () => {
    const { env, cleanup } = setup({ webhook: 'https://example.com/hook' });
    try {
      const rec = recorder();
      let dbCalled = false;
      await assert.rejects(
        main([], env, quietDeps({ fetch: rec.fetchImpl, runSql: async () => { dbCalled = true; return cleanData(); } })),
        (e) => e instanceof ReportError && /không hợp lệ/.test(e.message),
      );
      assert.equal(dbCalled, false);
      assert.equal(rec.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('--sample prints the sample report without touching a database or Discord', async () => {
    const { env, cleanup } = setup();
    try {
      const rec = recorder();
      let printed = '';
      const code = await main(['--sample', '--dry-run'], env, quietDeps({ fetch: rec.fetchImpl, out: (s) => { printed += s; }, runSql: async () => { throw new Error('no db'); } }));
      assert.equal(code, 0);
      assert.equal(JSON.parse(printed).ngay, '2026-11-30');
      assert.equal(rec.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('--sample without --dry-run is refused, so sample data can never reach Discord', async () => {
    const rec = recorder();
    await assert.rejects(main(['--sample'], { REPORT_STATE_DIR: '/tmp/x' }, quietDeps({ fetch: rec.fetchImpl })), ReportError);
    assert.equal(rec.calls.length, 0);
  });

  it('unknown flags are rejected with a usage message', async () => {
    await assert.rejects(main(['--force'], {}, quietDeps({})), ReportError);
  });
});
