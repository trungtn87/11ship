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
    assert.match(read('ops/backup/restore-fetch.sh'), /BK_NAME_RE/);
    assert.match(read('ops/backup/backup_tools.py'), /KEEP = \{'HOURLY': 24,/);
  });

  test('the database accepts HOURLY, and its down migration refuses while hourly records exist', () => {
    const migration = read('database/migrations/1798588800000_backup-hourly-kind.sql');
    assert.match(migration, /CHECK \(kind IN \('HOURLY', 'DAILY', 'WEEKLY', 'PRE_MIGRATION', 'PRE_RESTORE', 'MANUAL'\)\)/);
    assert.match(migration, /-- Down Migration[\s\S]*WHERE kind = 'HOURLY'[\s\S]*RAISE EXCEPTION 'Down refused/);
  });
});

describe('retention of hourly copies on Drive', () => {
  const t0 = Date.UTC(2026, 11, 1, 0, 30);
  const retain = (listing, kind) => {
    const run = spawnSync(python, ['-I', join(root, 'ops/backup/backup_tools.py'), 'retention', kind], { input: JSON.stringify(listing), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.split(/\r?\n/).filter(Boolean).sort(); // Windows Python prints CRLF
  };
  const hourly = (from, to) => {
    const out = [];
    for (let i = from; i < to; i += 1) out.push(...copy('HOURLY', t0 - i * 3600_000, i + 1)); // i = 0 is the newest
    return out;
  };

  test('an HOURLY run keeps the newest 24 hourly copies and removes only the older hourly ones', () => {
    const listing = hourly(0, 30);
    const deleted = retain(listing, 'HOURLY');
    assert.deepEqual(deleted, hourly(24, 30).map((e) => e.Name).sort());
    assert.equal(deleted.length, 12, '6 hourly copies, each with its manifest; well under the 24-file cap of one run');
  });

  test('an HOURLY run never removes DAILY, WEEKLY, PRE_MIGRATION, PRE_RESTORE or MANUAL copies, even when they are over their own limits', () => {
    const others = [];
    for (let d = 0; d < 12; d += 1) others.push(...copy('DAILY', Date.UTC(2026, 10, 20) + d * 86400_000, 100 + d)); // 12 daily, keep 7
    for (let w = 0; w < 6; w += 1) others.push(...copy('WEEKLY', Date.UTC(2026, 9, 4) + w * 7 * 86400_000, 200 + w)); // 6 weekly, keep 4
    for (let p = 0; p < 3; p += 1) others.push(...copy('PRE_MIGRATION', Date.UTC(2026, 9, 1) + p * 86400_000, 300 + p)); // keep 1
    for (let r = 0; r < 4; r += 1) others.push(...copy('PRE_RESTORE', Date.UTC(2026, 9, 1) + r * 86400_000, 400 + r)); // keep 2
    for (let m = 0; m < 5; m += 1) others.push(...copy('MANUAL', Date.UTC(2026, 9, 1) + m * 86400_000, 500 + m)); // keep 3
    const deleted = retain([...hourly(0, 30), ...others], 'HOURLY');
    assert.deepEqual(deleted, hourly(24, 30).map((e) => e.Name).sort());
    assert.ok(deleted.every((n) => n.includes('-HOURLY-')), 'only HOURLY names may be deleted by an HOURLY run');
  });

  test('an HOURLY run never deletes the only complete copy left (an incomplete one does not count as a copy)', () => {
    const lone = copy('HOURLY', t0, 1);
    assert.deepEqual(retain(lone, 'HOURLY'), [], 'a single complete copy is never deleted');
    // Newest HOURLY bundle has no manifest yet (incomplete). The older complete copy is the only one that counts: nothing may be deleted.
    const newestIncomplete = { Name: `ship11-HOURLY-${stamp(t0 + 3600_000)}-00000002.tar.enc`, IsDir: false, Size: 1, Hashes: {} };
    assert.deepEqual(retain([newestIncomplete, ...lone], 'HOURLY'), [], 'the only complete copy survives an incomplete newer one');
  });

  test('retention refuses an unknown kind instead of guessing', () => {
    const run = spawnSync(python, ['-I', join(root, 'ops/backup/backup_tools.py'), 'retention', 'OTHER'], { input: '[]', encoding: 'utf8' });
    assert.notEqual(run.status, 0);
  });
});

describe('restore picks the newest complete copy across the two folders', () => {
  const MAIN = 'gdrive:11Ship-Backup';
  const HOURLY = 'gdrive:11Ship-Backup-Hourly';
  const t0 = Date.UTC(2026, 11, 1, 0, 30);
  const newest = (main, hourly) => {
    const sources = JSON.stringify([{ remote: MAIN, listing: main }, { remote: HOURLY, listing: hourly }]);
    const run = spawnSync(python, ['-I', join(root, 'ops/backup/backup_tools.py'), 'newest'], { input: sources, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };

  test('a HOURLY copy newer than the newest DAILY copy is chosen, from the hourly folder', () => {
    const daily = copy('DAILY', Date.UTC(2026, 11, 1, 0, 0), 900);
    const hourlyNewer = copy('HOURLY', t0, 1);
    assert.equal(newest(daily, hourlyNewer), `${HOURLY}\tship11-HOURLY-${stamp(t0)}-00000001.tar.enc`);
  });

  test('an empty or missing hourly folder falls back to the newest DAILY copy, without error', () => {
    const daily = copy('DAILY', Date.UTC(2026, 11, 1, 0, 0), 900);
    assert.equal(newest(daily, []), `${MAIN}\tship11-DAILY-${stamp(Date.UTC(2026, 11, 1, 0, 0))}-00000384.tar.enc`);
  });

  test('an incomplete newer copy (bundle without manifest) is never chosen', () => {
    const daily = copy('DAILY', Date.UTC(2026, 11, 1, 0, 0), 900);
    const hourlyIncomplete = [{ Name: `ship11-HOURLY-${stamp(t0)}-00000001.tar.enc`, IsDir: false, Size: 1, Hashes: {} }];
    assert.ok(newest(daily, hourlyIncomplete).startsWith(`${MAIN}\t`));
  });

  test('no complete copy anywhere gives no result, not a guess', () => {
    assert.equal(newest([], []), '');
  });

  test('restore-fetch and restore-drill read both folders; the hourly folder name is the default and is configurable', () => {
    const fetch = readFileSync(join(root, 'ops/backup/restore-fetch.sh'), 'utf8');
    assert.match(fetch, /BACKUP_REMOTE_HOURLY:-gdrive:11Ship-Backup-Hourly/);
    assert.match(fetch, /backup_tools\.py" newest|BK_TOOLS" newest/);
    assert.match(readFileSync(join(root, 'ops/backup/restore-drill.sh'), 'utf8'), /restore-fetch\.sh/);
    assert.match(readFileSync(join(root, 'ops/backup/backup.env.example'), 'utf8'), /^BACKUP_REMOTE_HOURLY=gdrive:11Ship-Backup-Hourly$/m);
  });

  test('a HOURLY upload and its retention are routed to the hourly folder; other kinds keep the main folder', () => {
    const backup = readFileSync(join(root, 'ops/backup/backup.sh'), 'utf8');
    assert.match(backup, /bk_in_kind_remote "\$kind" bk_upload_verify "\$file"/);
    assert.match(backup, /bk_in_kind_remote "\$kind" bk_remote_retention "\$kind"/);
    assert.match(backup, /bk_in_kind_remote "\$oldkind" bk_upload_verify "\$old"/);
    assert.match(readFileSync(join(root, 'ops/backup/lib.sh'), 'utf8'), /if \[\[ "\$kind" == "HOURLY" \]\]; then BACKUP_REMOTE="\$\{BACKUP_REMOTE_HOURLY:-gdrive:11Ship-Backup-Hourly\}"/);
  });
});
