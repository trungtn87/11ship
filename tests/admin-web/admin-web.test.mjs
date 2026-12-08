import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildAdminWeb, buildAdminWebDesign } from '../../scripts/admin-web-build.mjs';
import { makeServer } from '../../scripts/ui-preview.mjs';

// M01-UI web administration: menu by permission, "coming soon" never blank, real build free of preview data, preview server
// read-only. Pure Node (no database, no browser).

let out;
let real;
let design;
const load = async (dist, name) => import(pathToFileURL(join(dist, 'js', name)).href);

before(() => {
  out = mkdtempSync(join(tmpdir(), 'admin-web-'));
  real = buildAdminWeb({ outDir: join(out, 'real'), quiet: true });
  design = buildAdminWebDesign({ outDir: join(out, 'design'), quiet: true }).dist;
});
after(() => rmSync(out, { recursive: true, force: true }));

const ids = (groups) => groups.flatMap((group) => group.items.flatMap((item) => [item.id, ...(item.children ?? []).map((child) => child.id)]));

describe('menu by permission', () => {
  it('ADMIN without grants sees Tổng quan and the (read-only) system parameters, nothing else', async () => {
    const m = await load(real, 'core/menu.js');
    // Owner decision 2026-10-17: every administrator may READ the system parameters (SYSTEM alone edits them).
    assert.deepEqual(ids(m.visibleMenu('ADMIN', m.NO_GRANTS)), ['overview-group', 'overview', 'reports', 'settings-group', 'config', 'zones', 'wallet-fees', 'parameters-shipper-wallet', 'parameters-otp', 'shipping-policy', 'logs-group', 'audit']);
  });
  it('ADMIN with a grant sees that entry, never administrators, invitations or the system settings', async () => {
    const m = await load(real, 'core/menu.js');
    const seen = ids(m.visibleMenu('ADMIN', new Set(['users', 'shops'])));
    assert.deepEqual(seen, ['overview-group', 'overview', 'reports', 'shops-group', 'shops', 'users', 'users-list', 'users-locked', 'settings-group', 'config', 'zones', 'wallet-fees', 'parameters-shipper-wallet', 'parameters-otp', 'shipping-policy', 'logs-group', 'audit']);
    assert.ok(!seen.includes('administrators') && !seen.includes('invitations') && !seen.includes('system-settings'));
  });
  it('"Danh mục › Nhóm món" needs the catalog grant (SHOP VIEW + the catalog right); SYSTEM always sees it', async () => {
    const m = await load(real, 'core/menu.js');
    assert.deepEqual(ids(m.visibleMenu('ADMIN', new Set(['catalog']))), ['overview-group', 'overview', 'reports', 'shops-group', 'catalog-categories', 'settings-group', 'config', 'zones', 'wallet-fees', 'parameters-shipper-wallet', 'parameters-otp', 'shipping-policy', 'logs-group', 'audit']);
    assert.ok(!ids(m.visibleMenu('ADMIN', new Set(['users', 'shops', 'drivers']))).includes('catalog-categories'));
    assert.ok(ids(m.visibleMenu('SYSTEM')).includes('catalog-categories'));
    assert.equal(m.canOpenRoute('ADMIN', new Set(['users', 'shops']), { name: 'categories' }), false);
    assert.equal(m.canOpenRoute('ADMIN', new Set(['catalog']), { name: 'categories' }), true);
    assert.equal(m.canOpenRoute('SYSTEM', m.NO_GRANTS, { name: 'categories' }), true);
    assert.equal(m.activeMenuId({ name: 'categories' }), 'catalog-categories');
    assert.deepEqual(m.breadcrumb({ name: 'categories' }), ['Quán & thực đơn', 'Nhóm món']);
  });
  it('breadcrumbs of the renamed pages match the menu (top level and parent names)', async () => {
    const m = await load(real, 'core/menu.js');
    assert.deepEqual(m.breadcrumb({ name: 'shippers' }), ['Shipper']);
    assert.deepEqual(m.breadcrumb({ name: 'shipper', id: 'x' }), ['Shipper', 'Chi tiết']);
    assert.deepEqual(m.breadcrumb({ name: 'zones' }), ['Cài đặt', 'Vùng hoạt động']);
    assert.deepEqual(m.breadcrumb({ name: 'zone', id: 'x' }), ['Cài đặt', 'Vùng hoạt động', 'Chi tiết']);
    assert.deepEqual(m.breadcrumb({ name: 'settings' }), ['Cài đặt', 'Cài đặt hệ thống']);
    assert.deepEqual(m.breadcrumb({ name: 'order-timeouts' }), ['Cài đặt', 'Thời hạn xử lý đơn']);
    assert.deepEqual(m.breadcrumb({ name: 'wallet-parameters' }), ['Cài đặt', 'Ví Shipper']);
    assert.deepEqual(m.breadcrumb({ name: 'otp-policy' }), ['Cài đặt', 'SMS & OTP']);
    assert.deepEqual(m.breadcrumb({ name: 'backups' }), ['Sao lưu và phục hồi']);
    assert.deepEqual(m.breadcrumb({ name: 'invitation-new' }), ['Tài khoản', 'Lời mời Admin', 'Tạo lời mời']);
    // Every page's first crumb is a top-level menu label (a section or a parent entry), so no page drifts from the sidebar.
    const topLabels = new Set(m.MENU.flatMap((group) => group.items.map((item) => item.label)));
    const pages = [
      { name: 'home' }, { name: 'overview' }, { name: 'reports' }, { name: 'users' }, { name: 'users', status: 'LOCKED' },
      { name: 'user', id: 'x' }, { name: 'categories' }, { name: 'shops' }, { name: 'shop', id: 'x' }, { name: 'shippers' },
      { name: 'shipper', id: 'x' }, { name: 'orders' }, { name: 'deliveries' }, { name: 'notifications' }, { name: 'reviews' },
      { name: 'complaints' }, { name: 'wallet-parameters' }, { name: 'wallet-params' }, { name: 'otp-policy' }, { name: 'zones' },
      { name: 'zone', id: 'x' }, { name: 'shipping-policy' }, { name: 'finance' }, { name: 'finance-wallets' }, { name: 'finance-topups' },
      { name: 'finance-topup', id: 'x' }, { name: 'finance-bank-accounts' }, { name: 'finance-withdrawals' }, { name: 'finance-withdrawal', id: 'x' },
      { name: 'finance-transactions' }, { name: 'finance-reconciliation' }, { name: 'ops' }, { name: 'ops-vps' }, { name: 'ops-incidents' },
      { name: 'ops-incident', ref: 'abc' }, { name: 'ops-gateway' }, { name: 'ops-logs' }, { name: 'ops-releases' }, { name: 'ops-config' },
      { name: 'administrators' }, { name: 'access' }, { name: 'order-timeouts' }, { name: 'settings' }, { name: 'monitoring-errors' },
      { name: 'invitations' }, { name: 'invitation-new' }, { name: 'invitation', id: 'x' }, { name: 'invitation-reissue', id: 'x' },
      { name: 'invitation-revoke', id: 'x' }, { name: 'audit' }, { name: 'backups' }, { name: 'config' }, { name: 'activate' }, { name: 'reset' },
    ];
    for (const page of pages) {
      const crumbs = m.breadcrumb(page);
      assert.ok(topLabels.has(crumbs[0]), `${page.name}: "${crumbs[0]}" is not a top-level menu label`);
    }
  });
  it('SYSTEM sees every entry', async () => {
    const m = await load(real, 'core/menu.js');
    assert.deepEqual(ids(m.visibleMenu('SYSTEM')), m.allLeaves().map((leaf) => leaf.id));
  });
  it('keeps the specified sections and order', async () => {
    const m = await load(real, 'core/menu.js');
    assert.deepEqual(
      m.MENU.flatMap((group) => group.items.map((item) => item.label)),
      ['Tổng quan', 'Đơn & giao hàng', 'Quán & thực đơn', 'Shipper', 'Phản hồi & thông báo', 'Tài khoản', 'Tài chính', 'Vận hành hệ thống', 'Cài đặt', 'Nhật ký', 'Sao lưu và phục hồi'],
    );
  });
  it('sidebar sections ĐIỀU HÀNH / QUẢN LÝ / HỆ THỐNG: presentation only; group ids, routes and per-role visibility are unchanged', async () => {
    const m = await load(real, 'core/menu.js');
    const sectionOf = (id) => m.MENU.find((group) => group.id === id).section;
    assert.deepEqual(
      m.MENU.map((group) => group.id),
      ['overview', 'operations', 'accounts', 'finance', 'sysops', 'system'],
    );
    assert.equal(sectionOf('overview'), 'ĐIỀU HÀNH');
    assert.equal(sectionOf('operations'), 'ĐIỀU HÀNH');
    for (const id of ['accounts', 'finance']) assert.equal(sectionOf(id), 'QUẢN LÝ', id);
    for (const id of ['sysops', 'system']) assert.equal(sectionOf(id), 'HỆ THỐNG', id);
    // The regrouping adds no right: an ADMIN without grants still does not see the user list.
    assert.ok(!ids(m.visibleMenu('ADMIN', new Set())).includes('users'));
  });
  it('M04 "Tài chính": shop and shipper entries in the approved order and the SYSTEM-only receiving accounts (B3a); SYSTEM sees them, an ADMIN only with the matching grant; parameters sit under the system group', async () => {
    const m = await load(real, 'core/menu.js');
    const finance = m.MENU.find((group) => group.id === 'finance').items[0];
    assert.deepEqual(
      finance.children.map((child) => child.label),
      ['Tổng quan', 'Ví Shipper', 'Nạp tiền', 'Rút tiền quán', 'Tài khoản ngân hàng quán chờ xác minh', 'Rút tiền', 'Giao dịch', 'Đối soát', 'Tài khoản nhận tiền'],
    );
    assert.ok(finance.children.every((child) => child.ready && child.route !== undefined));
    assert.ok(ids(m.visibleMenu('SYSTEM')).includes('finance-reconciliation'));
    assert.ok(!ids(m.visibleMenu('ADMIN', m.NO_GRANTS)).includes('finance-topups'));
    const topupsOnly = ids(m.visibleMenu('ADMIN', new Set(['driver-wallets', 'topups'])));
    assert.ok(topupsOnly.includes('finance-topups') && !topupsOnly.includes('finance-withdrawals'));
    assert.equal(m.canOpenRoute('ADMIN', new Set(['driver-wallets']), { name: 'finance-topups' }), false);
    // B3a: an ADMIN with only the finance READ right ('topups') sees the top-up entry and no other finance entry; the receiving accounts are SYSTEM only.
    const readOnly = ids(m.visibleMenu('ADMIN', new Set(['topups'])));
    assert.deepEqual(readOnly.filter((id) => id.startsWith('finance')), ['finance', 'finance-topups']);
    assert.ok(!ids(m.visibleMenu('ADMIN', new Set(['topups', 'driver-wallets', 'withdrawals', 'drivers']))).includes('finance-bank-accounts'));
    assert.ok(ids(m.visibleMenu('SYSTEM')).includes('finance-bank-accounts'));
    assert.equal(m.canOpenRoute('ADMIN', new Set(['topups']), { name: 'finance-bank-accounts' }), false);
    assert.equal(m.canOpenRoute('SYSTEM', m.NO_GRANTS, { name: 'finance-bank-accounts' }), true);
    // The application permissions never open the money pages (a Shipper view right is not a finance right).
    assert.equal(m.canOpenRoute('ADMIN', new Set(['users', 'shops', 'drivers']), { name: 'finance-topup', id: 'x' }), false);
    assert.equal(m.canOpenRoute('ADMIN', new Set(['withdrawals']), { name: 'finance-withdrawal', id: 'x' }), true);
    assert.equal(m.canOpenRoute('ADMIN', m.NO_GRANTS, { name: 'wallet-params' }), false);
    assert.equal(m.canOpenRoute('SYSTEM', m.NO_GRANTS, { name: 'wallet-params' }), true);
    assert.deepEqual(m.breadcrumb({ name: 'wallet-params' }), ['Cài đặt', 'Ví Shipper']);
    assert.equal(m.activeMenuId({ name: 'finance-withdrawal', id: 'x' }), 'finance-withdrawals');
  });
  it('a ready entry has a route; an entry that is not built has none (shown as "Sắp có")', async () => {
    const m = await load(real, 'core/menu.js');
    for (const leaf of m.allLeaves()) {
      if (leaf.children !== undefined) continue;
      assert.equal(leaf.route !== undefined, leaf.ready, leaf.id);
    }
  });
  it('page access: administrators and invitations are SYSTEM only; users need the grant', async () => {
    const m = await load(real, 'core/menu.js');
    const none = m.NO_GRANTS;
    assert.equal(m.canOpenRoute('ADMIN', none, { name: 'administrators' }), false);
    assert.equal(m.canOpenRoute('ADMIN', none, { name: 'invitations' }), false);
    assert.equal(m.canOpenRoute('ADMIN', none, { name: 'users' }), false);
    // Owner decision 2026-10-14: the system settings are SYSTEM only, whatever an ADMIN was granted.
    assert.equal(m.canOpenRoute('ADMIN', new Set(['users', 'shops', 'drivers']), { name: 'settings' }), false);
    assert.equal(m.canOpenRoute('SYSTEM', none, { name: 'settings' }), true);
    assert.equal(m.canOpenRoute('ADMIN', new Set(['users']), { name: 'users' }), true);
    assert.equal(m.canOpenRoute('SYSTEM', none, { name: 'administrators' }), true);
    assert.equal(m.canOpenRoute('ADMIN', none, { name: 'home' }), true);
  });
});

