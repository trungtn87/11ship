import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { createServer } from 'node:http';
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const repo = path.resolve(import.meta.dirname, '../../..');
const versionsDir = path.resolve(process.env.SHIP_VERSIONS_DIR || 'D:\\11Ship-versions');
const backupDir = path.resolve(process.env.SHIP_BACKUP_DIR || 'D:\\11Ship-backup');
const host = '127.0.0.1:4811';
const origin = 'http://' + host;
const run = promisify(execFile);
const fail = (status, message) => Object.assign(new Error(message), { status });

async function git(args, cwd = repo) {
  try {
    const { stdout } = await run('git', args, {
      cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout;
  } catch (error) {
    throw fail(409, (error.stderr || 'Không chạy được Git.').trim());
  }
}

function refName(value) {
  if (typeof value !== 'string' || !value || /[^A-Za-z0-9._+/-]/.test(value) || value.startsWith('-')) {
    throw fail(400, 'Tên hoặc ref không hợp lệ.');
  }
  return value;
}

async function tagInfo(tag) {
  refName(tag);
  const match = /^(release|test)\/(.+)$/.exec(tag);
  if (!match) throw fail(400, 'Chọn tag release/ hoặc test/.');
  const name = refName(match[2]);
  await git(['check-ref-format', 'refs/tags/' + tag]);
  return { tag, ref: 'refs/tags/' + tag, name };
}

async function status() {
  const [output, disk] = await Promise.all([
    git(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']),
    statfs('D:\\'),
  ]);
  const lines = output.split('\0').filter(Boolean);
  const header = key => lines.find(line => line.startsWith(key + ' '))?.slice(key.length + 1);
  const upstream = header('# branch.upstream') || null;
  let comparison = upstream;
  let counts = header('# branch.ab')?.match(/^\+(\d+) -(\d+)$/)?.slice(1).map(Number);
  if (!upstream && (await git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main'])).trim()) {
    comparison = 'origin/main';
    counts = (await git(['rev-list', '--left-right', '--count', 'HEAD...refs/remotes/origin/main'])).trim().split(/\s+/).map(Number);
  }
  return {
    repo, branch: header('# branch.head'), sha: header('# branch.oid'), upstream, comparison,
    ahead: counts?.[0] ?? null, behind: counts?.[1] ?? null,
    dirty: lines.some(line => !line.startsWith('# ')), freeBytes: disk.bavail * disk.bsize,
  };
}

async function optional(action) {
  try { return await action(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// A flat folder also keeps tags such as test/a and test/a/b independent.
function folder(name) {
  const leaf = name.replaceAll('/', '!');
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(leaf) || leaf.endsWith('.')) {
    throw fail(400, 'Tên tag không dùng được làm tên thư mục Windows.');
  }
  return path.join(versionsDir, leaf);
}

async function worktrees() {
  const raw = await git(['worktree', 'list', '--porcelain', '-z']);
  return raw.split('\0\0').filter(Boolean).map(record => {
    const fields = record.split('\0');
    return { dir: path.resolve(fields[0].slice('worktree '.length)), detached: fields.includes('detached'),
      sha: fields.find(field => field.startsWith('HEAD '))?.slice(5) };
  });
}

async function marker(dir) {
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'], dir)).trimEnd();
  return path.join(gitDir, '11ship-version-tag');
}

async function managedTree(info, trees) {
  const dir = folder(info.name);
  const tree = trees.find(item => path.relative(item.dir, dir) === '');
  if (!tree || !(await optional(() => lstat(dir)))?.isDirectory()) return null;
  const actual = await realpath(dir);
  if (path.relative(path.join(await realpath(versionsDir), path.basename(dir)), actual) !== '') return null;
  const markerFile = await marker(dir);
  if ((await optional(() => readFile(markerFile, 'utf8'))) !== info.tag) return null;
  return tree;
}

async function listVersions() {
  const main = (await git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main'])).trim();
  const patterns = ['refs/tags/release', 'refs/tags/test'];
  const [refs, merged, trees, files] = await Promise.all([
    git(['for-each-ref', '--sort=-creatordate', '--format=%(refname:strip=2)%00%(objecttype)%00%(objectname)%00%(*objectname)%00%(creatordate:iso8601-strict)%00%(contents)%00', ...patterns]),
    main ? git(['for-each-ref', '--merged=' + main, '--format=%(refname:strip=2)', ...patterns]) : '',
    worktrees(), optional(() => readdir(backupDir, { withFileTypes: true })),
  ]);
  const included = new Set(merged.trimEnd().split('\n'));
  const tags = [];
  const fields = refs.split('\0');
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const tag = fields[i].trimStart();
    const annotated = fields[i + 1] === 'tag';
    let tree = null;
    try { tree = await managedTree({ tag, name: tag.slice(tag.indexOf('/') + 1) }, trees); }
    catch (error) { if (error.status !== 400) throw error; }
    tags.push({ tag, sha: annotated ? fields[i + 3] : fields[i + 2], date: fields[i + 4],
      note: annotated ? fields[i + 5].trimEnd() : '', inMain: main ? included.has(tag) : null, worktree: tree?.dir || null });
  }
  const bundles = [];
  for (const file of files || []) {
    if (!file.isFile() || !file.name.endsWith('.bundle')) continue;
    const entry = await stat(path.join(backupDir, file.name));
    bundles.push({ name: file.name, size: entry.size, date: entry.mtime.toISOString() });
  }
  return { tags, bundles: bundles.sort((a, b) => b.date.localeCompare(a.date)), backupDir };
}

async function publishFile(source, destination) {
  try { await link(source, destination); }
  catch (error) {
    if (!['EPERM', 'ENOSYS', 'ENOTSUP'].includes(error.code)) throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }
}

async function backup() {
  await mkdir(backupDir, { recursive: true });
  const temp = await mkdtemp(path.join(backupDir, '.11ship-'));
  try {
    const bundle = path.join(temp, 'backup.bundle');
    await git(['bundle', 'create', bundle, '--all']);
    await git(['bundle', 'verify', bundle]);
    const heads = (await git(['bundle', 'list-heads', bundle])).trimEnd().split('\n');
    const sha = heads.find(line => line.endsWith(' HEAD'))?.split(' ')[0];
    if (!sha) throw fail(409, 'Bundle thiếu HEAD.');
    const date = new Date();
    const timestamp = date.getFullYear() + [date.getMonth() + 1, date.getDate()].map(pad).join('') + '-' + [date.getHours(), date.getMinutes()].map(pad).join('');
    const base = path.join(backupDir, '11ship-' + timestamp + '-' + sha.slice(0, 7));
    const tags = heads.filter(line => line.includes(' refs/tags/'));
    const metadata = path.join(temp, 'backup.txt');
    await writeFile(metadata, ['SHA: ' + sha, 'Ngày: ' + date.toISOString(), 'Tag:', ...tags, ''].join('\n'));
    // Publish complete files without replacing another backup from the same minute.
    await publishFile(metadata, base + '.txt');
    try { await publishFile(bundle, base + '.bundle'); }
    catch (error) { await rm(base + '.txt'); throw error; }
    return { message: 'Đã tạo và xác minh bundle.', name: path.basename(base) + '.bundle', size: (await stat(bundle)).size };
  } catch (error) {
    if (error.code === 'EEXIST') throw fail(409, 'Đã có bản sao lưu cùng tên trong phút này.');
    throw error;
  } finally { await rm(temp, { recursive: true, force: true }); }
}
function pad(value) { return String(value).padStart(2, '0'); }

function explore(target) {
  return new Promise((resolve, reject) => {
    const child = execFile('explorer.exe', [target], { windowsHide: true });
    child.once('error', reject);
    child.once('spawn', resolve);
  });
}

async function change(route, data) {
  if (route === '/api/backup') return backup();
  if (route === '/api/open' && data.tag === 'backup') {
    await mkdir(backupDir, { recursive: true });
    await explore(backupDir);
    return { message: 'Đã mở thư mục sao lưu.' };
  }
  if (route === '/api/tag') {
    if (!['release', 'test'].includes(data.type) || typeof data.note !== 'string' || data.note.includes('\0')) throw fail(400, 'Loại tag hoặc ghi chú không hợp lệ.');
    const info = await tagInfo(data.type + '/' + refName(data.name));
    const sha = (await git(['rev-parse', '--verify', '--end-of-options', refName(data.ref) + '^{commit}'])).trim();
    await git(['tag', '-a', '-m', data.note, '--', info.tag, sha]);
    return { message: 'Đã tạo tag local ' + info.tag, sha };
  }
  const info = await tagInfo(data.tag);
  const sha = (await git(['rev-parse', '--verify', info.ref + '^{commit}'])).trim();
  if (route === '/api/push-tag') {
    if (!info.tag.startsWith('release/')) throw fail(400, 'Chỉ đẩy được tag release/.');
    await git(['-c', 'remote.origin.mirror=false', 'push', '--no-follow-tags', 'origin', info.ref + ':' + info.ref]);
    return { message: 'Đã đẩy ' + info.tag + ' lên origin.' };
  }
  const tree = await managedTree(info, await worktrees());
  if (route === '/api/worktree') {
    const dir = folder(info.name);
    if (await optional(() => lstat(dir))) throw fail(409, 'Thư mục đã tồn tại: ' + dir);
    await mkdir(versionsDir, { recursive: true });
    await git(['worktree', 'add', '--detach', '--', dir, info.ref]);
    try { await writeFile(await marker(dir), info.tag, { flag: 'wx' }); }
    catch (error) {
      await git(['worktree', 'remove', '--', dir]);
      throw error;
    }
    return { message: 'Đã tạo worktree.', dir };
  }
  if (!tree) throw fail(404, 'Chưa có worktree của tag này.');
  if (!tree.detached || tree.sha !== sha) throw fail(409, 'Worktree đã đổi nhánh hoặc commit. Hãy kiểm tra trong Git.');
  if (route === '/api/worktree/remove') {
    if (await git(['status', '--porcelain', '--ignored=matching', '--untracked-files=normal'], tree.dir)) {
      throw fail(409, 'Worktree còn thay đổi hoặc tệp local. Hãy lưu chúng trước khi gỡ.');
    }
    await git(['worktree', 'remove', '--', tree.dir]);
    return { message: 'Đã gỡ worktree.' };
  }
  if (route === '/api/run') {
    const launcher = path.join(tree.dir, 'tools/local/11ship-launcher.ps1');
    if ((await optional(() => stat(launcher)))?.isFile()) {
      await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'open-launcher.ps1')], { cwd: tree.dir, windowsHide: true });
      return { message: 'Đã mở menu launcher của ' + info.tag + '. Chọn Start để chạy thử.' };
    }
    await explore(tree.dir);
    return { message: 'Bản này thiếu launcher. Mở terminal tại thư mục vừa mở và chạy theo README của phiên bản.', command: 'npm run dev' };
  }
  await explore(tree.dir);
  return { message: 'Đã mở thư mục worktree.' };
}

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw fail(415, 'Yêu cầu application/json.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024) throw fail(413, 'Nội dung quá dài.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw fail(400, 'Cần một đối tượng JSON hợp lệ.');
}

const mutations = new Set(['/api/tag', '/api/push-tag', '/api/worktree', '/api/worktree/remove', '/api/backup', '/api/run', '/api/open']);
let busy = false;
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) throw fail(403, 'Chỉ dùng địa chỉ local của dashboard.');
    if (req.method === 'GET' && req.url === '/') {
      const html = await readFile(path.join(import.meta.dirname, 'public/index.html'));
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(html);
    }
    let result;
    if (req.method === 'GET' && req.url === '/api/status') result = await status();
    else if (req.method === 'GET' && req.url === '/api/versions') result = await listVersions();
    else if (req.method === 'POST' && mutations.has(req.url)) {
      const data = await jsonBody(req);
      if (busy) throw fail(409, 'Một thao tác khác đang chạy.');
      busy = true;
      try { result = await change(req.url, data); } finally { busy = false; }
    } else throw fail(404, 'Không có đường dẫn này.');
    res.end(JSON.stringify(result));
  } catch (error) {
    res.statusCode = error.status || 500;
    res.end(JSON.stringify({ error: error.message }));
  }
});

const openBrowser = process.argv.includes('--open');
server.on('error', async error => {
  if (openBrowser && error.code === 'EADDRINUSE') {
    try {
      const response = await fetch(origin + '/api/status', { signal: AbortSignal.timeout(3000) });
      if ((await response.json()).repo === repo) { await explore(origin); return; }
    } catch {}
  }
  console.error('Không mở được dashboard:', error.message);
  process.exitCode = 1;
});
server.listen(4811, '127.0.0.1', async () => {
  console.log('Quản lý phiên bản 11Ship: ' + origin);
  if (openBrowser) await explore(origin).catch(error => console.error(error.message));
});
