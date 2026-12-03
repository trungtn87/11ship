import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionStore } from '../../apps/early-web/dist-design/js/client-shared/src/auth/session.js';
import { imageBody, IMAGE_LIMIT } from '../../apps/early-web/dist-design/js/early-web/src/image.js';
import { createMenuApi } from '../../apps/early-web/dist-design/js/early-web/src/menu-api.js';

const id = 'e4c9b744-22f0-40a6-acca-209a1f8905b7';
const png = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' });
const fields = { name: 'Cơm rang', price_vnd: 35000, category_id: id, image_id: id };
const dish = { ...fields, item_id: id, status: 'VISIBLE', version: 4 };

function fixture() {
  const store = new SessionStore();
  store.establish(store.ticket(), 'test-bearer', {}, Date.now() + 120_000);
  const calls = [];
  const responses = [];
  const api = createMenuApi('https://api.example.test', store, async (url, init) => {
    calls.push({ path: new URL(url).pathname, ...init, body: init.body && JSON.parse(init.body) });
    return responses.shift() ?? Response.json({ data: { item: dish } });
  });
  return { api, calls, responses, store };
}
test('menu paths, methods, version, Bearer, image payload and Idempotency-Key', async () => {
  const { api, calls, responses } = fixture();
  responses.push(Response.json({ data: { items: [dish] } }), Response.json({ data: [{ category_id: id, name: 'Cơm' }] }),
    Response.json({ data: { image_id: id } }, { status: 201 }));
  assert.deepEqual(await api.list(), [dish]);
  assert.equal((await api.categories())[0].name, 'Cơm');
  assert.equal(await api.upload(png), id);
  await api.save(fields);
  await api.save(fields, dish);
  for (const action of ['hide', 'show', 'delete']) await api.change(dish, action);
  const menu = '/v1/shop/me/menu';
  assert.deepEqual(calls.map(call => [call.method, call.path]), [
    ['GET', menu], ['GET', '/v1/menu-categories'], ['POST', menu + '/images'], ['POST', menu + '/items'],
    ['PUT', menu + '/items/' + id], ...['hide', 'show', 'delete'].map(action => ['POST', menu + '/items/' + id + '/' + action]),
  ]);
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers['Idempotency-Key'], undefined);
  assert.equal(calls[0].headers.Authorization, 'Bearer test-bearer');
  assert.deepEqual(calls[2].body, { content_type: 'image/png', data_base64: 'iVBORw0KGgo=' });
  assert.deepEqual(calls[3].body, fields);
  assert.deepEqual(calls[4].body, { ...fields, expected_version: 4 });
  assert.deepEqual(calls[7].body, { expected_version: 4 });
  assert.equal(new Set(calls.slice(2).map(call => call.headers['Idempotency-Key'])).size, 6);
  assert.ok(calls.slice(2).every(call => call.headers.Authorization === 'Bearer test-bearer' && /^[a-f0-9-]{36}$/.test(call.headers['Idempotency-Key'])));
});
test('retains the key after a busy response, localizes errors, and clears a rejected session', async () => {
  const { api, calls, responses, store } = fixture();
  const fail = (code, status) => Response.json({ error: { code, message: 'raw server text' } }, { status });
  responses.push(fail('IDEMPOTENCY_BUSY', 409), fail('VERSION_CONFLICT', 409));
  await assert.rejects(api.save(fields, dish), /Chưa xác định/);
  await assert.rejects(api.save(fields, dish), /vừa được cập nhật/);
  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
  await api.save(fields, dish);
  assert.notEqual(calls[1].headers['Idempotency-Key'], calls[2].headers['Idempotency-Key']);
  responses.push(fail('SESSION_INVALID', 401));
  await assert.rejects(api.list(), /đăng nhập lại/);
  assert.equal(store.bearer(), undefined);
  await assert.rejects(api.list(), /đăng nhập lại/);
  assert.equal(calls.length, 4);
});
test('accepts JPEG, PNG and WebP with matching signatures; rejects empty, wrong format and oversized files before fetch', async () => {
  const { api, calls } = fixture();
  const jpeg = [255, 216, 255];
  const webp = [82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80];
  for (const [type, bytes] of [['image/jpeg', jpeg], ['image/webp', webp]]) {
    assert.equal((await imageBody(new Blob([Uint8Array.from(bytes)], { type }))).content_type, type);
  }
  for (const file of [
    new Blob([], { type: 'image/png' }), new Blob([png], { type: 'image/gif' }),
    new Blob([png], { type: 'image/jpeg' }), new Blob([png, new Uint8Array(IMAGE_LIMIT)], { type: 'image/png' }),
  ]) await assert.rejects(api.upload(file), /tối đa 2 MB/);
  assert.equal(calls.length, 0);
});