describe('M13 "Vận hành hệ thống" menu and pages', () => {
  const OPS = ['sysops', 'sysops-overview', 'sysops-vps', 'sysops-incidents', 'sysops-gateway', 'sysops-logs', 'sysops-releases', 'sysops-config'];
  it('SYSTEM sees all six entries; an ADMIN sees them only with the server-given "ops" access, never from application grants', async () => {
    const m = await load(real, 'core/menu.js');
    assert.deepEqual(ids(m.visibleMenu('SYSTEM')).filter((id) => id.startsWith('sysops')), OPS);
    assert.deepEqual(ids(m.visibleMenu('ADMIN', new Set(['users', 'shops', 'drivers', 'deliveries', 'notifications']))).filter((id) => id.startsWith('sysops')), []);
    assert.deepEqual(ids(m.visibleMenu('ADMIN', new Set(['ops']))).filter((id) => id.startsWith('sysops')), OPS);
    assert.deepEqual(m.MENU.find((g) => g.id === 'sysops').items[0].children.map((c) => c.label), ['Tổng quan', 'Giám sát VPS', 'Sự cố', 'SMS Gateway', 'Nhật ký máy chủ', 'Phiên bản & cập nhật', 'Cấu hình']);
  });
  it('routes parse, format and are guarded like the menu', async () => {
    const m = await load(real, 'core/menu.js');
    const r = await load(real, 'core/routes.js');
    for (const [path, name] of [['/system-ops', 'ops'], ['/system-ops/vps', 'ops-vps'], ['/system-ops/incidents', 'ops-incidents'], ['/system-ops/gateway', 'ops-gateway'], ['/system-ops/logs', 'ops-logs'], ['/system-ops/releases', 'ops-releases'], ['/system-ops/config', 'ops-config']]) {
      const route = r.parseRoute(path);
      assert.equal(route.name, name);
      assert.equal(r.formatRoute(route), path);
      assert.equal(m.canOpenRoute('ADMIN', m.NO_GRANTS, route), false, path);
      assert.equal(m.canOpenRoute('ADMIN', new Set(['ops']), route), true, path);
      assert.equal(m.canOpenRoute('SYSTEM', m.NO_GRANTS, route), true, path);
    }
    assert.deepEqual(r.parseRoute('/system-ops/incidents/SC-013'), { name: 'ops-incident', ref: 'SC-013' });
    assert.equal(r.parseRoute('/system-ops/incidents/not-a-code').name, 'home');
    assert.equal(r.formatRoute({ name: 'ops-incident', ref: 'SC-013' }), '/system-ops/incidents/SC-013');
    assert.equal(m.activeMenuId({ name: 'ops-incident', ref: 'SC-013' }), 'sysops-incidents');
    assert.equal(m.activeMenuId({ name: 'ops-vps' }), 'sysops-vps');
    assert.deepEqual(m.breadcrumb({ name: 'ops-vps' }), ['Vận hành hệ thống', 'Giám sát VPS']);
    assert.deepEqual(m.breadcrumb({ name: 'ops-releases' }), ['Vận hành hệ thống', 'Phiên bản & cập nhật']);
  });
  it('the real build carries no sample operations data and no way to run a command, a path or a deploy', () => {
    for (const file of ['core/ops.js', 'core/ops-api.js', 'dom/ops-view.js']) {
      const text = readFileSync(join(real, 'js', file), 'utf8');
      assert.ok(!/SC-01[0-9]|Gateway 01|Dữ liệu minh họa|localStorage|sessionStorage|innerHTML|eval\(/.test(text.replace(/SC-013/g, '')), file);
      assert.ok(!/\/admin\/ops\/deploy|\/admin\/ops\/exec|\/admin\/ops\/shell/.test(text), file);
    }
    const view = readFileSync(join(real, 'js', 'dom/ops-view.js'), 'utf8');
    assert.ok(!view.includes('Đăng nhập'), 'the OTP queue is for "Đăng ký / Quên mật khẩu" only');
    // G20-C (Owner: no Deploy button on Web Admin): the disabled control is gone, and a server APK is told apart from what devices report running.
    assert.ok(!view.includes('Triển khai (SYSTEM)'), 'no Deploy button');
    assert.ok(view.includes('APK đã phát hành trên máy chủ') && view.includes('Thiết bị đã báo đang chạy (60 ngày qua)'));
    // G20-A: the VPS page reads only; no restart, SSH or command control exists.
    assert.ok(!/Khởi động lại|restart|ssh/i.test(view.slice(view.indexOf('class OpsVpsView'), view.indexOf('class SysOpsOverviewView'))));
  });
});

describe('sidebar modes (F1)', () => {
  it('the collapsed rail is desktop-only: the drawer is never compact, and the choice survives a round trip', async () => {
    const m = await load(real, 'core/menu.js');
    assert.equal(m.compactSidebar(true, false), true, 'desktop + collapsed -> rail');
    assert.equal(m.compactSidebar(true, true), false, 'phone + collapsed choice -> full drawer');
    assert.equal(m.compactSidebar(false, true), false);
    assert.equal(m.compactSidebar(true, false), true, 'back on desktop the rail returns');
  });
  it('the drawer breakpoint of the script matches the stylesheet', async () => {
    const m = await load(real, 'core/menu.js');
    const css = readFileSync(join(real, 'styles.css'), 'utf8');
    assert.equal(m.DRAWER_QUERY, '(max-width: 900px)');
    assert.ok(css.includes('@media (max-width: 900px)'));
    const layout = readFileSync(join(real, 'js', 'dom', 'shell-layout.js'), 'utf8');
    assert.match(layout, /compactSidebar\(collapsed/);
    assert.match(layout, /addEventListener\('change'/);
  });
});

describe('dense list tables (Owner 2026-11-20: spreadsheet look, small text)', () => {
  // The rules live in the shared stylesheet, so every list table (orders, deliveries, users, admins, feedback...) gets them.
  const cssRule = (css, selector) => {
    const start = css.indexOf(`\n${selector} {`);
    assert.ok(start >= 0, `missing rule ${selector}`);
    return css.slice(start, css.indexOf('}', start));
  };
  it('the sticky header, thin lines and short rows are shared by every .table', () => {
    const css = readFileSync(join(real, 'styles.css'), 'utf8');
    assert.match(cssRule(css, '.table-card'), /max-height: min\(72vh, 760px\)/, 'the card scrolls so the header can stick');
    assert.match(cssRule(css, '.table th'), /position: sticky;\s*top: 0;/);
    assert.match(cssRule(css, '.table'), /font-size: 13px;/);
    assert.match(cssRule(css, '.table'), /font-variant-numeric: tabular-nums;/, 'digits line up for money and codes');
    assert.match(cssRule(css, '.table td'), /padding: 5px 10px;/);
    assert.match(cssRule(css, '.table td'), /white-space: nowrap;\s*$/m, 'a code never wraps');
    assert.match(cssRule(css, '.table td'), /text-overflow: ellipsis;/);
    assert.match(css, /\.table tbody tr:nth-child\(even\) td \{/, 'zebra rows');
    assert.match(css, /\.table tbody tr:hover td \{/, 'row hover');
  });
  it('the filter bar is one row on wide screens and wraps only when narrow', () => {
    const css = readFileSync(join(real, 'styles.css'), 'utf8');
    assert.match(cssRule(css, '.toolbar-filters'), /flex-wrap: nowrap;/);
    assert.ok(css.includes('@media (max-width: 1100px) {\n  .toolbar-filters {\n    flex-wrap: wrap;'));
  });
  it('narrow screens scroll the table instead of turning rows into cards, and keep 44px row actions', () => {
    const css = readFileSync(join(real, 'styles.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (max-width: 720px) {\n  .table {'), css.indexOf('@media (max-width: 720px) {\n  .table {') + 600);
    assert.ok(narrow.includes('min-width: 640px'));
    assert.ok(!/display: block/.test(narrow), 'no one-card-per-row layout');
    assert.ok(narrow.includes('min-height: 44px'));
  });
  it('a text-only cell carries its full value as a hover title, and an explicit title is kept', () => {
    const dom = readFileSync(join(real, 'js', 'dom', 'dom.js'), 'utf8');
    assert.ok(dom.includes("setAttribute('title', only)"));
    assert.ok(dom.includes("attrs.title === undefined"));
  });
  it('orders keep one filter row with every control (search, status, dates, shop, refresh)', () => {
    const orders = readFileSync(join(real, 'js', 'dom', 'orders-view.js'), 'utf8');
    assert.equal(orders.split("'toolbar toolbar-filters'").length - 1, 1, 'one toolbar row, not two');
    assert.ok(orders.includes("role: 'search'"));
    const row = orders.slice(orders.indexOf("'toolbar toolbar-filters'"), orders.indexOf("'toolbar toolbar-filters'") + 400);
    for (const control of ['this.#search', 'this.#status', 'this.#from', 'this.#to', 'this.#shop', 'refresh']) {
      assert.ok(row.includes(control), `filter row keeps ${control}`);
    }
  });
});

describe('accounts source', () => {
  it('is not wired: no screen can report data or success', async () => {
    const a = await load(real, 'core/accounts.js');
    for (const call of [() => a.NOT_WIRED_SOURCE.users({}), () => a.NOT_WIRED_SOURCE.user('id'), () => a.NOT_WIRED_SOURCE.administrators()]) {
      const state = await call();
      assert.equal(state.kind, 'not-wired');
      assert.ok(state.reason.length > 0);
    }
    assert.equal(a.validateReason('').ok, false);
  });
});

describe('real build', () => {
  it('has no design preview, sample data or banner', () => {
    assert.equal(existsSync(join(real, 'design.html')), false);
    assert.equal(existsSync(join(real, 'js', 'design')), false);
    const html = readFileSync(join(real, 'index.html'), 'utf8');
    assert.ok(!html.includes('Dữ liệu minh họa'));
  });
  it('M04: carries no sample wallet, shipper or request (those exist only in the design preview) and no money-moving call', () => {
    for (const file of ['core/finance.js', 'core/finance-controller.js', 'dom/finance-view.js', 'dom/shell-app.js']) {
      const text = readFileSync(join(real, 'js', file), 'utf8');
      assert.ok(!/Nguyễn Văn A|Trần Thị B|SHP00|NP2026|RT2026|MINHHOA|SAMPLE_/.test(text), file);
      if (file.includes('finance')) {
        assert.ok(!/\bfetch\(|XMLHttpRequest|localStorage|sessionStorage/.test(text), `${file} must not call a server or store anything in the UI phase`);
      }
    }
  });
  it('has no persona picker and no way to grant rights from the page', () => {
    for (const file of ['dom/main.js', 'dom/shell-app.js', 'dom/view.js', 'core/menu.js']) {
      const text = readFileSync(join(real, 'js', file), 'utf8');
      assert.ok(!/admin-granted|admin-empty|persona|SAMPLE_GRANTS/.test(text), file);
    }
  });
});

describe('design preview', () => {
  it('is built with a labelled page and the preview pages', () => {
    assert.ok(existsSync(join(design, 'design.html')));
    assert.ok(readFileSync(join(design, 'js', 'design', 'viewer.js'), 'utf8').includes('Dữ liệu minh họa'));
  });
  it('lists every catalog screen with its code (an import failure FAILS this test)', async () => {
    const screens = await load(design, 'design/screens.js');
    const byCode = new Map(screens.SCREENS.map((screen) => [screen.code, screen]));
    const expected = ['D00', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D81', 'D86', 'D87', 'D88', 'D89', 'D90', 'D91', 'D92', 'M04-A01', 'M04-A02', 'M04-A03', 'M04-A04', 'M04-A05', 'M04-A06', 'M04-A07', 'C01–C10'];
    for (const code of expected) {
      assert.ok(byCode.has(code), `missing screen code ${code}`);
    }
    assert.equal(byCode.get('D89').id, 'administrators');
    assert.match(byCode.get('D89').title, /Quản trị viên/);
    assert.equal(byCode.get('D89').group, 'Tài khoản');
    assert.equal(byCode.get('D90').id, 'user-delete');
    assert.equal(byCode.get('D91').id, 'settings');
    assert.equal(byCode.get('D91').group, 'Hệ thống');
    assert.equal(byCode.get('D92').id, 'categories');
    assert.equal(byCode.get('D92').group, 'Danh mục');
    for (const screen of screens.SCREENS) {
      assert.ok(screen.id && screen.title && screen.variants.length > 0, `incomplete screen ${screen.code}`);
    }
  });
  it('is served read-only (POST refused) with a CSP that forbids network calls', async () => {
    const server = makeServer(design);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const send = (method) =>
      new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/design.html', method }, (res) => {
          res.resume();
          res.on('end', () => resolve(res));
        });
        req.on('error', reject);
        req.end();
      });
    try {
      const get = await send('GET');
      assert.equal(get.statusCode, 200);
      assert.match(String(get.headers['content-security-policy']), /connect-src 'none'/);
      assert.ok((await send('POST')).statusCode >= 400);
    } finally {
      server.close();
    }
  });
});

// Issue #191: the Administration's "Trao đổi đơn hàng" client. Pure Node with a fake transport: paths of the ORDER and DIRECT rooms, one key and one CSRF per
// write, strict parsing, and every outcome mapped to a closed result (an unknown outcome is never reported as a success or as a refusal).
describe('order chat client (issue #191)', () => {
  const ORDER = '11111111-1111-4111-8111-111111111111';
  const DELIVERY = '22222222-2222-4222-8222-222222222222';
  const KEY = '33333333-3333-4333-8333-333333333333';
  const page = (items = [], extra = {}) => ({
    data: { room: { type: 'ORDER', id: ORDER, open: true, can_send: true, retention_days: 7, expires_at: null, expired: false }, items, has_more: false, next_before: null, server_now: '2026-10-25T01:00:00.000Z', ...extra },
  });
  const message = { type: 'message', id: 'm1', at: '2026-10-25T00:59:00.000Z', sender: { role: 'SHOP', name: 'Quán <b>A</b>', mine: false }, body: '<img src=x onerror=alert(1)>' };
  async function make(responder, session) {
    const chat = await load(real, 'core/order-chat-api.js');
    const api = await load(real, 'core/api.js');
    const calls = [];
    const transport = async (req) => {
      calls.push(req);
      const out = await responder(req, calls.length);
      if (out instanceof Error) {
        throw out;
      }
      return { status: out.status, header: (n) => out.headers?.[n] ?? null, json: async () => out.body };
    };
    const source = chat.createOrderChatSource(new chat.AdminOrderChatApi(transport), session ?? { csrf: () => 'csrf-1', refresh: async () => true });
    return { source, calls, api };
  }
  const error = (status, code, headers) => ({ status, headers, body: { error: { code } } });

  it('reads the ORDER room through the order and the DIRECT room through the delivery, newest page then the older cursor', async () => {
    const { source, calls } = await make(() => ({ status: 200, body: page([message]) }));
    const read = await source.read({ kind: 'ORDER', id: ORDER }, null);
    assert.equal(read.kind, 'ready');
    assert.equal(read.page.items[0].body, '<img src=x onerror=alert(1)>');
    assert.equal(read.page.items[0].role, 'SHOP');
    await source.read({ kind: 'DIRECT', id: DELIVERY }, 'abc_-1');
    await source.holdOverview({ kind: 'DIRECT', id: DELIVERY });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [`GET /admin/orders/${ORDER}/chat`, `GET /admin/deliveries/${DELIVERY}/chat?before=abc_-1`, `GET /admin/deliveries/${DELIVERY}/chat-hold`]);
    assert.ok(calls.every((c) => c.csrf === undefined && c.idempotencyKey === undefined));
  });
  it('refuses a body that is not the documented shape and a room id that is not a UUID (nothing goes to the network)', async () => {
    const { source, calls } = await make(() => ({ status: 200, body: page([{ ...message, sender: { role: 'HACKER', name: 'x', mine: false } }]) }));
    assert.equal((await source.read({ kind: 'ORDER', id: ORDER }, null)).kind, 'failed');
    assert.equal((await source.read({ kind: 'ORDER', id: '../x' }, null)).kind, 'not-found');
    assert.equal((await source.send({ room: { kind: 'ORDER', id: 'x/y' }, body: 'a', key: KEY })).kind, 'not-found');
    assert.equal(calls.length, 1);
  });
  it('maps 401 / 403 / 404 of a read to session-expired / forbidden / not-found and a lost answer to offline', async () => {
    for (const [out, want] of [
      [error(401, 'ADMIN_SESSION_INVALID'), 'session-expired'],
      [error(403, 'ADMIN_FORBIDDEN'), 'forbidden'],
      [new Error('down'), 'offline'],
    ]) {
      const { source } = await make(() => out);
      const read = await source.read({ kind: 'ORDER', id: ORDER }, null);
      assert.equal(read.kind, 'failed');
      assert.equal(read.failure, want);
    }
    const { source } = await make(() => error(404, 'ORDER_NOT_FOUND'));
    assert.equal((await source.read({ kind: 'ORDER', id: ORDER }, null)).kind, 'not-found');
  });
  it('sends ONE message with the CSRF token and the caller\'s Idempotency-Key, accepts 201, and shows it only from the server answer', async () => {
    const { source, calls } = await make(() => ({ status: 201, body: { data: { message, room: { type: 'ORDER', id: ORDER, open: true, can_send: true }, replayed: false } } }));
    const sent = await source.send({ room: { kind: 'ORDER', id: ORDER }, body: 'Xin chào', key: KEY });
    assert.equal(sent.kind, 'ok');
    assert.equal(sent.item.id, 'm1');
    assert.deepEqual(calls[0], { method: 'POST', path: `/admin/orders/${ORDER}/chat`, body: { body: 'Xin chào' }, csrf: 'csrf-1', idempotencyKey: KEY });
  });
  it('maps every send outcome: closed, expired, rate limit, 5xx / network / busy = unknown (same key retry), stale CSRF = unknown after a refresh', async () => {
    const cases = [
      [error(409, 'ORDER_CHAT_CLOSED'), 'closed'],
      [error(410, 'ORDER_CHAT_EXPIRED'), 'expired'],
      [error(403, 'ORDER_CHAT_NOT_PARTICIPANT'), 'forbidden'],
      [error(403, 'ADMIN_FORBIDDEN'), 'forbidden'],
      [error(401, 'ADMIN_SESSION_INVALID'), 'session-expired'],
      [error(404, 'ORDER_NOT_FOUND'), 'not-found'],
      [error(429, 'ORDER_CHAT_RATE_LIMITED', { 'retry-after': '30' }), 'rate-limited'],
      [error(409, 'IDEMPOTENCY_BUSY'), 'unknown'],
      [error(503, 'TRANSACTION_OUTCOME_UNKNOWN'), 'unknown'],
      [error(400, 'VALIDATION_FAILED'), 'refused'],
      [new Error('timeout'), 'unknown'],
    ];
    for (const [out, want] of cases) {
      const { source } = await make(() => out);
      const sent = await source.send({ room: { kind: 'ORDER', id: ORDER }, body: 'a', key: KEY });
      assert.equal(sent.kind, want, JSON.stringify(out));
      if (want === 'rate-limited') {
        assert.equal(sent.retryAfterSec, 30);
      }
    }
    let refreshed = 0;
    const { source } = await make(() => error(403, 'ADMIN_CSRF_INVALID'), { csrf: () => 'c', refresh: async () => ((refreshed += 1), true) });
    assert.equal((await source.send({ room: { kind: 'ORDER', id: ORDER }, body: 'a', key: KEY })).kind, 'unknown');
    assert.equal(refreshed, 1);
  });
  it('without a session token nothing is sent; without a wired session the write is "not-wired"', async () => {
    const { source, calls } = await make(() => ({ status: 200, body: {} }), { csrf: () => undefined, refresh: async () => false });
    assert.equal((await source.send({ room: { kind: 'ORDER', id: ORDER }, body: 'a', key: KEY })).kind, 'session-expired');
    assert.equal((await source.hold({ room: { kind: 'ORDER', id: ORDER }, action: 'place', reason: 'khiếu nại', key: KEY })).kind, 'session-expired');
    assert.equal(calls.length, 0);
    const chat = await load(real, 'core/order-chat-api.js');
    const bare = chat.createOrderChatSource(new chat.AdminOrderChatApi(async () => { throw new Error('no'); }));
    assert.equal((await bare.send({ room: { kind: 'ORDER', id: ORDER }, body: 'a', key: KEY })).kind, 'not-wired');
  });
  it('places and releases an evidence hold with a reason, the CSRF token and one key, on the ORDER and on the DIRECT room', async () => {
    const { source, calls } = await make(() => ({ status: 200, body: { data: { held: true, room_type: 'ORDER', room_id: ORDER } } }));
    assert.equal((await source.hold({ room: { kind: 'ORDER', id: ORDER }, action: 'place', reason: 'Khiếu nại #1', key: KEY })).kind, 'ok');
    assert.equal((await source.hold({ room: { kind: 'DIRECT', id: DELIVERY }, action: 'release', reason: 'Đã xử lý xong', key: KEY })).kind, 'ok');
    assert.deepEqual(calls.map((c) => [c.path, c.body, c.csrf, c.idempotencyKey]), [
      [`/admin/orders/${ORDER}/chat-hold/place`, { reason: 'Khiếu nại #1' }, 'csrf-1', KEY],
      [`/admin/deliveries/${DELIVERY}/chat-hold/release`, { reason: 'Đã xử lý xong' }, 'csrf-1', KEY],
    ]);
  });
  it('maps hold outcomes: conflict, expired, forbidden, unknown', async () => {
    for (const [out, want] of [
      [error(409, 'ORDER_STATE_CONFLICT'), 'conflict'],
      [error(410, 'ORDER_CHAT_EXPIRED'), 'expired'],
      [error(403, 'ADMIN_FORBIDDEN'), 'forbidden'],
      [error(502, 'SERVICE_UNAVAILABLE'), 'unknown'],
      [error(400, 'VALIDATION_FAILED'), 'refused'],
    ]) {
      const { source } = await make(() => out);
      assert.equal((await source.hold({ room: { kind: 'ORDER', id: ORDER }, action: 'place', reason: 'abc', key: KEY })).kind, want);
    }
  });
  it('parses the hold overview strictly: days, complaint hold, manual hold with reason and time, and the two capabilities', async () => {
    const overview = { room_type: 'ORDER', room_id: ORDER, open: false, closed_at: '2026-10-20T00:00:00.000Z', retention_days: 7, expires_at: null, expired: false, complaint_hold: true, manual_hold: { reason: 'Khiếu nại', placed_at: '2026-10-21T00:00:00.000Z' }, can_place_hold: false, can_release_hold: true, server_now: '2026-10-25T00:00:00.000Z' };
    const { source } = await make(() => ({ status: 200, body: { data: overview } }));
    const read = await source.holdOverview({ kind: 'ORDER', id: ORDER });
    assert.equal(read.kind, 'ready');
    assert.deepEqual(read.overview, { open: false, closedAt: overview.closed_at, retentionDays: 7, expiresAt: null, expired: false, complaintHold: true, manualHold: { reason: 'Khiếu nại', placedAt: overview.manual_hold.placed_at }, canPlaceHold: false, canReleaseHold: true });
    const { source: broken } = await make(() => ({ status: 200, body: { data: { ...overview, can_place_hold: 'yes' } } }));
    assert.equal((await broken.holdOverview({ kind: 'ORDER', id: ORDER })).kind, 'failed');
  });
});
