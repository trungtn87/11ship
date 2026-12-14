import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fake = join(root, 'tests/deploy/fixtures/fake-rclone.py');
const NAME = (day, id = 'abcdef01') => `ship11-DAILY-2026${day}T030000Z-${id}`;
const BUILD_TAR = `
import io, json, sys, tarfile
kinds = {'file': tarfile.REGTYPE, 'dir': tarfile.DIRTYPE, 'symlink': tarfile.SYMTYPE, 'hardlink': tarfile.LNKTYPE, 'chardev': tarfile.CHRTYPE, 'blockdev': tarfile.BLKTYPE, 'fifo': tarfile.FIFOTYPE}
with tarfile.open(sys.argv[1], 'w', format=tarfile.GNU_FORMAT) as out:
    for spec in json.load(sys.stdin):
        info = tarfile.TarInfo(spec['name'])
        info.type = kinds[spec.get('type', 'file')]
        info.linkname = spec.get('link', '')
        info.mode = spec.get('mode', 0o600)
        data = spec.get('data', '').encode() if info.type == tarfile.REGTYPE else b''
        info.size = len(data)
        if info.type in (tarfile.CHRTYPE, tarfile.BLKTYPE):
            info.devmajor, info.devminor = 1, 3
        out.addfile(info, io.BytesIO(data) if info.type == tarfile.REGTYPE else None)
`;

let dir;
let env;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bk-bundle-'));
  writeFileSync(join(dir, 'rclone.conf'), 'fake\n');
  writeFileSync(join(dir, 'pass'), 'correct horse battery staple\n', { mode: 0o600 });
  env = {
    PATH: process.env.PATH,
    BACKUP_RCLONE: fake,
    BACKUP_RCLONE_CONFIG: join(dir, 'rclone.conf'),
    BACKUP_REMOTE: 'fake:11Ship-Backup',
    FAKE_RCLONE_ROOT: join(dir, 'drive'),
    FAKE_RCLONE_LOG: join(dir, 'rclone.log'),
    BACKUP_PASSPHRASE_FILE: join(dir, 'pass'),
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  return result.stdout;
};
const sha256 = (file) => run('sha256sum', [file]).split(' ')[0];
const sha256Text = (text) => run('sha256sum', [], { input: text }).split(' ')[0];

const DUMP = 'PGDMP-not-a-real-dump';
const FILES = 'not-a-real-files-tar';
const component = (name, data) => ({ name, bytes: data.length, sha256: sha256Text(data) });
const manifestOf = (components) => JSON.stringify({ format: 1, components });
const dumpMember = { name: 'database.dump', data: DUMP };
const manifestMember = (components = [component('database.dump', DUMP)]) => ({ name: 'manifest.json', data: manifestOf(components) });

const publish = (name, bundle) => {
  const folder = join(dir, 'drive/fake/11Ship-Backup');
  mkdirSync(folder, { recursive: true });
  const sealed = join(folder, `${name}.tar.enc`);
  run('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-salt', '-pass', `file:${join(dir, 'pass')}`, '-in', bundle, '-out', sealed]);
  writeFileSync(join(folder, `${name}.manifest.json`), JSON.stringify({ format: 1, bundle_sha256: sha256(sealed) }));
};

const seal = (name, members) => {
  const bundle = join(dir, `${name}.bundle.tar`);
  run('python3', ['-I', '-c', BUILD_TAR, bundle], { input: JSON.stringify(members) });
  publish(name, bundle);
  rmSync(bundle);
};

const fetch = (name, out = join(dir, 'out')) => spawnSync('bash', [join(root, 'ops/backup/restore-fetch.sh'), name, out], { env, encoding: 'utf8' });

const assertRefused = (result, reason) => {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, reason);
  assert.match(result.stderr, /NO GOOD BACKUP/);
  assert.deepEqual(readdirSync(join(dir, 'out')), [], 'nothing is published and no work folder is left');
};

