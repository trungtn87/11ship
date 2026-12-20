import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readLegal, validateLegal } from '../../apps/landing/src/legal-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const served = (name) => require(`${root}apps/backend/dist/platform/legal/${name}-page.js`);
const backend = {
  terms: { html: served('terms').TERMS_PAGE_HTML, version: served('terms').TERMS_PAGE_VERSION },
  privacy: { html: served('privacy').PRIVACY_PAGE_HTML, version: served('privacy').PRIVACY_PAGE_VERSION },
};
const routes = { terms: ['dieu-khoan', 'dieu-khoan-su-dung'], privacy: ['chinh-sach-quyen-rieng-tu'] };

const build = () => execFileSync(process.execPath, ['apps/landing/build.mjs', '--production'], { cwd: root, stdio: 'pipe' });
const dist = `${root}apps/landing/dist`;
const snapshot = () => readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => `${entry.parentPath}/${entry.name}`)
  .sort()
  .map((file) => `${file} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`);

const textOf = (html) => [...html.matchAll(/<(h2|p)(?: [^>]*)?>([\s\S]*?)<\/\1>/g)]
  .map(([, , inner]) => inner.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
const expectedText = ({ sections }) => sections.flatMap(({ title, paragraphs }) => [title, ...paragraphs]);
const between = (html, start, end) => html.slice(html.indexOf(start), html.indexOf(end));

build();

describe('landing and backend share one legal source', () => {
  for (const [name, paths] of Object.entries(routes)) {
    const source = readLegal(name);

    it(`${name}: the backend serves exactly the source data`, () => {
      assert.equal(backend[name].version, source.version);
      assert.deepEqual(textOf(between(backend[name].html, '<article>', '</article>')), expectedText(source));
    });

    it(`${name}: the landing shows the backend version and exactly the same text`, () => {
      for (const path of paths) {
        const html = readFileSync(`${dist}/${path}/index.html`, 'utf8');
        const shown = html.match(new RegExp(`${name}-\\d{8}-v\\d+`, 'g'));
        assert.deepEqual([...new Set(shown)], [backend[name].version], path);
        assert.deepEqual(textOf(between(html, '<article class="legal-reading">', '</article>')), expectedText(source), path);
      }
    });
  }

  it('rejects empty or malformed data with a readable reason', () => {
    const good = readLegal('terms');
    const [first, ...rest] = good.sections;
    const withFirst = (change) => ({ ...good, sections: [{ ...first, ...change }, ...rest] });
    for (const [data, reason] of [
      [{ ...good, version: '' }, /version/],
      [{ ...good, sections: [] }, /danh sách mục trống/],
      [withFirst({ id: undefined }), /thiếu id/],
      [withFirst({ id: rest[0].id }), /trùng id/],
      [withFirst({ title: ' ' }), /thiếu title/],
      [withFirst({ paragraphs: [] }), /paragraphs trống/],
      [withFirst({ paragraphs: [''] }), /paragraphs trống/],
    ]) {
      assert.throws(() => validateLegal('terms', data), reason);
    }
  });

  it('builds the same output twice', () => {
    const before = snapshot();
    build();
    assert.deepEqual(snapshot(), before);
  });
});
