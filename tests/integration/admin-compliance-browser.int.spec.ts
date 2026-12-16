import { createHash, X509Certificate } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { ADMIN_ORIGIN, AdminApp, rewindAcceptedStep, startAdminApp, totpNow } from './support/admin-fixtures';
import { freePort, repoRoot, runScript, startFront } from './support/admin-web-harness';
import { Browser, launchChrome } from './support/cdp';
import { systemSession } from './support/provisioning-fixtures';

describe('company profile in the live admin shell', () => {
  let app: AdminApp;
  let front: ChildProcess | undefined;
  let browser: Browser;
  let origin: string;
  const directory = join(repoRoot(), '.test-results', 'compliance');
  const tls = mkdtempSync(join(tmpdir(), 'admin-company-'));

  beforeAll(async () => {
    runScript('admin-web-build.mjs');
    mkdirSync(directory, { recursive: true });
    runScript('admin-web-cert.mjs', [tls, '1']);
    const cert = join(tls, 'cert.pem');
    const spki = new X509Certificate(readFileSync(cert)).publicKey.export({ type: 'spki', format: 'der' });
    const port = await freePort();
    origin = 'https://localhost:' + String(port);
    app = await startAdminApp({ allowedOrigins: [origin, ADMIN_ORIGIN], activationDisabledTest: true });
    front = await startFront({ ADMIN_WEB_PORT: String(port), ADMIN_WEB_HOST: 'localhost', ADMIN_WEB_BACKEND: app.running.baseUrl,
      ADMIN_WEB_TLS_CERT: cert, ADMIN_WEB_TLS_KEY: join(tls, 'key.pem') });
    browser = await launchChrome(createHash('sha256').update(spki).digest('base64'));
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    front?.kill('SIGTERM');
    if (app) {
      await app.pool.query('DELETE FROM app.company_profile_history');
      await app.close();
    }
    rmSync(tls, { recursive: true, force: true });
  });

  it('loads the empty plan, persists tasks and edits, and shows prior versions without horizontal overflow', async () => {
    const system = await systemSession(app);
    const page = await browser.newPage();
    await page.viewport(1440, 960, false);
    await page.goto(origin + '/');
    await page.waitFor("document.querySelector('#login-title')");
    await page.fill('#phone', system.account.phone.local);
    await page.fill('#password', system.account.password);
    await page.pressEnter();
    await page.waitFor("document.querySelector('#verify-title')");
    await rewindAcceptedStep(app, system.account.userId);
    await page.fill('#verify-code', totpNow(system.login.secret));
    await page.pressEnter();
    await page.waitFor("document.querySelector('a[href=\"/operations/compliance\"]')");
    await page.click('a[href="/operations/compliance"]');
    await page.waitFor("document.querySelector('#company-charter')");
    expect(await page.evaluate("document.querySelectorAll('.company-list input').length")).toBe(12);
    await page.click('#company-charter');
    await page.waitFor("document.querySelector('#company-charter:checked')");
    await page.goto(origin + '/operations/compliance');
    await page.waitFor("document.querySelector('#company-charter:checked')");
    const fit = async () => expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth && document.querySelector(".company").scrollWidth <= document.querySelector(".company").clientWidth')).toBe(true);
    for (const width of [1440, 768, 390, 320]) {
      await page.viewport(width, 920, width < 900);
      await fit();
      writeFileSync(join(directory, 'tasks-' + String(width) + '.webp'), await page.screenshot());
    }
    await page.click('.company .tab:nth-child(2)');
    await page.waitFor("document.querySelector('#company-edit')");
    await page.click('#company-edit');
    await page.waitFor("document.querySelector('#company-status')");
    await fit();
    await page.fill('input[name="name"]', 'Doanh nghiệp kiểm thử');
    await page.click('.company button[type="submit"]');
    await page.waitFor("document.querySelector('.company dd')?.textContent === 'Doanh nghiệp kiểm thử'");
    await fit();
    await page.click('.company .tab:nth-child(3)');
    await page.waitFor("document.querySelector('.company .form-actions button')");
    await page.click('.company .form-actions button');
    await page.waitFor("document.querySelector('.company dd')?.textContent === 'Chưa xác định'");
    expect(await page.evaluate("document.querySelector('#company-charter').disabled")).toBe(true);
    await page.close();
  }, 120_000);
});