describe('a valid bundle', () => {
  test('made the way backup.sh makes it, with files.tar, is restored with private permissions', () => {
    const work = join(dir, 'work');
    mkdirSync(work);
    writeFileSync(join(work, 'database.dump'), DUMP);
    writeFileSync(join(work, 'files.tar'), FILES);
    writeFileSync(join(work, 'manifest.json'), manifestOf([component('database.dump', DUMP), component('files.tar', FILES)]));
    const bundle = join(dir, 'bundle.tar');
    run('tar', ['--create', '--file', bundle, 'database.dump', 'manifest.json', 'files.tar'], { cwd: work });
    publish(NAME('1001'), bundle);
    const result = fetch(NAME('1001'));
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /database\.dump, manifest\.json, files\.tar/);
    const contents = join(dir, 'out/contents');
    assert.deepEqual(readdirSync(contents).sort(), ['database.dump', 'files.tar', 'manifest.json']);
    assert.equal(readFileSync(join(contents, 'database.dump'), 'utf8'), DUMP);
    assert.equal(readFileSync(join(contents, 'files.tar'), 'utf8'), FILES);
    for (const name of readdirSync(contents)) assert.equal(statSync(join(contents, name)).mode & 0o7777, 0o600, name);
  });

  test('archive permission bits such as set-uid are never applied', () => {
    seal(NAME('1001'), [{ ...dumpMember, mode: 0o4777 }, manifestMember()]);
    const result = fetch(NAME('1001'));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(statSync(join(dir, 'out/contents/database.dump')).mode & 0o7777, 0o600);
  });
});

describe('a bundle with an unexpected member is refused before anything is written', () => {
  const notAllowed = /UNSAFE BUNDLE: it holds a member that is not one of database\.dump, manifest\.json, files\.tar/;
  const notRegular = /UNSAFE BUNDLE: it holds a member that is not a regular file/;
  const cases = [
    ['a path that climbs out of the folder', (outside) => [{ name: '../../../../escaped', data: outside }], notAllowed],
    ['a parent path', () => [{ name: '../x', data: 'x' }], notAllowed],
    ['an absolute path', () => [{ name: join(dir, 'escaped'), data: 'x' }], notAllowed],
    ['an extra file', () => [{ name: 'extra.txt', data: 'x' }], notAllowed],
    ['a dot-slash name', () => [{ name: './files.tar', data: 'x' }], notAllowed],
    ['a symlink', () => [{ name: 'files.tar', type: 'symlink', link: join(dir, 'sentinel') }], notRegular],
    ['a hardlink', () => [{ name: 'files.tar', type: 'hardlink', link: 'database.dump' }], notRegular],
    ['a directory', () => [{ name: 'files.tar', type: 'dir' }], notRegular],
    ['a character device', () => [{ name: 'files.tar', type: 'chardev' }], notRegular],
    ['a block device', () => [{ name: 'files.tar', type: 'blockdev' }], notRegular],
    ['a named pipe', () => [{ name: 'files.tar', type: 'fifo' }], notRegular],
    ['the same name twice', () => [dumpMember], /UNSAFE BUNDLE: a file appears more than once/],
  ];
  for (const [title, extra, reason] of cases) {
    test(title, () => {
      writeFileSync(join(dir, 'sentinel'), 'untouched');
      seal(NAME('1001'), [dumpMember, manifestMember(), ...extra('outside')]);
      assertRefused(fetch(NAME('1001')), reason);
      assert.equal(existsSync(join(dir, 'escaped')), false);
      assert.equal(existsSync(join(dir, 'x')), false);
      assert.equal(readFileSync(join(dir, 'sentinel'), 'utf8'), 'untouched');
    });
  }

  test('a bundle without manifest.json or without database.dump', () => {
    for (const [day, members] of [['1001', [dumpMember]], ['1002', [manifestMember()]]]) {
      seal(NAME(day), members);
      assertRefused(fetch(NAME(day)), /UNSAFE BUNDLE: database\.dump or manifest\.json is missing/);
    }
  });

  test('a decrypted file that is not a tar archive', () => {
    const bundle = join(dir, 'junk');
    writeFileSync(bundle, 'PGDMP'.padEnd(2048, 'x'));
    publish(NAME('1001'), bundle);
    assertRefused(fetch(NAME('1001')), /the bundle could not be unpacked/);
  });
});

