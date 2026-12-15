import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
formats = {'gnu': tarfile.GNU_FORMAT, 'pax': tarfile.PAX_FORMAT, 'ustar': tarfile.USTAR_FORMAT}
with tarfile.open(sys.argv[1], 'w', format=formats[sys.argv[2] if len(sys.argv) > 2 else 'gnu']) as out:
    for spec in json.load(sys.stdin):
        info = tarfile.TarInfo(spec['name'])
        info.type = kinds[spec.get('type', 'file')]
        info.pax_headers = spec.get('pax', {})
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

const BLOCK = 512;
const END = Buffer.alloc(BLOCK * 2);

const archiveOf = (members, format = 'gnu') => {
  const file = join(dir, 'piece.tar');
  run('python3', ['-I', '-c', BUILD_TAR, file, format], { input: JSON.stringify(members) });
  const bytes = readFileSync(file);
  rmSync(file);
  return bytes;
};

const entriesOf = (archive) => {
  let offset = 0;
  while (offset < archive.length && archive[offset] !== 0) {
    const size = parseInt(archive.toString('ascii', offset + 124, offset + 136).replace(/[\0 ]+$/, ''), 8);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return archive.subarray(0, offset);
};

const withChecksum = (archive, at) => {
  const header = archive.subarray(at, at + BLOCK);
  header.fill(' ', 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return archive;
};

const publishBytes = (name, bytes) => {
  const bundle = join(dir, `${name}.bundle.tar`);
  writeFileSync(bundle, bytes);
  publish(name, bundle);
  rmSync(bundle);
};

const goodEntries = () => entriesOf(archiveOf([dumpMember, manifestMember()]));
const bothComponents = () => manifestMember([component('database.dump', DUMP), component('files.tar', FILES)]);
const threeEntries = () => Buffer.from(entriesOf(archiveOf([dumpMember, bothComponents(), { name: 'files.tar', data: FILES }])));
const thirdHeader = () => entriesOf(archiveOf([dumpMember, bothComponents()])).length;

describe('the whole archive has to be well formed', () => {
  const damaged = /the bundle could not be unpacked/;
  const cases = [
    ['a garbage header after the valid members', () => Buffer.concat([goodEntries(), Buffer.alloc(BLOCK, 'z'), END])],
    ['a third member whose header checksum is wrong', () => {
      const entries = threeEntries();
      entries.write('0000001\0', thirdHeader() + 148);
      return Buffer.concat([entries, END]);
    }],
    ['a header cut short after the valid members', () => Buffer.concat([goodEntries(), threeEntries().subarray(thirdHeader(), thirdHeader() + 100)])],
    ['an archive cut right after two valid members, with no end marker', () => goodEntries()],
    ['an archive with only half of the end marker', () => Buffer.concat([goodEntries(), Buffer.alloc(BLOCK)])],
    ['an archive cut in the middle of a member', () => goodEntries().subarray(0, goodEntries().length - BLOCK)],
    ['junk bytes after the end marker', () => Buffer.concat([goodEntries(), END, Buffer.from('junk')])],
    ['a whole block of junk after the end marker', () => Buffer.concat([goodEntries(), END, Buffer.alloc(BLOCK, 'j')])],
    ['another member after a single zero block', () => Buffer.concat([goodEntries(), Buffer.alloc(BLOCK), threeEntries().subarray(thirdHeader()), END])],
  ];
  for (const [title, build] of cases) {
    test(title, () => {
      publishBytes(NAME('1001'), build());
      assertRefused(fetch(NAME('1001')), damaged);
    });
  }

  test('the same three members with a correct checksum and end marker are restored', () => {
    publishBytes(NAME('1001'), Buffer.concat([threeEntries(), END]));
    const result = fetch(NAME('1001'));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(dir, 'out/contents/files.tar'), 'utf8'), FILES);
  });

  test('a size written in the GNU base-256 form, used for very large files, is read', () => {
    const entries = Buffer.from(goodEntries());
    entries.fill(0, 124, 136);
    entries[124] = 0x80;
    entries.writeUInt32BE(DUMP.length, 132);
    publishBytes(NAME('1001'), Buffer.concat([withChecksum(entries, 0), END]));
    const result = fetch(NAME('1001'));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(dir, 'out/contents/database.dump'), 'utf8'), DUMP);
  });
});

describe('member names are compared exactly as written in the header', () => {
  const notAllowed = /UNSAFE BUNDLE: it holds a member that is not one of database\.dump, manifest\.json, files\.tar/;
  const notRegular = /UNSAFE BUNDLE: it holds a member that is not a regular file/;
  const withThird = (extra) => Buffer.concat([goodEntries(), extra, END]);
  const paxNamed = (path) => entriesOf(archiveOf([{ name: 'placeholder', data: FILES, pax: { path } }], 'pax'));
  const rawNamed = (name) => {
    const entry = Buffer.from(entriesOf(archiveOf([{ name: 'files.tar', data: FILES }])));
    entry.fill(0, 0, 100);
    entry.write(name, 0, 'latin1');
    return withChecksum(entry, 0);
  };
  const cases = [
    ['a PAX path with a trailing slash', () => paxNamed('files.tar/'), notRegular],
    ['a PAX path with a dot-slash prefix', () => paxNamed('./files.tar'), notRegular],
    ['a PAX path that equals an allowed name', () => paxNamed('files.tar'), notRegular],
    ['a raw name with a trailing slash', () => rawNamed('files.tar/'), notAllowed],
    ['a raw name with bytes after a NUL', () => rawNamed('files.tar\0/../x'), notAllowed],
  ];
  for (const [title, third, reason] of cases) {
    test(title, () => {
      publishBytes(NAME('1001'), Buffer.concat([entriesOf(archiveOf([dumpMember, bothComponents()])), third(), END]));
      assertRefused(fetch(NAME('1001')), reason);
    });
  }

  test('a member that is not in the GNU format backup.sh writes', () => {
    publishBytes(NAME('1001'), archiveOf([dumpMember, manifestMember()], 'ustar'));
    assertRefused(fetch(NAME('1001')), /UNSAFE BUNDLE: it is not in the GNU tar format that backup\.sh writes/);
  });
});

