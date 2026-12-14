import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (relative) => readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8').replaceAll('\r\n', '\n');

const nginx = read('ops/vinahost/nginx-11ship-staging.conf');
const setup = read('apps/backend/src/app.setup.ts');

const DEFAULT_LIMIT = 1024 * 1024;
const MIN_OVERHEAD = 16 * 1024;
const MAX_OVERHEAD = 128 * 1024;

function bytes(value) {
  const [, amount, unit] = /^([\d.]+)(k|m|kb|mb)$/i.exec(value);
  return Number(amount) * (unit.toLowerCase().startsWith('m') ? 1024 * 1024 : 1024);
}

function backendUploads() {
  const uploads = new Map();
  const add = (path, limit) => {
    if (!uploads.has(path)) uploads.set(path, bytes(limit));
  };
  for (const [, source, limit] of setup.matchAll(/\[\/\^(.+?)\\\/\?\$\/, profileParser\('([^']+)'\)\]/g)) {
    add(source.replaceAll('\\/', '/'), limit);
  }
  const evidenceLimit = /const evidenceParser = express\.json\(\{\s+limit: '([^']+)'/.exec(setup)[1];
  const evidenceRoutes = /for \(const route of \[([^\]]+)\]\) \{\s+app\.use\(`\/\$\{GLOBAL_PREFIX\}\/\$\{route\}`, captureEvidenceBody\)/.exec(setup)[1];
  for (const [, route] of evidenceRoutes.matchAll(/'([^']+)'/g)) {
    add(`/v1/${route}`, evidenceLimit);
  }
  const pictureLimit = /const pictureParser = express\.json\(\{\s+limit: '([^']+)'/.exec(setup)[1];
  for (const [, route] of setup.matchAll(/app\.use\(`\/\$\{GLOBAL_PREFIX\}\/([a-z/-]+)`, capturePictureBody\)/g)) {
    add(`/v1/${route}`, pictureLimit);
  }
  return uploads;
}

function nginxUploads() {
  const uploads = new Map();
  for (const [, header, body] of nginx.matchAll(/^    location ([^{]+)\{\n([\s\S]*?)^    \}$/gm)) {
    const size = /client_max_body_size (\w+);/.exec(body);
    if (size !== null) uploads.set(header.trim().replace(/^= /, ''), { size: bytes(size[1]), body });
  }
  return uploads;
}

describe('nginx upload limits match the backend body limits', () => {
  const backend = backendUploads();
  const proxy = nginxUploads();

  test('every body parser in app.setup.ts is covered by this test', () => {
    assert.equal(setup.match(/express\.json\(\{/g).length, 4);
    assert.equal(setup.match(/profileParser\('/g).length, 2);
    assert.equal(setup.match(/, capturePictureBody\)/g).length, 3);
    assert.equal(setup.match(/, captureEvidenceBody\)/g).length, 1);
    assert.equal(backend.size, 6);
  });

  test('each upload route above the server default has its own location, and there is no extra one', () => {
    assert.deepEqual([...proxy.keys()].sort(), [...backend.keys()].sort());
  });

  test('each location allows the backend limit plus a small overhead, and proxies like the menu image route', () => {
    const directives = (body) => body.replace(/^\s+client_max_body_size .*$/m, '').trim();
    const menu = proxy.get('/v1/shop/me/menu/images');
    for (const [path, limit] of backend) {
      const { size, body } = proxy.get(path) ?? assert.fail(`${path} has no location`);
      assert.ok(size >= limit + MIN_OVERHEAD && size <= limit + MAX_OVERHEAD, `${path}: nginx ${size} bytes for a backend limit of ${limit}`);
      assert.equal(directives(body), directives(menu.body), `${path} proxy block`);
    }
  });

  test('the server default stays at 1m', () => {
    assert.equal(bytes(/^    client_max_body_size (\w+);$/m.exec(nginx)[1]), DEFAULT_LIMIT);
  });
});