describe('manifest.json inside the bundle cannot point anywhere else', () => {
  const unsafe = /UNSAFE MANIFEST: it names a component that is not database\.dump or files\.tar, or names one twice/;
  const secret = 'a file outside the bundle';
  const cases = [
    ['a relative path out of the folder', () => '../../../../sentinel'],
    ['an absolute path', () => join(dir, 'sentinel')],
    ['the manifest itself', () => 'manifest.json'],
    ['a name that is not a string', () => 7],
  ];
  for (const [title, name] of cases) {
    test(title, () => {
      writeFileSync(join(dir, 'sentinel'), secret);
      seal(NAME('1001'), [dumpMember, manifestMember([component('database.dump', DUMP), { name: name(), sha256: sha256Text(secret) }])]);
      assertRefused(fetch(NAME('1001')), unsafe);
    });
  }

  test('the same component twice', () => {
    seal(NAME('1001'), [dumpMember, manifestMember([component('database.dump', DUMP), component('database.dump', DUMP)])]);
    assertRefused(fetch(NAME('1001')), unsafe);
  });

  test('a file in the bundle that the manifest does not list, or a listed file that is not there', () => {
    seal(NAME('1001'), [dumpMember, manifestMember(), { name: 'files.tar', data: FILES }]);
    assertRefused(fetch(NAME('1001')), /COMPONENT CHECKSUM MISMATCH/);
    seal(NAME('1002'), [dumpMember, manifestMember([component('database.dump', DUMP), component('files.tar', FILES)])]);
    assertRefused(fetch(NAME('1002')), /COMPONENT CHECKSUM MISMATCH/);
    seal(NAME('1003'), [dumpMember, manifestMember([])]);
    assertRefused(fetch(NAME('1003')), /COMPONENT CHECKSUM MISMATCH/);
  });

  test('a manifest that is not the expected JSON', () => {
    seal(NAME('1001'), [dumpMember, { name: 'manifest.json', data: '{"components": "database.dump"}' }]);
    assertRefused(fetch(NAME('1001')), /UNSAFE MANIFEST: it could not be read/);
  });
});

describe('falling back to the next candidate', () => {
  test('the newest bundle is unsafe, so the older good one is restored and the reason is printed', () => {
    seal(NAME('1001'), [dumpMember, manifestMember()]);
    seal(NAME('1002', 'abcdef02'), [dumpMember, manifestMember([{ name: '../x', sha256: sha256Text('x') }])]);
    seal(NAME('1003', 'abcdef03'), [dumpMember, manifestMember(), { name: 'files.tar', type: 'symlink', link: '/etc/hostname' }]);
    const result = fetch('latest');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`skipped ${NAME('1003', 'abcdef03')}: UNSAFE BUNDLE`));
    assert.match(result.stderr, new RegExp(`skipped ${NAME('1002', 'abcdef02')}: UNSAFE MANIFEST`));
    assert.match(result.stdout, new RegExp(`FETCHED ${NAME('1001')}`));
    assert.deepEqual(readdirSync(join(dir, 'out/contents')).sort(), ['database.dump', 'manifest.json']);
  });
});

describe('restore drill unit sandbox', () => {
  const unit = readFileSync(join(root, 'ops/vinahost/11ship-restore-drill.service'), 'utf8');

  test('the low-risk sandbox directives are set and the writable paths are unchanged', () => {
    for (const line of ['PrivateDevices=true', 'ProtectKernelTunables=true', 'ProtectKernelModules=true', 'ProtectControlGroups=true', 'RestrictSUIDSGID=true', 'LockPersonality=true', 'NoNewPrivileges=true', 'ProtectSystem=strict', 'ReadWritePaths=/var/backups/11ship /etc/11ship/backup']) {
      assert.ok(unit.split(/\r?\n/).includes(line), line);
    }
  });
});
