import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { buildAdminWeb } from '../../scripts/admin-web-build.mjs';
import { makeServer } from '../../scripts/ui-preview.mjs';
import { launchChrome, OVERFLOW } from '../client-shell/support/chrome.mjs';
import { CONFIG_HARNESS_HTML, CONFIG_HARNESS_JS } from './support/config-harness.mjs';

const shots = process.env.SHOT_DIR === undefined || process.env.SHOT_DIR === '' ? undefined : process.env.SHOT_DIR;
let work;
let server;
let browser;
let page;
let origin;

before(async () => {
  work = mkdtempSync(join(tmpdir(), 'config-hub-'));
  const dist = buildAdminWeb({ outDir: join(work, 'dist'), quiet: true }).dist ?? join(work, 'dist');
  writeFileSync(join(dist, 'harness.html'), CONFIG_HARNESS_HTML);
  writeFileSync(join(dist, 'harness.js'), CONFIG_HARNESS_JS);
  server = makeServer(dist);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${String(server.address().port)}`;
  browser = await launchChrome();
  page = await browser.newPage();
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(async () => {
  await page.viewport(1280);
  await page.goto(`${origin}/harness.html`);
});

const mount = async (options = {}) => {
  await page.evaluate(`window.mount(${JSON.stringify(options)})`);
  await page.waitFor(`document.querySelector('.cfg-panel') !== null`, 'config rendered');
};
const js = (expression) => page.evaluate(expression);
const shown = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el !== null && el.closest('[hidden]') === null; })()`);
const checked = (group) => js(`document.querySelector('#cfg-switch-${group}').getAttribute('aria-checked')`);
const type = async (text) => js(`(() => { const s = document.querySelector('#cfg-search'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); return true; })()`);
const flip = async (group, reason = 'Lý do thử') => {
  await page.click(`#cfg-switch-${group}`);
  await page.waitFor(`document.querySelector('.dialog textarea') !== null`, 'confirm dialog');
  if (reason !== '') await page.fill('.dialog textarea', reason);
};
const confirmTwice = () => js(`(() => { const b = document.querySelector('.dialog .btn-primary'); b.click(); b.click(); return true; })()`);
const saves = () => js('window.hub.saves');

describe('Cấu hình tập trung: tab, công tắc và tìm nhanh', () => {
  it('splits the groups into three tabs and never loses a group it does not know', async () => {
    await mount({ extra: true });
    assert.deepEqual(await js(`[...document.querySelectorAll('[role=tab]')].map((t) => t.textContent)`), ['Tính năng (Bật/Tắt)', 'Tham số vận hành', 'Chính sách cố định']);
    assert.equal(await shown('#cfg-ranking'), true);
    assert.equal(await shown('#cfg-security'), false);
    await page.shot(shots, 'config-features-desktop');
    await page.click('#cfg-tab-operations');
    for (const id of ['security', 'shipper_wallet', 'delivery_policy', 'orders', 'notifications', 'brand_new']) {
      assert.equal(await shown(`#cfg-${id}`), true, id);
    }
    await page.shot(shots, 'config-operations-desktop');
    await page.click('#cfg-tab-policy');
    assert.equal(await shown('#cfg-map_gps'), true);
    assert.equal(await shown('#cfg-storage_backup'), true);
    assert.equal(await shown('#cfg-security'), false);
    await page.shot(shots, 'config-policy-desktop');
  });

  it('shows no empty row when the server sends only some of the switches, or none', async () => {
    await mount({ without: ['remember_phone', 'menu_moderation'] });
    assert.equal(await js(`document.querySelectorAll('.cfg-toggle').length`), 1);
    await mount({ without: ['ranking', 'remember_phone', 'menu_moderation'] });
    assert.equal(await js(`document.querySelectorAll('.cfg-toggle').length`), 0);
    assert.equal(await shown('.cfg-empty'), true);
    assert.deepEqual(page.problems, []);
  });

  it('shows read-only badges and no switch to an account that may not edit', async () => {
    await mount({ editable: false });
    assert.equal(await js(`document.querySelectorAll('[role=switch]').length`), 0);
    assert.deepEqual(await js(`[...document.querySelectorAll('.cfg-toggle .badge')].map((b) => b.textContent)`), ['Tắt', 'Bật', 'Tắt']);
  });

  it('asks for a reason, shows old and new, and leaves the switch alone when cancelled', async () => {
    await mount();
    await flip('ranking', '');
    assert.match(await js(`document.querySelector('.dialog').textContent`), /Tắt → Bật/);
    await page.click('.dialog .btn-primary');
    assert.equal(await js(`document.querySelector('.dialog .message-error').textContent`), 'Nhập lý do.');
    await page.shot(shots, 'config-confirm-desktop');
    await page.press('Escape');
    assert.equal(await js(`document.querySelector('.dialog')`), null);
    assert.equal(await checked('ranking'), 'false');
    assert.deepEqual(await saves(), []);
  });

  it('sends one command for two confirmations and then shows the saved value', async () => {
    await mount({ results: ['hold'] });
    await flip('ranking');
    await confirmTwice();
    assert.deepEqual(await saves(), [{ kind: 'RANKING', version: 3, values: { ranking_enabled: true }, reason: 'Lý do thử', key: 'key-1' }]);
    await js(`window.hub.release('ok')`);
    await page.waitFor(`document.querySelector('.dialog') === null && document.querySelector('#cfg-switch-ranking')?.getAttribute('aria-checked') === 'true'`, 'switch follows the saved value');
  });

  it('reloads and shows the real value after a version conflict', async () => {
    await mount({ results: ['conflict'] });
    await js(`window.hub.serverValue('ranking', false)`);
    await flip('ranking');
    await page.click('.dialog .btn-primary');
    await page.waitFor(`window.hub.reads === 2 && !document.querySelector('.dialog .message-error').hidden`, 'reloaded on conflict');
    assert.equal(await checked('ranking'), 'false');
    assert.equal(await js(`document.querySelector('.dialog .btn-primary').disabled`), true);
  });

  it('retries with the same key when the network drops, and reloads if the person gives up', async () => {
    await mount({ results: ['unknown', 'unknown'] });
    await flip('remember_phone');
    await page.click('.dialog .btn-primary');
    await page.waitFor(`document.querySelector('.dialog .btn-primary').textContent === 'Thử lại'`, 'retry offered');
    await page.click('.dialog .btn-primary');
    await page.waitFor(`window.hub.saves.length === 2`, 'retried');
    assert.deepEqual((await saves()).map((s) => s.key), ['key-1', 'key-1']);
    await page.press('Escape');
    await page.waitFor(`window.hub.reads === 2`, 'reloaded to learn the real value');
    assert.equal(await checked('remember_phone'), 'true');
  });

  it('opens the history of a switch in place', async () => {
    await mount();
    await page.click('#cfg-switch-history-ranking');
    await page.waitFor(`document.querySelector('#cfg-history-ranking .empty') !== null`, 'history opened');
    assert.equal(await js(`document.querySelector('#cfg-switch-history-ranking').getAttribute('aria-expanded')`), 'true');
    await page.click('#cfg-switch-history-ranking');
    assert.equal(await js(`document.querySelector('#cfg-history-ranking').children.length`), 0);
  });

  it('searches names across tabs without accents, keeps only matching rows and says when nothing matches', async () => {
    await mount();
    await type('cho gui LAI ma');
    assert.equal(await shown('#cfg-security'), true);
    assert.equal(await shown('#cfg-ranking'), false);
    assert.equal(await js(`[...document.querySelectorAll('#cfg-panel-operations .kv')].filter((r) => r.closest('[hidden]') === null).length`), 1);
    await type('ghi nho so');
    assert.equal(await shown('#cfg-remember_phone'), true);
    assert.equal(await shown('#cfg-ranking'), false);
    await type('khong co tham so nay');
    assert.equal(await shown('.cfg-empty'), true);
    assert.equal(await js(`[...document.querySelectorAll('.cfg-card')].filter((c) => c.closest('[hidden]') === null).length`), 0);
    await page.click('#cfg-tab-policy');
    assert.equal(await js(`document.querySelector('#cfg-search').value`), '');
    assert.equal(await shown('#cfg-map_gps'), true);
  });

  it('keeps the tab and the search through a refresh and fits a phone', async () => {
    await mount();
    await page.viewport(360);
    for (const tab of ['features', 'operations', 'policy']) {
      await page.click(`#cfg-tab-${tab}`);
      const size = await js(OVERFLOW);
      assert.ok(size.scrollWidth <= size.innerWidth, `${tab}: ${JSON.stringify(size)}`);
      await page.shot(shots, `config-${tab}-mobile`);
    }
    await page.click('#cfg-tab-features');
    await flip('ranking', '');
    await page.shot(shots, 'config-confirm-mobile');
    await page.press('Escape');
    await page.click('#cfg-tab-operations');
    await js(`window.hub.view.load()`);
    assert.equal(await js(`document.querySelector('#cfg-tab-operations').getAttribute('aria-selected')`), 'true');
    assert.equal(await shown('#cfg-security'), true);
  });
});
