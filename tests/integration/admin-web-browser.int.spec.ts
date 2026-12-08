import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { createHash, X509Certificate } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADMIN_PREAUTH_COOKIE, ADMIN_SESSION_COOKIE } from '../../apps/backend/src/admin/admin-auth/admin-auth-constants';
import { COPY } from '../../apps/admin-web/src/core/messages';
import {
  ADMIN_ORIGIN,
  AdminApp,
  count,
  createSystem,
  enrollAndLogin,
  rewindAcceptedStep,
  startAdminApp,
  SystemAccount,
  totpNow,
  wrongCode,
} from './support/admin-fixtures';
import { freePort, repoRoot, runScript, startFront } from './support/admin-web-harness';
import { Browser, CdpCookie, launchChrome, Page } from './support/cdp';

interface Shot {
  readonly name: string;
  readonly data: Buffer;
}

const DESKTOP = { width: 1280, height: 800, mobile: false };
const MOBILE = { width: 390, height: 844, mobile: true };

describe('M01-D-LOGIN-UI - admin web in a real browser against the real backend', () => {
  let app: AdminApp;
  let front: ChildProcess | undefined;
  let browser: Browser;
  let origin: string;
  let system: SystemAccount;
  let tlsDir: string;
  const shots: Shot[] = [];

  beforeAll(async () => {
    runScript('admin-web-build.mjs');
    tlsDir = mkdtempSync(join(tmpdir(), 'admin-web-tls-'));
    runScript('admin-web-cert.mjs', [tlsDir, '1']);
    const certPath = join(tlsDir, 'cert.pem');
    const spki = new X509Certificate(readFileSync(certPath)).publicKey.export({ type: 'spki', format: 'der' });
    const spkiHash = createHash('sha256').update(spki).digest('base64');

    const port = await freePort();
    origin = `https://localhost:${String(port)}`;
    app = await startAdminApp({ allowedOrigins: [origin, ADMIN_ORIGIN] });
    front = await startFront({
      ADMIN_WEB_PORT: String(port),
      ADMIN_WEB_HOST: 'localhost',
      ADMIN_WEB_BACKEND: app.running.baseUrl,
      ADMIN_WEB_TLS_CERT: certPath,
      ADMIN_WEB_TLS_KEY: join(tlsDir, 'key.pem'),
    });
    browser = await launchChrome(spkiHash);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    front?.kill('SIGTERM');
    await app?.close();
    rmSync(tlsDir, { recursive: true, force: true });
    publishShots(shots);
  });

  beforeEach(async () => {
    await app.clearLimits();
    system = await createSystem(app);
  });

  async function openPage(size: { width: number; height: number; mobile: boolean }): Promise<Page> {
    const page = await browser.newPage();
    await page.viewport(size.width, size.height, size.mobile);
    await page.goto(`${origin}/`);
    return page;
  }

  async function shot(page: Page, name: string): Promise<void> {
    await page.evaluate('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))');
    shots.push({ name, data: await page.screenshot() });
  }

  async function ourCookies(page: Page): Promise<Map<string, CdpCookie>> {
    const cookies = await page.cookies(`${origin}/`);
    return new Map(cookies.filter((cookie) => cookie.name.startsWith('__Host-11admin')).map((cookie) => [cookie.name, cookie]));
  }

  function expectHostCookie(cookie: CdpCookie | undefined): void {
    expect(cookie).toBeDefined();
    expect(cookie?.secure).toBe(true);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Strict');
    expect(cookie?.path).toBe('/');
  }

  async function expectNothingStored(page: Page, secrets: string[]): Promise<void> {
    const storage = await page.evaluate<{ local: Record<string, string>; session: Record<string, string>; cookie: string }>(
      '({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie })',
    );
    expect(storage.cookie).toBe('');
    expect(storage.session).toEqual({});
    expect(Object.keys(storage.local)).toEqual(['11admin.device_id']);
    const dump = JSON.stringify(storage);
    for (const secret of secrets) {
      expect(dump).not.toContain(secret);
    }
  }

  it('first login: password, Authenticator enrollment with a locally drawn QR, F5 on every step, logout', async () => {
    const page = await openPage(DESKTOP);
    await page.waitFor(`document.querySelector('#login-title')`);
    expect(await page.text('#login-title')).toBe('Đăng nhập quản trị');
    await shot(page, '01-login-desktop');

    await page.fill('#phone', system.phone.local);
    await page.fill('#password', 'Wrong-Password-1');
    await page.pressEnter();
    await page.waitFor(`document.querySelector('#form-error') && !document.querySelector('#form-error').hidden`);
    expect(await page.text('#form-error')).toBe(COPY.invalidCredentials);
    expect(await page.evaluate<string>(`document.querySelector('#password').value`)).toBe('');

    await page.fill('#password', system.password);
    await page.pressEnter();
    await page.waitFor(`document.querySelector('.qr svg path')`);
    expect(await page.text('#enroll-title')).toBe('Thiết lập Authenticator');
    const preauth = await ourCookies(page);
    expectHostCookie(preauth.get(ADMIN_PREAUTH_COOKIE));
    expect(preauth.has(ADMIN_SESSION_COOKIE)).toBe(false);
    expect(await page.text('#setup-key')).toBe('');
    await page.click('#enroll-title ~ .link-btn');
    await page.waitFor(`document.querySelector('#setup-key').textContent.length > 0`);
    const secret = (await page.text('#setup-key')).replace(/\s+/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await page.click('#enroll-title ~ .link-btn');
    await page.waitFor(`document.querySelector('#setup-key').textContent === ''`);
    await shot(page, '02-enroll-desktop');

    await page.reload();
    await page.waitFor(`document.querySelector('.qr svg path')`);
    await page.click('#enroll-title ~ .link-btn');
    await page.waitFor(`document.querySelector('#setup-key').textContent.length > 0`);
    expect((await page.text('#setup-key')).replace(/\s+/g, '')).toBe(secret);

    await page.fill('#enroll-code', wrongCode(secret));
    await page.pressEnter();
    await page.waitFor(`!document.querySelector('#enroll-code-error').hidden`);
    expect(await page.text('#enroll-code-error')).toBe(COPY.totpInvalid);
    expect(await page.evaluate<string>(`document.querySelector('#enroll-code').value`)).toBe('');

    await page.fill('#enroll-code', totpNow(secret));
    await page.pressEnter();
    await page.waitFor(`document.querySelector('#shell-title')`);
    expect(await page.text('#shell-title')).toBe('Đăng nhập thành công');
    expect(await page.text('.lead .role-badge')).toBe('SYSTEM');
    const session = await ourCookies(page);
    expectHostCookie(session.get(ADMIN_SESSION_COOKIE));
    expect(session.has(ADMIN_PREAUTH_COOKIE)).toBe(false);
    const lifetime = (session.get(ADMIN_SESSION_COOKIE)?.expires ?? 0) - Date.now() / 1000;
    expect(lifetime).toBeGreaterThan(8 * 3600 - 120);
    expect(lifetime).toBeLessThanOrEqual(8 * 3600 + 5);
    await expectNothingStored(page, [secret]);
    expect(await count(app.pool, `SELECT 1 FROM app.admin_totp_factors WHERE user_id = $1::uuid AND state = 'ACTIVE'`, [system.userId])).toBe(1);
    await shot(page, '03-shell-desktop');

    await page.reload();
    await page.waitFor(`document.querySelector('#shell-title')`);
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid', [system.userId])).toBe(1);

    await page.click('.side-toggle');
    expect(await page.evaluate<boolean>(`document.querySelector('.shell').classList.contains('shell-collapsed')`)).toBe(true);
    await page.viewport(MOBILE.width, MOBILE.height, MOBILE.mobile);
    await page.waitFor(`!document.querySelector('.shell').classList.contains('shell-collapsed')`);
    await page.click('.shellbar-menu');
    await page.waitFor(`document.querySelector('.shell').classList.contains('shell-drawer-open')`);
    await page.evaluate('new Promise((resolve) => setTimeout(resolve, 400))');
    expect(
      await page.evaluate<string[]>(
        `[...document.querySelectorAll('#side-sub-users a')].filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.textContent.trim())`,
      ),
    ).toEqual(['Người dùng', 'Đang khóa', 'Quản trị viên', 'Phân quyền', 'Lời mời Admin']);
    await page.click('.side-sub a[href="/accounts/users?status=LOCKED"]');
    await page.waitFor(`document.querySelector('#users-search')`);
    expect(await page.evaluate<boolean>(`!document.querySelector('.shell').classList.contains('shell-drawer-open')`)).toBe(true);
    await page.viewport(DESKTOP.width, DESKTOP.height, DESKTOP.mobile);
    await page.waitFor(`document.querySelector('.shell').classList.contains('shell-collapsed')`);
    expect(await page.evaluate<boolean>(`!document.querySelector('.shell').classList.contains('shell-drawer-open')`)).toBe(true);
    await page.click('.side-toggle');
    await page.waitFor(`!document.querySelector('.shell').classList.contains('shell-collapsed')`);

    await page.click('.side-more');
    await page.waitFor(`document.querySelector('#account-menu') && !document.querySelector('#account-menu').hidden`);
    await page.click('#account-menu .menu-item-danger');
    await page.waitFor(`document.querySelector('#login-title')`);
    expect((await ourCookies(page)).size).toBe(0);
    expect(
      await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid AND revoked_at IS NOT NULL', [system.userId]),
    ).toBe(1);
    await page.reload();
    await page.waitFor(`document.querySelector('#login-title')`);
    expect(page.consoleErrors).toEqual([]);
    await page.close();
  }, 120_000);

  it('returning login on mobile: verify step, pasted code, two tabs, revoked session, rate limit countdown', async () => {
    const first = await enrollAndLogin(app, system);
    await rewindAcceptedStep(app, system.userId);
    const limitsBefore = await count(app.pool, 'SELECT 1 FROM app.admin_auth_limits');

    const tabA = await openPage(MOBILE);
    await tabA.waitFor(`document.querySelector('#login-title')`);
    await tabA.fill('#phone', '0912 345');
    await tabA.fill('#password', 'anything');
    await tabA.pressEnter();
    await tabA.waitFor(`!document.querySelector('#phone-error').hidden`);
    expect(await tabA.text('#phone-error')).toBe(COPY.invalidPhone);
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_auth_limits')).toBe(limitsBefore);
    await shot(tabA, '04-login-invalid-phone-mobile');

    await tabA.fill('#phone', system.phone.local);
    await tabA.fill('#password', system.password);
    await tabA.pressEnter();
    await tabA.waitFor(`document.querySelector('#verify-title')`);
    const code = totpNow(first.secret);
    await tabA.fill('#verify-code', `${code.slice(0, 3)} ${code.slice(3)}`);
    expect(await tabA.evaluate<string>(`document.querySelector('#verify-code').value`)).toBe(code);
    await shot(tabA, '05-verify-mobile');

    const tabB = await openPage(DESKTOP);
    await tabB.waitFor(`document.querySelector('#verify-title')`);
    await tabB.click('#verify-title ~ form .btn-secondary');
    await tabB.waitFor(`document.querySelector('#login-title')`);
    await tabB.fill('#phone', system.phone.local);
    await tabB.fill('#password', system.password);
    await tabB.pressEnter();
    await tabB.waitFor(`document.querySelector('#verify-title')`);

    await tabA.evaluate(`document.querySelector('#verify-code').focus()`);
    await tabA.pressEnter();
    await tabA.waitFor(`!document.querySelector('#verify-notice').hidden`);
    expect(await tabA.text('#verify-notice')).toBe(COPY.stepChanged);
    expect(await tabA.evaluate<string>(`document.querySelector('#verify-code').value`)).toBe('');
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid', [system.userId])).toBe(1);
    await shot(tabA, '06-verify-step-changed-mobile');

    await tabA.fill('#verify-code', code);
    await tabA.pressEnter();
    await tabA.waitFor(`document.querySelector('#shell-title')`);
    expect(await tabA.text('.lead .role-badge')).toBe('SYSTEM');
    await shot(tabA, '07-shell-mobile');
    expect(
      await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid AND revoked_at IS NULL', [system.userId]),
    ).toBe(1);
    await tabB.reload();
    await tabB.waitFor(`document.querySelector('#shell-title')`);

    await app.pool.query('UPDATE app.admin_sessions SET revoked_at = now() WHERE user_id = $1::uuid AND revoked_at IS NULL', [system.userId]);
    await tabA.reload();
    await tabA.waitFor(`document.querySelector('#login-title')`);
    expect(await tabA.evaluate<boolean>(`document.querySelector('#shell-title') === null`)).toBe(true);
    await tabB.close();

    await rewindAcceptedStep(app, system.userId);
    await tabA.fill('#phone', system.phone.local);
    await tabA.fill('#password', system.password);
    await tabA.pressEnter();
    await tabA.waitFor(`document.querySelector('#verify-title')`);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await tabA.fill('#verify-code', wrongCode(first.secret));
      await tabA.pressEnter();
      if (attempt < 5) {
        await tabA.waitFor(`!document.querySelector('#verify-code-error').hidden && document.querySelector('#verify-code').value === ''`);
      }
    }
    await tabA.waitFor(`!document.querySelector('#verify-lock').hidden`);
    const firstText = await tabA.text('#verify-lock');
    expect(firstText).toMatch(/^Bạn đã thử quá nhiều lần\. Vui lòng thử lại sau (1[0-5]|0[0-9]):[0-5][0-9]\.$/);
    expect(await tabA.evaluate<boolean>(`document.querySelector('#verify-title ~ form button[type=submit]').disabled`)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await tabA.text('#verify-lock')).not.toBe(firstText);
    await tabA.fill('#verify-code', totpNow(first.secret));
    expect(await tabA.evaluate<boolean>(`document.querySelector('#verify-title ~ form button[type=submit]').disabled`)).toBe(true);
    await shot(tabA, '08-verify-locked-mobile');
    expect(tabA.consoleErrors).toEqual([]);
    await tabA.close();
  }, 120_000);

  const ENROLL_VERIFY = '/v1/admin-auth/totp/enrollment/verify';
  const ENROLL_START = '/v1/admin-auth/totp/enrollment';

  async function revealKey(page: Page): Promise<string> {
    await page.click('#enroll-title ~ .link-btn');
    await page.waitFor(`document.querySelector('#setup-key').textContent.length > 0`);
    const key = (await page.text('#setup-key')).replace(/\s+/g, '');
    await page.click('#enroll-title ~ .link-btn');
    await page.waitFor(`document.querySelector('#setup-key').textContent === ''`);
    return key;
  }

  async function passwordStep(page: Page): Promise<void> {
    await page.fill('#phone', system.phone.local);
    await page.fill('#password', system.password);
    await page.pressEnter();
  }

  const qrPathOf = (page: Page) => page.evaluate<string | null>(`document.querySelector('.qr svg path')?.getAttribute('d') ?? null`);

  it('lost enrollment answer while another tab replaces the challenge: tab A drops the old QR, loads the new secret, re-sends nothing', async () => {
    const tabA = await openPage(DESKTOP);
    await tabA.waitFor(`document.querySelector('#login-title')`);
    await passwordStep(tabA);
    await tabA.waitFor(`document.querySelector('.qr svg path')`);
    const oldSecret = await revealKey(tabA);
    const oldQr = await qrPathOf(tabA);

    await tabA.interceptResponses(`*${ENROLL_VERIFY}`);
    await tabA.fill('#enroll-code', wrongCode(oldSecret));
    await tabA.pressEnter();
    const paused = await tabA.nextPausedResponse();
    expect(paused.status).toBe(400);
    const committed = await app.pool.query<{ attempt_count: number }>(
      'SELECT attempt_count FROM app.admin_auth_challenges WHERE user_id = $1::uuid AND consumed_at IS NULL',
      [system.userId],
    );
    expect(committed.rows.map((row) => row.attempt_count)).toEqual([1]);
    expect(await tabA.evaluate<string>(`document.querySelector('#enroll-title ~ form button[type=submit]').textContent`)).toBe('Đang xác thực…');

    const tabB = await openPage(DESKTOP);
    await tabB.waitFor(`document.querySelector('#enroll-title') || document.querySelector('#login-title')`);
    if (await tabB.evaluate<boolean>(`document.querySelector('#enroll-title') !== null`)) {
      await tabB.waitFor(`document.querySelector('.qr svg path')`);
      await tabB.click('#enroll-title ~ form .btn-secondary');
      await tabB.waitFor(`document.querySelector('#login-title')`);
    }
    await passwordStep(tabB);
    await tabB.waitFor(`document.querySelector('.qr svg path')`);
    const newSecret = await revealKey(tabB);
    expect(newSecret).not.toBe(oldSecret);

    await tabA.failResponse(paused.requestId);
    await tabA.stopIntercepting();
    await tabA.waitFor(`!document.querySelector('#enroll-notice').hidden`);
    expect(await tabA.text('#enroll-notice')).toBe(COPY.stepChanged);
    await tabA.waitFor(`document.querySelector('.qr svg path')`);
    expect(await qrPathOf(tabA)).not.toBe(oldQr);
    expect(await tabA.evaluate<string>(`document.querySelector('#enroll-code').value`)).toBe('');
    expect(await revealKey(tabA)).toBe(newSecret);
    expect(tabA.posts(ENROLL_VERIFY)).toBe(1);
    expect(tabA.posts(ENROLL_START)).toBe(2);

    await tabA.fill('#enroll-code', totpNow(newSecret));
    await tabA.pressEnter();
    await tabA.waitFor(`document.querySelector('#shell-title')`);
    expect(tabA.posts(ENROLL_VERIFY)).toBe(2);
    expect(tabA.consoleErrors).toEqual([]);
    await tabB.close();
    await tabA.close();
  }, 120_000);

  it('lost enrollment answer, then the factor is activated elsewhere and another tab gets VERIFY_TOTP: tab A follows to the verify step', async () => {
    const tabA = await openPage(MOBILE);
    await tabA.waitFor(`document.querySelector('#login-title')`);
    await passwordStep(tabA);
    await tabA.waitFor(`document.querySelector('.qr svg path')`);
    const oldSecret = await revealKey(tabA);

    await tabA.interceptResponses(`*${ENROLL_VERIFY}`);
    await tabA.fill('#enroll-code', wrongCode(oldSecret));
    await tabA.pressEnter();
    const paused = await tabA.nextPausedResponse();
    expect(paused.status).toBe(400);

    const elsewhere = await enrollAndLogin(app, system);
    await rewindAcceptedStep(app, system.userId);
    const tabB = await openPage(DESKTOP);
    await tabB.waitFor(`document.querySelector('#login-title')`);
    await passwordStep(tabB);
    await tabB.waitFor(`document.querySelector('#verify-title')`);

    await tabA.failResponse(paused.requestId);
    await tabA.stopIntercepting();
    await tabA.waitFor(`document.querySelector('#verify-title')`);
    expect(await tabA.text('#verify-notice')).toBe(COPY.stepChanged);
    expect(await tabA.evaluate<boolean>(`document.querySelector('.qr') === null && document.querySelector('#setup-key') === null`)).toBe(true);
    expect(tabA.posts(ENROLL_VERIFY)).toBe(1);
    expect(tabA.posts('/v1/admin-auth/totp/verify')).toBe(0);

    await tabA.fill('#verify-code', totpNow(elsewhere.secret));
    await tabA.pressEnter();
    await tabA.waitFor(`document.querySelector('#shell-title')`);
    expect(tabA.posts('/v1/admin-auth/totp/verify')).toBe(1);
    expect(tabA.consoleErrors).toEqual([]);
    await tabB.close();
    await tabA.close();
  }, 120_000);

  it('lost enrollment answer AFTER the backend committed (session cookie arrived, body lost): tab A reads the state and enters the shell', async () => {
    const tabA = await openPage(DESKTOP);
    await tabA.waitFor(`document.querySelector('#login-title')`);
    await passwordStep(tabA);
    await tabA.waitFor(`document.querySelector('.qr svg path')`);
    const secret = await revealKey(tabA);

    await tabA.interceptResponses(`*${ENROLL_VERIFY}`);
    await tabA.fill('#enroll-code', totpNow(secret));
    await tabA.pressEnter();
    const paused = await tabA.nextPausedResponse();
    expect(paused.status).toBe(200);
    expect(await count(app.pool, `SELECT 1 FROM app.admin_totp_factors WHERE user_id = $1::uuid AND state = 'ACTIVE'`, [system.userId])).toBe(1);
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid', [system.userId])).toBe(1);

    await tabA.failResponse(paused.requestId);
    await tabA.stopIntercepting();
    await tabA.waitFor(`document.querySelector('#shell-title')`);
    expect(await tabA.text('.lead .role-badge')).toBe('SYSTEM');
    expect(tabA.posts(ENROLL_VERIFY)).toBe(1);
    expect(await count(app.pool, 'SELECT 1 FROM app.admin_sessions WHERE user_id = $1::uuid', [system.userId])).toBe(1);
    expect(tabA.consoleErrors).toEqual([]);
    await tabA.close();
  }, 120_000);
});

