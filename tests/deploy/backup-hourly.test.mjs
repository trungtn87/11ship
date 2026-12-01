import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

// M12 hourly copies (RPO 1 hour). The hourly run is the SAME job (backup.sh) with kind HOURLY; these tests pin the schedule, the unit, the retention of 24 hourly copies
// next to the existing daily/weekly chains, and that every place which lists the kinds knows HOURLY. The Python retention is run for real (no Drive is contacted).

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
// Python 3 command: `python3` on Linux (CI); on Windows set BACKUP_PYTHON=python.
const python = process.env.BACKUP_PYTHON || 'python3';

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const id = (n) => n.toString(16).padStart(8, '0');
const copy = (kind, ms, n) => {
  const name = `ship11-${kind}-${stamp(ms)}-${id(n)}`;
  return [
    { Name: `${name}.tar.enc`, IsDir: false, Size: 1024, Hashes: { md5: 'a'.repeat(32) } },
    { Name: `${name}.manifest.json`, IsDir: false, Size: 300, Hashes: { md5: 'b'.repeat(32) } },
  ];
};

describe('hourly backup unit and schedule', () => {
  test('the hourly timer runs at minute 30 Vietnam time and the daily 03:00 timer is unchanged', () => {
    const hourly = read('ops/vinahost/11ship-backup-hourly.timer');
    assert.match(hourly, /^OnCalendar=\*-\*-\* \*:30:00 Asia\/Ho_Chi_Minh$/m);
    assert.match(hourly, /^Persistent=true$/m);
    assert.match(hourly, /^Unit=11ship-backup-hourly\.service$/m);
    assert.doesNotMatch(hourly.match(/^OnCalendar=.*$/m)[0], /03:00/, 'the hourly timer must not collide with the daily 03:00 run');
    assert.match(read('ops/vinahost/11ship-backup.timer'), /^OnCalendar=\*-\*-\* 03:00:00 Asia\/Ho_Chi_Minh$/m);
  });

  test('the hourly service is the same job with kind HOURLY, a one-hour timeout and no secret in its text', () => {
    const service = read('ops/vinahost/11ship-backup-hourly.service');
    assert.match(service, /^Type=oneshot$/m);
    assert.match(service, /^Environment=BACKUP_KIND=HOURLY$/m);
    assert.match(service, /^Environment=BACKUP_TRIGGER=TIMER$/m);
    assert.match(service, /^ExecStart=\/opt\/11ship\/tools\/backup\/backup\.sh$/m);
    assert.match(service, /^TimeoutStartSec=1h$/m);
    assert.match(service, /^LoadCredentialEncrypted=backup-passphrase:\/etc\/11ship\/backup\/passphrase\.cred$/m);
    assert.doesNotMatch(service, /PASSPHRASE=[^%]|refresh_token|BEGIN [A-Z ]*PRIVATE KEY|ya29\./);
  });
});

describe('every place that lists the backup kinds knows HOURLY', () => {
  test('the job, the name guards and the restore fetch accept HOURLY', () => {
    assert.match(read('ops/backup/backup.sh'), /case "\$kind" in HOURLY\|DAILY\|/);
    assert.match(read('ops/backup/lib.sh'), /\^ship11-\(HOURLY\|DAILY\|/);
    assert.match(read('ops/backup/restore-fetch.sh'), /ship11-\(HOURLY\|DAILY\|/);
    assert.match(read('ops/backup/backup_tools.py'), /KEEP = \{'HOURLY': 24,/);
  });

  test('the database accepts HOURLY, and its down migration refuses while hourly records exist', () => {
    const migration = read('database/migrations/1798588800000_backup-hourly-kind.sql');
    assert.match(migration, /CHECK \(kind IN \('HOURLY', 'DAILY', 'WEEKLY', 'PRE_MIGRATION', 'PRE_RESTORE', 'MANUAL'\)\)/);
    assert.match(migration, /-- Down Migration[\s\S]*WHERE kind = 'HOURLY'[\s\S]*RAISE EXCEPTION 'Down refused/);
  });
});

describe('retention of hourly copies on Drive', () => {
  test('keeps the newest 24 hourly copies, removes only the older hourly ones, and leaves the daily chain alone', () => {
    const t0 = Date.UTC(2026, 11, 1, 0, 30);
    const listing = [];
    for (let i = 0; i < 30; i += 1) listing.push(...copy('HOURLY', t0 - i * 3600_000, i + 1)); // 30 hours of hourly copies, i = 0 is the newest
    for (let d = 0; d < 8; d += 1) listing.push(...copy('DAILY', Date.UTC(2026, 10, 20) + d * 86400_000, 100 + d)); // 8 daily copies: one more than the 7 kept
    const run = spawnSync(python, ['-I', join(root, 'ops/backup/backup_tools.py'), 'retention'], { input: JSON.stringify(listing), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const deleted = run.stdout.split(/\r?\n/).filter(Boolean).sort(); // Windows Python prints CRLF

    const expectedHourly = [];
    for (let i = 24; i < 30; i += 1) expectedHourly.push(...copy('HOURLY', t0 - i * 3600_000, i + 1).map((e) => e.Name));
    const expectedDaily = copy('DAILY', Date.UTC(2026, 10, 20), 100).map((e) => e.Name);
    assert.deepEqual(deleted, [...expectedHourly, ...expectedDaily].sort());
    assert.equal(deleted.length, 14, '6 hourly + 1 daily copy, each with its manifest; well under the 24-file cap of one run');
  });
});
