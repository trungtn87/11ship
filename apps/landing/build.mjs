import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pages, PENDING_FIELDS, PRODUCTION_SITE, publicPaths, PUBLISH, SITE } from './src/pages.mjs';
import { checkProduction, productionRobots } from './check-seo.mjs';

function copy(from, to) {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const e of readdirSync(from)) copy(join(from, e), join(to, e));
  } else {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
if (PUBLISH && SITE !== PRODUCTION_SITE) {
  throw new Error(`Production requires LANDING_SITE_URL=${PRODUCTION_SITE}`);
}

const staging = resolve(mkdtempSync(join(root, '.build-')));
const output = join(staging, 'new');
const previous = join(staging, 'previous');
try {
  copy(join(root, 'assets'), output);
  copy(join(root, 'src', 'site.css'), join(output, 'site.css'));
  copy(join(root, 'src', 'site.js'), join(output, 'site.js'));
  copy(join(root, 'src', 'img'), join(output, 'img'));
  for (const [path, html] of Object.entries(pages)) {
    const dir = join(output, path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), html);
  }
  writeFileSync(join(output, 'robots.txt'), PUBLISH ? productionRobots(SITE) : 'User-agent: *\nDisallow: /\n');
  if (PUBLISH) {
    const urls = publicPaths.map((path) => `  <url><loc>${SITE}${path}</loc></url>`).join('\n');
    writeFileSync(join(output, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
    checkProduction(output);
  }
  if (existsSync(dist)) renameSync(dist, previous);
  try {
    renameSync(output, dist);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, dist);
    throw error;
  }
} finally {
  if (dirname(staging) === root && (existsSync(dist) || !existsSync(previous))) {
    rmSync(staging, { recursive: true, force: true });
  }
}
console.log(`Đã build ${PUBLISH ? 'production' : 'preview'} (${Object.keys(pages).length} trang) vào ${dist}`);
if (PENDING_FIELDS.length > 0) {
  console.warn(`CẢNH BÁO: còn ${PENDING_FIELDS.length} trường "[Đang cập nhật]":\n- ${PENDING_FIELDS.join('\n- ')}`);
}
