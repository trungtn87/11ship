import { createHash, X509Certificate } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { ADMIN_ORIGIN, AdminApp, rewindAcceptedStep, startAdminApp, totpNow } from './support/admin-fixtures';
import { freePort, repoRoot, runScript, startFront } from './support/admin-web-harness';
import { Browser, launchChrome } from './support/cdp';
import { shift, todayInVietnam } from '../../apps/backend/src/admin/compliance/calendar-engine';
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
      await app.pool.query('DELETE FROM app.company_document_decisions; DELETE FROM app.company_documents; DELETE FROM app.compliance_receipts; DELETE FROM app.compliance_reminders; DELETE FROM app.compliance_tasks; DELETE FROM app.compliance_rules; DELETE FROM app.company_profile_history');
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
    await page.click('.company .tab:nth-child(5)');
    await page.waitFor("document.querySelector('.cal-list summary')");
    await page.fill('.company input[type="search"]', '89/2026');
    await page.waitFor("document.querySelector('.cal-list summary')?.textContent.includes('GTGT')");
    await page.click('.cal-list summary');
    expect(await page.evaluate("document.querySelector('.cal-sources a')?.textContent")).toContain('Điều 19');
    await fit();
    await page.viewport(1440, 940, false);
    await page.evaluate("window.scrollTo(0,0)");
    writeFileSync(join(directory, 'citations.webp'), await page.screenshot());
    await page.evaluate("document.querySelector('.company input[type=date]').value='2027-04-15'");
    await page.click('.company button[type="submit"]');
    await page.waitFor("document.querySelector('.company-plan')?.textContent.includes('Lịch mô phỏng')");
    expect(await page.evaluate("document.querySelector('.company-body').textContent")).toContain('14/07/2027');
    await page.click('.company .tab:nth-child(2)');
    await page.waitFor("document.querySelector('#company-edit')");
    await page.click('#company-edit');
    await page.waitFor("document.querySelector('#company-status')");
    const today = todayInVietnam(Date.now());
    const values = { registered_on: shift(today, -15), signature_expires: shift(today, 3), tax_id: '1234567890', certificate_reference: 'TEST' };
    await page.evaluate("(() => {const status=document.querySelector('#company-status'); status.value='ACTIVE'; status.dispatchEvent(new Event('change')); for(const [key,value] of Object.entries(" + JSON.stringify(values) + ")) document.querySelector('[name='+key+']').value=value; })()");
    await page.click('.company button[type="submit"]');
    await page.waitFor("document.querySelector('#company-edit')");
    await page.goto(origin + '/overview');
    await page.waitFor("document.querySelector('#calendar-widget')?.textContent.includes('1 nhắc hạn')");
    await page.click('#calendar-widget');
    await page.waitFor("document.querySelector('.cal-alerts')");
    expect(await page.evaluate("document.querySelector('.cal-alerts').textContent")).toContain('Còn 3 ngày');
    for (const width of [1440, 768, 390, 320]) {
      await page.viewport(width, 940, width < 900);
      await page.evaluate("window.scrollTo(0,0)");
      await fit();
      await page.waitFor("document.querySelector('.cal-badge')?.textContent === '1'");
      writeFileSync(join(directory, 'calendar-' + String(width) + '.webp'), await page.screenshot());
    }
    await page.evaluate("(() => {const mode=document.querySelector('.cal-filters select'); mode.value='month'; mode.dispatchEvent(new Event('change')); })()");
    await page.waitFor("document.querySelector('.cal-month')");
    await fit();
    await page.evaluate("(() => {const mode=document.querySelector('.cal-filters select'); mode.value='year'; mode.dispatchEvent(new Event('change')); })()");
    await page.waitFor("document.querySelector('.cal-year')");
    await fit();
    await page.click('.cal-alerts button:last-child');
    await page.waitFor("!document.querySelector('.cal-alerts') && document.querySelector('.cal-metrics')");
    await page.waitFor("!document.querySelector('.cal-badge')");
    await page.click('.cal-list .cal-row > summary');
    await fit();
    await page.click('.company .tab:nth-child(6)');
    await page.waitFor("document.querySelector('.doc-list')");
    await page.click('.company-body .content-head button');
    await page.waitFor("document.querySelector('.doc-upload')");
    await page.fill('.doc-upload [name=title]', 'Biên nhận hồ sơ đăng ký');
    await page.evaluate(`(() => {
      const form = document.querySelector('.doc-upload');
      const category = form.querySelector('select');
      category.value = 'INCOMING';
      category.dispatchEvent(new Event('change'));
      form.querySelector('[name=issuer]').value = 'Phòng đăng ký';
      form.querySelector('[name=reference]').value = 'CV-2027-01';
      form.querySelector('[name=issued]').value = '2027-01-15';
      const files = new DataTransfer();
      files.items.add(new File(['<receipt>CV-2027-01</receipt>'], 'cong-van.xml', { type: 'text/xml' }));
      form.querySelector('[type=file]').files = files.files;
    })()`);
    await fit();
    await page.click('.doc-upload button[type=submit]');
    await page.waitFor("document.querySelector('.doc-list summary')");
    await page.click('.doc-list summary');
    await page.waitFor("document.querySelector('.doc-decision')");
    await page.click('.doc-list .form-actions button:nth-child(2)');
    await page.waitFor("document.querySelector('.doc-preview')?.textContent.includes('CV-2027-01')");
    await page.evaluate("document.querySelector('.doc-decision select').value='APPROVED'");
    await page.click('.doc-decision button[type=submit]');
    await page.waitFor("document.querySelector('.doc-list summary')?.textContent.includes('Đã duyệt')");
    await page.click('.doc-list summary');
    await page.waitFor("document.querySelector('.doc-list .form-actions')");
    for (const width of [1440, 768, 390, 320]) {
      await page.viewport(width, 980, width < 900);
      await page.evaluate("window.scrollTo(0,0)");
      await fit();
      writeFileSync(join(directory, 'documents-' + String(width) + '.webp'), await page.screenshot());
    }
    await page.fill('.doc-filters input', 'không tồn tại');
    await page.waitFor("!document.querySelector('.doc-list summary')");
    await page.click('.company .tab:nth-child(7)');
    await page.waitFor("document.querySelector('.cr-line')");
    expect(await page.evaluate("document.querySelectorAll('.cr-panel section').length")).toBe(4);
    for (const width of [1440, 768, 390, 320]) {
      await page.viewport(width, 1000, width < 900);
      await page.evaluate("window.scrollTo(0,0)");
      await fit();
      writeFileSync(join(directory, 'reports-' + String(width) + '.webp'), await page.screenshot());
    }
    await page.evaluate("(() => {const group=document.querySelector('.cr-filters select'); group.selectedIndex=4; group.dispatchEvent(new Event('change')); })()");
    expect(await page.evaluate("document.querySelectorAll('.cr-panel section').length")).toBe(1);
    await page.click('.cr-check input');
    expect(await page.evaluate("document.querySelectorAll('.cr-line').length")).toBe(5);
    expect(await page.evaluate("Array.from(document.querySelectorAll('.cr-line')).every(line => line.textContent.includes('Cần đối chiếu'))")).toBe(true);
    await page.evaluate("(() => {const period=document.querySelector('.cr-period select'); period.value='previous'; period.dispatchEvent(new Event('change')); })()");
    expect(await page.evaluate("document.querySelector('.cr-panel .form-actions button').disabled")).toBe(true);
    await page.click('.cr-period button');
    await page.waitFor("document.querySelector('.cr-period select')?.value === 'previous' && document.querySelector('.cr-panel .form-actions button:enabled')");
    await page.click('.cr-panel .form-actions button:nth-child(2)');
    await page.waitFor("document.querySelector('.company').textContent.includes('Đã gửi tệp CSV')");
    await fit();
    await page.close();
  }, 120_000);
});
