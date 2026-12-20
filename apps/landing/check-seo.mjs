import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SITE = 'https://11local.vn';
const REQUIRED = ['/', '/food/', '/ship/', '/ho-tro/', '/dieu-khoan/', '/chinh-sach-quyen-rieng-tu/', '/xoa-tai-khoan/',
  '/quy-che-hoat-dong/', '/giai-quyet-khieu-nai/', '/chinh-sach-gia/', '/thanh-toan-hoan-tien/',
  '/dieu-kien-han-che-dich-vu/', '/giao-hang-cham-dut-dich-vu/', '/uu-tien-hien-thi/'];
const LEGACY = '/dieu-khoan-su-dung/';

export function productionRobots(site) {
  return `User-agent: *
Allow: /
Disallow: /admin/
Disallow: /api/
Disallow: /t/
Disallow: /track/
Disallow: /v1/

Sitemap: ${site}/sitemap.xml
`;
}

function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix + '/' + entry.name;
    return entry.isDirectory() ? listFiles(join(dir, entry.name), path) : [path];
  });
}

function tags(html) {
  return [...html.matchAll(/<([a-z][\w:-]*)(\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/gi)]
    .map(([, name, raw = '']) => ({
      name: name.toLowerCase(),
      attrs: Object.fromEntries([...raw.matchAll(/([^\s="'<>/`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)]
        .map(([, key, double, single, bare]) => [key.toLowerCase(), double ?? single ?? bare ?? ''])),
    }));
}

export function checkProduction(root) {
  const files = new Set(listFiles(root));
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const errors = [];
  const robotsFile = files.has('/robots.txt') ? read('/robots.txt').replaceAll('\r\n', '\n') : '';
  if (/^\s*disallow\s*:\s*\/\*?\$?\s*(?:#.*)?$/im.test(robotsFile) || robotsFile !== productionRobots(SITE)) {
    errors.push('robots.txt is missing or does not match the production crawl policy');
  }

  const sitemap = files.has('/sitemap.xml') ? read('/sitemap.xml').trim() : '';
  const entries = [...sitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<\/url>/g)].map((entry) => entry[1]);
  const wrapper = sitemap.replace(/<url>\s*<loc>[^<]+<\/loc>\s*<\/url>/g, '');
  if (!/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\s*<\/urlset>$/.test(wrapper) ||
      entries.length !== REQUIRED.length || new Set(entries).size !== REQUIRED.length ||
      REQUIRED.some((route) => !entries.includes(SITE + route))) {
    errors.push(`sitemap.xml must contain exactly the ${REQUIRED.length} unique canonical URLs`);
  }

  const documents = new Map();
  for (const route of [...REQUIRED, LEGACY]) {
    const file = route + 'index.html';
    if (!files.has(file)) {
      errors.push(`${route} is missing from the build`);
      continue;
    }
    const html = read(file).replace(/<!--[\s\S]*?-->/g, '');
    const elements = tags(html.replace(/(<(?:script|style)\b[^>]*>)[\s\S]*?<\/(?:script|style)>/gi, '$1'));
    documents.set(route, { elements, ids: new Set(elements.flatMap(({ attrs }) => [attrs.id, attrs.name].filter(Boolean))) });
  }

  function checkRef(ref, from, pageLink = false) {
    try {
      const url = new URL(ref.replaceAll('&amp;', '&'), SITE + from);
      if (url.origin !== SITE) return;
      const path = decodeURIComponent(url.pathname);
      const route = path.replace(/\/index\.html$/i, '/').replace(/([^/])$/, '$1/');
      const page = documents.get(route);
      if (pageLink && page && path !== route) {
        errors.push(`${from}: link ${ref} should use ${route}`);
      } else if (!files.has(path) && !(page && pageLink)) {
        errors.push(`${from}: missing target ${ref}`);
      }
      if (page && url.hash && !page.ids.has(decodeURIComponent(url.hash.slice(1)))) {
        errors.push(`${from}: missing fragment ${ref}`);
      }
    } catch {
      errors.push(`${from}: invalid URL ${ref}`);
    }
  }

  const titles = new Set();
  for (const [route, { elements }] of documents) {
    const select = (name, key, value) => elements.filter((tag) => tag.name === name && tag.attrs[key]?.toLowerCase() === value);
    const meta = (key, value) => select('meta', key, value).map(({ attrs }) => attrs.content);
    const legacy = route === LEGACY;
    const robots = meta('name', 'robots');
    const canonical = select('link', 'rel', 'canonical').map(({ attrs }) => attrs.href);
    const ogUrl = meta('property', 'og:url');
    const blocked = elements.some(({ name, attrs }) => name === 'meta' && /\b(?:noindex|nofollow|none)\b/i.test(attrs.content ?? '') &&
      (/(?:bot|slurp|crawler|spider)/i.test(attrs.name ?? '') || attrs['http-equiv']?.toLowerCase() === 'x-robots-tag'));
    if (robots.length !== 1 || robots[0] !== (legacy ? 'noindex,nofollow' : 'index,follow') || (!legacy && blocked)) {
      errors.push(`${route}: invalid robots metadata`);
    }
    if (canonical.length !== 1 || canonical[0] !== SITE + route || ogUrl.length !== 1 || ogUrl[0] !== SITE + route) {
      errors.push(`${route}: canonical and og:url must both be ${SITE + route}`);
    }

    const title = read(route + 'index.html').match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
    if (!title || (!legacy && titles.has(title)) || select('html', 'lang', 'vi').length !== 1 ||
        !elements.some(({ name }) => name === 'h1') || !meta('name', 'description')[0]?.trim() ||
        !meta('name', 'viewport')[0] || !meta('name', 'twitter:card')[0] || !meta('property', 'og:title')[0] ||
        !meta('property', 'og:image')[0] || select('link', 'rel', 'icon').length !== 1) {
      errors.push(`${route}: missing or duplicate page metadata, title or H1`);
    }
    titles.add(title);

    for (const { name, attrs } of elements) {
      if (name === 'img' && !('alt' in attrs)) errors.push(`${route}: image is missing its alt attribute`);
      if (attrs.href !== undefined && attrs.rel?.toLowerCase() !== 'canonical') {
        checkRef(attrs.href, route, name === 'a' || name === 'use');
      }
      for (const attr of ['src', 'poster', 'xlink:href']) {
        if (attrs[attr]) checkRef(attrs[attr], route, name === 'use');
      }
      if (attrs.srcset) {
        for (const [, ref] of attrs.srcset.matchAll(/(?:^|,)\s*(data:\S+|[^,\s]+)(?:\s+[^,]+)?/g)) checkRef(ref, route);
      }
    }
    for (const image of [...meta('property', 'og:image'), ...meta('name', 'twitter:image')].filter(Boolean)) {
      checkRef(image, route);
    }
  }

  for (const file of files) {
    if (!file.endsWith('.css')) continue;
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, ref] of css.matchAll(/(?:url\(\s*|@import\s+(?=["']))["']?([^"'\s)]+)["']?/gi)) {
      checkRef(ref, file);
    }
  }

  if (errors.length) throw new Error(`SEO validation failed:\n- ${errors.join('\n- ')}`);
  console.log(`SEO PASS: ${REQUIRED.length} canonical pages, legacy terms, robots, sitemap, internal links and static assets`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  checkProduction(resolve(process.argv[2] ?? 'dist'));
}