const manifestHiddenBehind = (hiddenName, hiddenCoversRest) => {
  const tail = () => entriesOf(archiveOf([manifestMember([component('database.dump', hidden())])]));
  const hidden = () => {
    const header = Buffer.from(entriesOf(archiveOf([{ name: hiddenName }])));
    if (!hiddenCoversRest) return header;
    header.write(`${(2 * BLOCK).toString(8).padStart(11, '0')}\0`, 124, 'latin1');
    return withChecksum(header, 0);
  };
  const first = Buffer.from(entriesOf(archiveOf([{ name: 'database.dump', data: 'x'.repeat(BLOCK) }])));
  first.write(`\0\0${BLOCK.toString(8).padStart(9, '0')}\0`, 124, 'latin1');
  hidden().copy(withChecksum(first, 0), BLOCK);
  return Buffer.concat([first, tail(), END]);
};

const listedByGnuTar = (bytes) => {
  const file = join(dir, 'listed.tar');
  writeFileSync(file, bytes);
  const names = run('tar', ['--list', '--file', file]);
  rmSync(file);
  return names.trim().split('\n');
};

const stubTar = (body) => {
  const bin = join(dir, 'stub');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tar'), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, 'tar'), 0o755);
  env.PATH = `${bin}:${env.PATH}`;
};

describe('GNU tar and the bundle reader have to list the same members', () => {
  const differs = /UNSAFE BUNDLE: GNU tar and the bundle reader do not list the same members/;
  const problem = /UNSAFE BUNDLE: GNU tar reports a problem while listing it/;
  const listing = (...names) => `printf '%s\\n' ${names.join(' ')}`;

  test('a header whose size GNU tar reads differently, giving it one more member', () => {
    const bytes = manifestHiddenBehind('files.tar', false);
    assert.deepEqual(listedByGnuTar(bytes), ['database.dump', 'files.tar', 'manifest.json']);
    publishBytes(NAME('1001'), bytes);
    assertRefused(fetch(NAME('1001')), differs);
  });

  test('a header whose size GNU tar reads differently, giving the same count with another name', () => {
    const bytes = manifestHiddenBehind('files.tar', true);
    assert.deepEqual(listedByGnuTar(bytes), ['database.dump', 'files.tar']);
    publishBytes(NAME('1001'), bytes);
    assertRefused(fetch(NAME('1001')), differs);
  });

  const simulated = [
    ['one member fewer', listing('database.dump'), differs],
    ['one member more', listing('database.dump', 'manifest.json', 'files.tar'), differs],
    ['the same names in another order', listing('manifest.json', 'database.dump'), differs],
    ['a trailing slash on a name', listing('database.dump/', 'manifest.json'), differs],
    ['a warning on a successful exit', `${listing('database.dump', 'manifest.json')}\necho 'tar: A lone zero block' >&2`, problem],
    ['a failing exit status', `${listing('database.dump', 'manifest.json')}\nexit 2`, problem],
  ];
  for (const [title, body, reason] of simulated) {
    test(`a simulated GNU tar with ${title}`, () => {
      seal(NAME('1001'), [dumpMember, manifestMember()]);
      stubTar(body);
      assertRefused(fetch(NAME('1001')), reason);
    });
  }
});

describe('falling back to the next candidate', () => {
  const rejected = [
    ['junk at its end', () => Buffer.concat([goodEntries(), END, Buffer.from('junk')]), 'the bundle could not be unpacked'],
    ['a damaged header after the valid members', () => Buffer.concat([goodEntries(), Buffer.alloc(BLOCK, 'z'), END]), 'the bundle could not be unpacked'],
    ['members GNU tar lists differently', () => manifestHiddenBehind('files.tar', false), 'UNSAFE BUNDLE: GNU tar'],
    ['a PAX name with a trailing slash', () => Buffer.concat([entriesOf(archiveOf([dumpMember, bothComponents()])), entriesOf(archiveOf([{ name: 'placeholder', data: FILES, pax: { path: 'files.tar/' } }], 'pax')), END]), 'UNSAFE BUNDLE'],
  ];
  for (const [title, newest, reason] of rejected) {
    test(`latest skips a newest bundle with ${title} and restores the next one, not an older one`, () => {
      seal(NAME('1001'), [dumpMember, manifestMember()]);
      seal(NAME('1002', 'abcdef02'), [dumpMember, manifestMember()]);
      publishBytes(NAME('1003', 'abcdef03'), newest());
      const result = fetch('latest');
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, new RegExp(`skipped ${NAME('1003', 'abcdef03')}: ${reason}`));
      assert.match(result.stdout, new RegExp(`FETCHED ${NAME('1002', 'abcdef02')}`));
      assert.ok(existsSync(join(dir, 'out', `${NAME('1002', 'abcdef02')}.tar.enc`)));
      assert.equal(existsSync(join(dir, 'out', `${NAME('1003', 'abcdef03')}.tar.enc`)), false);
    });
  }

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
