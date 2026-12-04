import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

// M12-F: the backup and restore-rehearsal scripts. These checks need no database: syntax, and that the restore script refuses every target that is not a brand-new scratch
// database BEFORE it connects anywhere. The real dump/restore rehearsal is recorded in docs/evidence/m12/restore-rehearsal-20261023.txt.

const script = (name) => fileURLToPath(new URL(`../../ops/backup/${name}`, import.meta.url));

describe('ops/backup scripts', () => {
  test('are valid bash', () => {
    for (const name of ['backup.sh', 'restore-rehearsal.sh']) {
      assert.equal(spawnSync('bash', ['-n', script(name)]).status, 0, name);
    }
  });

  test('restore-rehearsal refuses a database name that is not a scratch name, before any connection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rehearsal-'));
    try {
      const file = join(dir, 'x.enc');
      const pass = join(dir, 'pass');
      writeFileSync(file, 'x');
      writeFileSync(pass, 'x');
      chmodSync(pass, 0o600);
      for (const name of ['ship11_staging', 'ship11_dev', 'ship11_test', 'postgres', 'ship11_restore_', 'ship11_restore_UPPER', 'ship11_restore_x; DROP DATABASE ship11_staging', 'ship11_verify_' + 'a'.repeat(40)]) {
        // The URL points nowhere: a refusal must happen first, so no connection is attempted.
        const result = spawnSync('bash', [script('restore-rehearsal.sh'), file, pass, 'postgres://nobody@127.0.0.1:1/postgres', name], { encoding: 'utf8' });
        assert.equal(result.status, 64, `${name}: ${result.stderr}`);
        assert.match(result.stderr, /not a scratch database name/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('backup refuses an unknown kind and a missing setting', () => {
    const env = { PATH: process.env.PATH, BACKUP_SOURCE_URL: 'x', BACKUP_SCRATCH_URL: 'x', BACKUP_PASSPHRASE_FILE: 'x', BACKUP_DIR: '/nonexistent-backup-dir' };
    assert.notEqual(spawnSync('bash', [script('backup.sh')], { env: { PATH: process.env.PATH }, encoding: 'utf8' }).status, 0);
    const result = spawnSync('bash', [script('backup.sh')], { env: { ...env, BACKUP_KIND: 'WHENEVER' }, encoding: 'utf8' });
    assert.equal(result.status, 64);
    assert.match(result.stderr, /unknown kind/);
  });

  test('backup records the release sourceSha or legacy SHA and leaves invalid values empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-release-'));
    try {
      const manifest = join(dir, 'RELEASE.json');
      const sha = 'ab'.repeat(20);
      // Capture the first INSERT, then stop backup.sh before it can start a dump.
      writeFileSync(join(dir, 'psql'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 42\n', { mode: 0o700 });
      const env = { PATH: dir + ':' + process.env.PATH, BACKUP_RELEASE_FILE: manifest,
        BACKUP_SOURCE_URL: 'unused', BACKUP_SCRATCH_URL: 'unused', BACKUP_DIR: dir };
      for (const [fields, expected] of [
        [{ sourceSha: sha.toUpperCase(), sha: '0'.repeat(40) }, sha],
        [{ sha }, sha], [{ commit: sha }, sha], [{}, ''],
        [{ sourceSha: sha.slice(1) }, ''], [{ sourceSha: sha + 'a' }, ''],
        [{ sourceSha: 'z'.repeat(40), sha }, ''], [{ sourceSha: [sha] }, ''],
      ]) {
        writeFileSync(manifest, JSON.stringify({ version: 'v1', ...fields }));
        const run = spawnSync('bash', [script('backup.sh')], { env, encoding: 'utf8' });
        assert.equal(run.status, 42, run.stderr);
        assert.ok(run.stdout.includes(`NULLIF('v1', ''), NULLIF('${expected}', '')`), run.stdout);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the schema version comes from app.pgmigrations when present, else public.pgmigrations, else NONE (never a psql error)', () => {
    // A stand-in for psql: answers the questions bk_schema_version asks and refuses anything else. No database is needed.
    const code = `
      source "${script('lib.sh')}"
      sql() {
        local q="\${*: -1}"
        case "$q" in
          *"'app.pgmigrations'"*) echo "$FAKE_HAS_APP" ;;
          *"'public.pgmigrations'"*) echo "$FAKE_HAS_PUBLIC" ;;
          *"FROM app.pgmigrations"*) echo "APP_HISTORY" ;;
          *"FROM public.pgmigrations"*) echo "PUBLIC_HISTORY" ;;
          *) echo "unexpected query: $q" >&2; exit 1 ;;
        esac
      }
      bk_schema_version
    `;
    const run = (app, pub) => spawnSync('bash', ['-c', code], { env: { PATH: process.env.PATH, FAKE_HAS_APP: app, FAKE_HAS_PUBLIC: pub }, encoding: 'utf8' });
    const onVps = run('t', 'f');
    assert.equal(onVps.status, 0, onVps.stderr);
    assert.equal(onVps.stdout.trim(), 'APP_HISTORY');
    const local = run('f', 't');
    assert.equal(local.status, 0, local.stderr);
    assert.equal(local.stdout.trim(), 'PUBLIC_HISTORY');
    const empty = run('f', 'f');
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(empty.stdout.trim(), 'NONE');
  });

  test('an earlier run verified on Drive is reported to M13 with its own run id, kind, size and finish time; a failed send is best-effort', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oldcopy-'));
    try {
      const file = join(dir, 'ship11-DAILY-20261127T031000Z-abcdef12.tar.enc');
      writeFileSync(file, 'x'.repeat(1234));
      const key = join(dir, 'key');
      writeFileSync(key, 'not-a-real-key');
      const capture = join(dir, 'body.json');
      // A stand-in for curl: records the JSON sent with --data and returns FAKE_CURL_RC.
      const code = `
        source "${script('lib.sh')}"
        curl() { local prev=""; for a in "$@"; do if [[ "$prev" == --data ]]; then printf '%s' "$a" > "$CAPTURE"; fi; prev="$a"; done; cat >/dev/null; return "\${FAKE_CURL_RC:-0}"; }
        bk_report_old_copy "$FILE" "0b7c2f1e-5a2d-4c9e-9f10-1a2b3c4d5e6f" "2026-11-27T03:10:00.000Z"
      `;
      const env = { PATH: process.env.PATH, FILE: file, CAPTURE: capture, BACKUP_OPS_URL: 'https://ops.invalid/v1/ops/ingest/backup', BACKUP_INGEST_KEY_FILE: key };
      const sent = spawnSync('bash', ['-c', code], { env, encoding: 'utf8' });
      assert.equal(sent.status, 0, sent.stderr);
      assert.deepEqual(JSON.parse(readFileSync(capture, 'utf8')), {
        kind: 'BACKUP',
        ok: true,
        finished_at: '2026-11-27T03:10:00.000Z',
        size_bytes: 1234,
        run_id: '0b7c2f1e-5a2d-4c9e-9f10-1a2b3c4d5e6f',
        backup_kind: 'DAILY',
      });
      const failed = spawnSync('bash', ['-c', code], { env: { ...env, FAKE_CURL_RC: '22' }, encoding: 'utf8' });
      assert.equal(failed.status, 0, failed.stderr);
      assert.match(failed.stderr, /M13 report could not be sent/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an error while preparing or sending the report of an earlier copy (stat or JSON) never ends the script; the current run report is still sent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oldcopy-err-'));
    try {
      const good = join(dir, 'ship11-DAILY-20261127T031000Z-abcdef12.tar.enc');
      writeFileSync(good, 'x'.repeat(10));
      const key = join(dir, 'key');
      writeFileSync(key, 'k');
      const capture = join(dir, 'capture.txt');
      const realPython = process.env.REAL_PYTHON3 ?? spawnSync('bash', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
      // A python3 stand-in (a bash function, so it works on every platform): it fails only while building the report of the EARLIER run (its JSON step).
      const code = `
        set -euo pipefail
        source "${script('lib.sh')}"
        python3() { case "$*" in *"$FAIL_RUN"*) return 3 ;; esac; "$REAL_PYTHON3" "$@"; }
        curl() { local prev=""; for a in "$@"; do if [[ "$prev" == --data ]]; then printf '%s\\n' "$a" >> "$CAPTURE"; fi; prev="$a"; done; cat >/dev/null; return 0; }
        bk_report_old_copy "$OLD" "$OLD_RUN" "2026-11-27T03:10:00.000Z"
        echo STILL_RUNNING
        bk_report BACKUP true 10 "" "$CUR_RUN" DAILY
        echo CURRENT_SENT
      `;
      const base = { PATH: process.env.PATH, REAL_PYTHON3: realPython, CAPTURE: capture, CUR_RUN: '00000000-0000-4000-8000-000000000002', OLD_RUN: '00000000-0000-4000-8000-000000000001', FAIL_RUN: '00000000-0000-4000-8000-000000000001', BACKUP_OPS_URL: 'https://ops.invalid/x', BACKUP_INGEST_KEY_FILE: key };
      // (a) the JSON step of the earlier report fails
      const jsonFail = spawnSync('bash', ['-c', code], { env: { ...base, OLD: good }, encoding: 'utf8' });
      assert.equal(jsonFail.status, 0, jsonFail.stderr);
      assert.match(jsonFail.stdout, /STILL_RUNNING[\s\S]*CURRENT_SENT/);
      assert.ok(jsonFail.stderr.includes('M13 report not built (BACKUP): nothing sent'), jsonFail.stderr);
      const sentJson = readFileSync(capture, 'utf8');
      assert.match(sentJson, new RegExp(base.CUR_RUN));
      assert.doesNotMatch(sentJson, new RegExp(base.OLD_RUN));
      rmSync(capture, { force: true });
      // (b) stat fails: the earlier copy is not on disk any more (no python failure here)
      const statFail = spawnSync('bash', ['-c', code], { env: { ...base, FAIL_RUN: 'never-matches', OLD: join(dir, 'missing.tar.enc') }, encoding: 'utf8' });
      assert.equal(statFail.status, 0, statFail.stderr);
      assert.match(statFail.stdout, /CURRENT_SENT/);
      assert.match(statFail.stderr, /its size is unreadable/);
      assert.match(readFileSync(capture, 'utf8'), new RegExp(base.CUR_RUN));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an earlier copy without a stored finish time is not reported, and no current time is invented for it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oldcopy-null-'));
    try {
      const file = join(dir, 'ship11-DAILY-20261127T031000Z-abcdef12.tar.enc');
      writeFileSync(file, 'x'.repeat(10));
      const key = join(dir, 'key');
      writeFileSync(key, 'k');
      const capture = join(dir, 'capture.txt');
      const code = `
        set -euo pipefail
        source "${script('lib.sh')}"
        curl() { local prev=""; for a in "$@"; do if [[ "$prev" == --data ]]; then printf '%s\\n' "$a" >> "$CAPTURE"; fi; prev="$a"; done; cat >/dev/null; return 0; }
        bk_report_old_copy "$OLD" "$OLD_RUN" ""
        bk_report_old_copy "$OLD" "$OLD_RUN" "not-a-time"
        echo DONE
      `;
      const env = { PATH: process.env.PATH, OLD: file, OLD_RUN: '00000000-0000-4000-8000-000000000001', CAPTURE: capture, BACKUP_OPS_URL: 'https://ops.invalid/x', BACKUP_INGEST_KEY_FILE: key };
      const result = spawnSync('bash', ['-c', code], { env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /DONE/);
      assert.equal(result.stderr.match(/finish time is missing/g)?.length, 2);
      assert.equal(existsSync(capture), false, 'nothing was sent to M13');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the retry loop reports the earlier run after it is verified, with the finish time read before the record is overwritten', () => {
    const backup = readFileSync(script('backup.sh'), 'utf8');
    const read = backup.indexOf('oldfin="$(sql -c "SELECT to_char(finished_at');
    const verified = backup.indexOf('ok_offsite "$oldid"');
    const report = backup.indexOf('bk_report_old_copy "$old" "$oldid" "$oldfin"');
    assert.ok(read > 0 && verified > read && report > verified, `order: read=${read} verified=${verified} report=${report}`);
  });

  test('backup and verify both use the same migration-history rule (verify.sql is run by psql on the scratch database)', async () => {
    const { readFileSync } = await import('node:fs');
    const verify = readFileSync(script('verify.sql'), 'utf8');
    assert.match(verify, /to_regclass\('app\.pgmigrations'\)/);
    assert.match(verify, /\\if :has_app_migrations\b/);
    assert.match(verify, /FROM app\.pgmigrations/);
    assert.match(verify, /FROM public\.pgmigrations/);
    const backup = readFileSync(script('backup.sh'), 'utf8');
    assert.match(backup, /schema_version="\$\(bk_schema_version\)"/);
    assert.doesNotMatch(backup, /FROM public\.pgmigrations/);
  });

  test('the rehearsal seed refuses to run outside a rehearsal database', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(script('seed-rehearsal-data.sql'), 'utf8');
    assert.match(sql, /current_database\(\) !~ '\^ship11_rehearsal_/);
    assert.ok(sql.indexOf('REFUSED') < sql.indexOf('session_replication_role'), 'the guard comes before anything is written');
  });
});