function publishShots(shots: readonly Shot[]): void {
  const directory = join(repoRoot(), '.test-results', 'admin-web-shots');
  mkdirSync(directory, { recursive: true });
  for (const item of shots) {
    writeFileSync(join(directory, `${item.name}.webp`), item.data);
  }
  if (process.env.GITHUB_ACTIONS !== 'true') {
    return;
  }
  const ciMode = process.env.TEST_REMOTE_PATH_DATABASE_URL !== undefined;
  const selected = shots.filter((item) => item.name.endsWith(ciMode ? '-mobile' : '-desktop'));
  const part = 4_000;
  const parts: string[] = [];
  for (const item of selected) {
    const encoded = item.data.toString('base64');
    const total = Math.ceil(encoded.length / part);
    for (let index = 0; index < total; index += 1) {
      parts.push(`title=admin-web-shot ${item.name} ${String(index + 1)}/${String(total)} (image data)::${encoded.slice(index * part, (index + 1) * part)}`);
    }
  }
  const capacity = 9 + 10;
  const manifest = selected.map((item) => `${item.name}=${String(Math.ceil(item.data.toString('base64').length / part))}`).join(' ');
  process.stdout.write(`::notice title=admin-web-shot manifest::${manifest}${parts.length > capacity ? ` (only ${String(capacity)} of ${String(parts.length)} parts fit)` : ''}\n`);
  parts.slice(0, capacity).forEach((line, index) => {
    process.stdout.write(`::${index < 9 ? 'notice' : 'warning'} ${line}\n`);
  });
}
