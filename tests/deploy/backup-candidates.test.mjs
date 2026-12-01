import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, test } from 'node:test';

// Runs the REAL scripts (restore-fetch.sh, lib.sh retention) against tests/deploy/fixtures/fake-rclone.py, a local directory that plays Drive. The bundles are real
// tar + openssl encryption made here. Needs bash, python3, openssl and tar; CI on Linux is the gate (see backup-drive.test.mjs for the same setup).

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Forward slashes, and every file the scripts see is named RELATIVE to the test directory (cwd): Git-bash on Windows cannot open "/tmp/..." for openssl and a
// drive letter is taken for a remote by copyto. On Linux the same paths work unchanged.
const posix = (p) => p.replace(/\\/g, '/');
const fetchScript = posix(join(root, 'ops/backup/restore-fetch.sh'));
const lib = posix(join(root, 'ops/backup/lib.sh'));
const fake = posix(join(root, 'tests/deploy/fixtures/fake-rclone.py'));
const MAIN = 'fake:11Ship-Backup';
const HOURLY = 'fake:11Ship-Backup-Hourly';

let dir;
let env;
const folder = (remote) => join(dir, 'drive', remote.split(':')[0], remote.split(':')[1]);
const rcloneLog = () => (existsSync(join(dir, 'rclone.log')) ? readFileSync(join(dir, 'rclone.log'), 'utf8') : '');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bk-candidates-'));
  writeFileSync(join(dir, 'rclone.conf'), '# fake\n');
  writeFileSync(join(dir, 'pass-ok'), 'correct horse battery staple\n', { mode: 0o600 });
  writeFileSync(join(dir, 'pass-other'), 'a different passphrase\n', { mode: 0o600 });
  env = {
    PATH: process.env.PATH,
    BACKUP_RCLONE: fake,
    BACKUP_RCLONE_CONFIG: 'rclone.conf',
    BACKUP_REMOTE: MAIN,
    BACKUP_REMOTE_HOURLY: HOURLY,
    BACKUP_PASSPHRASE_FILE: 'pass-ok',
    FAKE_RCLONE_ROOT: 'drive',
    FAKE_RCLONE_LOG: 'rclone.log',
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A real bundle: database.dump + manifest.json inside, encrypted with `passphrase`, and the outer manifest with the SHA-256 of the encrypted file. */
function bundle(name, passphrase, dumpText) {
  const work = join(dir, 'build', name);
  mkdirSync(work, { recursive: true });
  const dump = Buffer.from(dumpText);
  writeFileSync(join(work, 'database.dump'), dump);
  const sha = createHash('sha256').update(dump).digest('hex');
  writeFileSync(join(work, 'manifest.json'), JSON.stringify({ format: 1, components: [{ name: 'database.dump', bytes: dump.length, sha256: sha }] }));
  // relative names and cwd only: Windows drive letters confuse the tar of Git-bash
  copyFileSync(join(dir, passphrase), join(work, 'pass'));
  const tar = spawnSync('tar', ['-cf', 'bundle.tar', 'database.dump', 'manifest.json'], { cwd: work, encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  const enc = spawnSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-salt', '-pass', 'file:pass', '-in', 'bundle.tar', '-out', 'bundle.tar.enc'], { cwd: work, encoding: 'utf8' });
  assert.equal(enc.status, 0, enc.stderr);
  const encrypted = readFileSync(join(work, 'bundle.tar.enc'));
  const outer = JSON.stringify({ format: 1, bundle_sha256: createHash('sha256').update(encrypted).digest('hex') });
  return { encrypted, outer };
}

/** Publishes a complete copy (bundle + manifest) into one Drive folder of the fake remote. */
function publish(remote, name, copy) {
  mkdirSync(folder(remote), { recursive: true });
  writeFileSync(join(folder(remote), `${name}.tar.enc`), copy.encrypted);
  writeFileSync(join(folder(remote), `${name}.manifest.json`), copy.outer);
}

const DAILY = 'ship11-DAILY-20261201T000000Z-aaaaaaaa';
const HOURLY_NAME = 'ship11-HOURLY-20261201T003000Z-bbbbbbbb';

function fetchLatest(outAbs) {
  const rel = outAbs.slice(dir.length + 1).replace(/\\/g, '/'); // relative to the test directory
  return spawnSync('bash', ['-c', `set -euo pipefail; "${fetchScript}" latest "${rel}"`], { cwd: dir, env, encoding: 'utf8' });
}

describe('restore-fetch latest: newest candidate first, publish only after every check passed', () => {
  test('a HOURLY copy newer than the DAILY copy cannot be decrypted, so the older valid DAILY copy is chosen', () => {
    publish(MAIN, DAILY, bundle(DAILY, 'pass-ok', 'daily dump bytes'));
    publish(HOURLY, HOURLY_NAME, bundle(HOURLY_NAME, 'pass-other', 'hourly dump bytes'));
    const out = join(dir, 'restored');
    const run = fetchLatest(out);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`FETCHED ${DAILY} `));
    assert.match(run.stderr, new RegExp(`skipped ${HOURLY_NAME}: DECRYPTION FAILED`));
    assert.equal(readFileSync(join(out, 'contents', 'database.dump'), 'utf8'), 'daily dump bytes');
    const published = readdirSync(out).sort();
    assert.deepEqual(published, ['contents', `${DAILY}.manifest.json`, `${DAILY}.tar.enc`].sort(), 'nothing of the rejected HOURLY candidate is published');
    assert.ok(!published.some((n) => n.startsWith('.work')), 'the work directory is removed');
  });

  test('an empty or missing hourly folder falls back to the newest DAILY copy without any error', () => {
    publish(MAIN, DAILY, bundle(DAILY, 'pass-ok', 'daily dump bytes'));
    const out = join(dir, 'restored');
    const run = fetchLatest(out);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`FETCHED ${DAILY} `));
    assert.equal(readFileSync(join(out, 'contents', 'database.dump'), 'utf8'), 'daily dump bytes');
  });

  test('when no candidate is good the script fails clearly and publishes nothing', () => {
    publish(MAIN, DAILY, bundle(DAILY, 'pass-other', 'daily dump bytes'));
    publish(HOURLY, HOURLY_NAME, bundle(HOURLY_NAME, 'pass-other', 'hourly dump bytes'));
    const out = join(dir, 'restored');
    const run = fetchLatest(out);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /NO GOOD BACKUP: all 2 complete candidate\(s\) failed a check; nothing was published/);
    assert.deepEqual(readdirSync(out), [], 'the output directory stays empty');
  });
});

