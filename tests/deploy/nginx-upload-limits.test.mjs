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

test('public market photos are rate limited independently of checkout', () => {
  assert.match(nginx, /limit_req_zone \$binary_remote_addr zone=ship11_market_images:10m rate=120r\/m;/);
  assert.deepEqual(locations().filter(({ body }) => body.includes('limit_req zone=ship11_market_images')).map(({header}) => header), ['~* ^/v1/market/images/']);
});

function locations() {
  return [...nginx.matchAll(/^    location ([^{]+)\{\n([\s\S]*?)^    \}$/gm)].map(([, header, body]) => ({ header: header.trim(), body }));
}

function locationFor(path) {
  const all = locations();
  return (
    all.find((l) => l.header === `= ${path}`) ??
    all.find((l) => l.header.startsWith('~* ') && new RegExp(l.header.slice(3), 'i').test(path)) ??
    all.find((l) => l.header === '/')
  );
}

function limitFor(path) {
  const size = /client_max_body_size (\w+);/.exec(locationFor(path).body);
  return size === null ? bytes(/^    client_max_body_size (\w+);$/m.exec(nginx)[1]) : bytes(size[1]);
}

const variants = (path) => [path, `${path}/`];

describe('nginx upload limits match the backend body limits', () => {
  const backend = backendUploads();

  test('every body parser in app.setup.ts is covered by this test', () => {
    assert.equal(setup.match(/express\.json\(\{/g).length, 4);
    assert.equal(setup.match(/profileParser\('/g).length, 2);
    assert.equal(setup.match(/, capturePictureBody\)/g).length, 4);
    assert.equal(setup.match(/, captureEvidenceBody\)/g).length, 1);
    assert.equal(backend.size, 8);
    assert.equal(backend.get('/v1/market/listings'), bytes('3.5mb'));
    assert.equal(backend.get('/v1/admin/compliance/documents'), bytes('7.5mb'));
  });

  test('every upload route, with and without a trailing slash, allows the backend limit plus a small overhead', () => {
    for (const [route, limit] of backend) {
      for (const path of variants(route)) {
        const size = limitFor(path);
        assert.ok(size >= limit + MIN_OVERHEAD && size <= limit + MAX_OVERHEAD, `${path}: nginx ${size} bytes for a backend limit of ${limit}`);
      }
    }
  });

  test('there is no upload location beyond the backend routes, and each proxies like the menu image route', () => {
    const sized = locations().filter((l) => /client_max_body_size/.test(l.body));
    assert.equal(sized.length, backend.size);
    const directives = (body) => body.replace(/^\s+client_max_body_size .*$/m, '').trim();
    const menu = locationFor('/v1/shop/me/menu/images');
    for (const l of sized) {
      assert.equal(directives(l.body), directives(menu.body), `${l.header} proxy block`);
    }
  });

  test('a shop profile carrying the largest avatar and banner (#611) passes nginx and the backend', () => {
    const images = read('apps/backend/src/merchants/shop/shop-logo.ts');
    const base64Max = Number(/data\.length > (\d+)\) throw/.exec(images)[1]);
    const image = { content_type: 'image/jpeg', data_base64: 'A'.repeat(base64Max) };
    const size = Buffer.byteLength(JSON.stringify({ expected_version: 1, name: 'x'.repeat(200), address_text: 'x'.repeat(500), logo: image, banner: image }));
    assert.ok(size > DEFAULT_LIMIT);
    assert.ok(size <= backend.get('/v1/shop/me/profile'));
    for (const path of variants('/v1/shop/me/profile')) {
      assert.ok(size <= limitFor(path), `${path} rejects ${size} bytes`);
    }
  });

  test('other routes keep the 1m server default', () => {
    for (const path of ['/v1/market/orders', '/v1/market/listings/extra', '/v1/admin/compliance/documents/extra', '/v1/admin/compliance/calendar', '/v1/client-auth/login', '/v1/shop/me/profile/extra', '/v1/shop/me', '/v1/auth/phone-verifications']) {
      assert.equal(limitFor(path), DEFAULT_LIMIT, path);
    }
  });

  test('the runbook extracts exactly these locations and never installs the whole site file over the live one', () => {
    const runbook = read('ops/runbooks/ubuntu-vinahost-staging.md');
    const section = runbook.slice(runbook.indexOf('### Áp dụng unit và giới hạn upload nginx'), runbook.indexOf('## 7. nginx và HTTPS'));
    const pattern = new RegExp(/awk '\/(.+?)\/\{f=1\}/.exec(section)[1]);
    assert.equal(nginx.split('\n').filter((line) => pattern.test(line)).length, backend.size);
    assert.doesNotMatch(section, /install [^\n]*nginx-11ship-staging\.conf/);
    for (const line of section.split('\n').filter((l) => /reload nginx/.test(l))) {
      assert.match(line, /nginx -t && systemctl reload nginx/);
    }
  });
});