describe('lib.sh retention: the first failed delete stops the run and returns an error', () => {
  const retention = (extraEnv = {}) =>
    spawnSync('bash', ['-c', `set -euo pipefail; . "${lib}"; bk_remote_retention DAILY 00000009`], { cwd: dir, env: { ...env, ...extraEnv }, encoding: 'utf8' });
  const seed = () => {
    // 9 complete DAILY copies, 7 are kept: 2 copies (4 files) are candidates for deletion, in name order.
    for (let n = 1; n <= 9; n += 1) {
      const name = `ship11-DAILY-202612${String(n).padStart(2, '0')}T030000Z-0000000${n}`;
      publish(MAIN, name, { encrypted: Buffer.from('x'), outer: '{}' });
    }
  };

  test('a failed delete of the second file of a pair returns an error, deletes nothing further and reports no success', () => {
    seed();
    const run = retention({ FAKE_RCLONE_FAIL: 'deletefile:second' });
    assert.notEqual(run.status, 0, 'retention must return an error');
    assert.match(run.stdout + run.stderr, /retention STOPPED: could not remove/);
    assert.doesNotMatch(run.stdout + run.stderr, /retention: finished for DAILY/);
    const deletes = rcloneLog().split('\n').filter((line) => line.startsWith('deletefile'));
    assert.equal(deletes.length, 2, 'exactly two delete attempts: the first succeeded, the second failed, nothing after it');
    assert.equal(readdirSync(folder(MAIN)).length, 9 * 2 - 1, 'the first deleted file is gone and nothing else was removed');
  });

  test('without a failure the same retention succeeds and removes the two oldest copies', () => {
    seed();
    const run = retention();
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readdirSync(folder(MAIN)).length, 7 * 2);
  });
});
