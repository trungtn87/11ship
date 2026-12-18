import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const script = (name) => fileURLToPath(new URL(`../../ops/backup/${name}`, import.meta.url));

describe('ops/backup scripts', () => {
  test('are valid bash', () => {
    for (const name of ['backup.sh', 'restore-rehearsal.sh', 'restore-drill.sh', 'lib.sh']) {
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
      const jsonFail = spawnSync('bash', ['-c', code], { env: { ...base, OLD: good }, encoding: 'utf8' });
      assert.equal(jsonFail.status, 0, jsonFail.stderr);
      assert.match(jsonFail.stdout, /STILL_RUNNING[\s\S]*CURRENT_SENT/);
      assert.ok(jsonFail.stderr.includes('M13 report not built (BACKUP): nothing sent'), jsonFail.stderr);
      const sentJson = readFileSync(capture, 'utf8');
      assert.match(sentJson, new RegExp(base.CUR_RUN));
      assert.doesNotMatch(sentJson, new RegExp(base.OLD_RUN));
      rmSync(capture, { force: true });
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

  const verifyOutput = (overrides = {}) => Object.entries({
    schema_version: '1799452800000_x',
    users: '3',
    audit_logs: '10',
    wallet_ledger_entries: '4',
    wallets: '2',
    ledger_wallet_difference_vnd: '0',
    shop_wallets: '2',
    shop_wallet_ledger_entries: '5',
    shop_ledger_wallet_difference_vnd: '0',
    shop_wallet_balance_vs_last_ledger_row_mismatches: '0',
    shop_wallet_ledger_sum_vs_balance_mismatches: '0',
    orders: '7',
    deliveries: '6',
    open_holds: '0',
    ...overrides,
  }).map(([key, value]) => key + '|' + value).join('\n');

  const walletCheck = (output) => spawnSync('bash', ['-c', 'source "' + script('lib.sh') + '"; bk_wallet_check "$OUT"; rc=$?; echo "rc=$rc code=$BK_WALLET_ERR"'], { env: { PATH: process.env.PATH, OUT: output }, encoding: 'utf8' }).stdout.trim();

  test('the shared wallet check passes only when driver and shop totals and the shop mismatch count are all zero', () => {
    assert.equal(walletCheck(verifyOutput()), 'rc=0 code=');
    assert.equal(walletCheck(verifyOutput({ shop_wallets: '0', shop_wallet_ledger_entries: '0' })), 'rc=0 code=');
  });

  test('a shop wallet that differs from its ledger fails with VERIFY_SHOP_LEDGER_DIFFERENCE', () => {
    assert.equal(walletCheck(verifyOutput({ shop_ledger_wallet_difference_vnd: '-50000' })), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
    assert.equal(walletCheck(verifyOutput({ shop_ledger_wallet_difference_vnd: '1' })), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  test('two offsetting shop errors (total zero, mismatches not zero) still fail', () => {
    assert.equal(walletCheck(verifyOutput({ shop_ledger_wallet_difference_vnd: '0', shop_wallet_balance_vs_last_ledger_row_mismatches: '2' })), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  const sqlStdout = (name) => readFileSync(fileURLToPath(new URL('./fixtures/verify-sql-postgres16-' + name + '.stdout', import.meta.url)), 'utf8');
  const shopLines = (stdout) => Object.fromEntries(stdout.split('\n').filter((line) => line.startsWith('shop_')).map((line) => line.split('|')));

  test('the captured Postgres outputs carry the values their data produces', () => {
    assert.deepEqual(shopLines(sqlStdout('healthy')), { shop_wallets: '2', shop_wallet_ledger_entries: '3', shop_ledger_wallet_difference_vnd: '0', shop_wallet_balance_vs_last_ledger_row_mismatches: '0', shop_wallet_ledger_sum_vs_balance_mismatches: '0' });
    assert.deepEqual(shopLines(sqlStdout('empty')), { shop_wallets: '0', shop_wallet_ledger_entries: '0', shop_ledger_wallet_difference_vnd: '0', shop_wallet_balance_vs_last_ledger_row_mismatches: '0', shop_wallet_ledger_sum_vs_balance_mismatches: '0' });
    assert.deepEqual(shopLines(sqlStdout('tables-absent')), shopLines(sqlStdout('empty')));
    assert.deepEqual(shopLines(sqlStdout('offsetting-wallets')), { shop_wallets: '2', shop_wallet_ledger_entries: '3', shop_ledger_wallet_difference_vnd: '0', shop_wallet_balance_vs_last_ledger_row_mismatches: '0', shop_wallet_ledger_sum_vs_balance_mismatches: '2' });
    assert.deepEqual(shopLines(sqlStdout('positive-balance-no-ledger')), { shop_wallets: '1', shop_wallet_ledger_entries: '0', shop_ledger_wallet_difference_vnd: '-500', shop_wallet_balance_vs_last_ledger_row_mismatches: '0', shop_wallet_ledger_sum_vs_balance_mismatches: '1' });
  });

  test('two shop wallets with opposite per-wallet errors fail although the system total and the last-row check are zero (real Postgres output)', () => {
    assert.equal(walletCheck(sqlStdout('offsetting-wallets')), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  test('a shop wallet with a positive balance and no ledger rows fails (real Postgres output)', () => {
    assert.equal(walletCheck(sqlStdout('positive-balance-no-ledger')), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  test('healthy, empty and both-tables-absent results from a real Postgres pass', () => {
    for (const name of ['healthy', 'empty', 'tables-absent']) assert.equal(walletCheck(sqlStdout(name)), 'rc=0 code=', name);
  });

  test('a missing or empty per-wallet sum value fails the shell check', () => {
    assert.equal(walletCheck(verifyOutput().replace(/^shop_wallet_ledger_sum_vs_balance_mismatches\|0\n/m, '')), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
    assert.equal(walletCheck(verifyOutput({ shop_wallet_ledger_sum_vs_balance_mismatches: '' })), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  test('verify.sql stops with an error when only one of the two shop wallet tables exists, in both directions, before the compatibility zeros', () => {
    const verify = readFileSync(script('verify.sql'), 'utf8');
    assert.match(verify, /SELECT :'has_shop_wallets_table' <> :'has_shop_ledger_table' AS shop_tables_partial \\gset/);
    const guard = verify.indexOf('\\if :shop_tables_partial');
    assert.ok(guard > 0);
    assert.match(verify.slice(guard, verify.indexOf('\\endif', guard)), /RAISE EXCEPTION 'SHOP_WALLET_TABLES_INCOMPLETE/);
    assert.ok(guard < verify.indexOf('\\if :has_shop_wallets\n'));
    const [present, absent] = verify.split('\\if :has_shop_wallets\n')[1].split('\\else\n');
    assert.match(present, /'shop_wallet_ledger_sum_vs_balance_mismatches\|' \|\| count\(\*\)/);
    assert.match(present, /COALESCE\(\(SELECT sum\(l\.delta_vnd\) FROM app\.shop_wallet_ledger_entries l WHERE l\.wallet_id = w\.wallet_id\), 0\) <> w\.balance_vnd/);
    assert.ok(absent.includes("'shop_wallet_ledger_sum_vs_balance_mismatches|0'"));
  });

  test('a driver wallet difference keeps its own code, and a missing or empty value never counts as zero', () => {
    assert.equal(walletCheck(verifyOutput({ ledger_wallet_difference_vnd: '100' })), 'rc=1 code=VERIFY_LEDGER_DIFFERENCE');
    assert.equal(walletCheck(''), 'rc=1 code=VERIFY_LEDGER_DIFFERENCE');
    assert.equal(walletCheck(verifyOutput().replace(/^shop_wallet_balance_vs_last_ledger_row_mismatches\|0\n/m, '')), 'rc=1 code=VERIFY_SHOP_LEDGER_DIFFERENCE');
  });

  test('verify.sql reports the shop wallet lines, and prints zeros when the shop wallet tables do not exist (an older backup)', () => {
    const verify = readFileSync(script('verify.sql'), 'utf8');
    assert.match(verify, /to_regclass\('app\.shop_wallets'\) IS NOT NULL AS has_shop_wallets_table, to_regclass\('app\.shop_wallet_ledger_entries'\) IS NOT NULL AS has_shop_ledger_table \\gset/);
    const [present, absent] = verify.split('\\if :has_shop_wallets\n')[1].split('\\else\n');
    for (const key of ['shop_wallets', 'shop_wallet_ledger_entries', 'shop_ledger_wallet_difference_vnd', 'shop_wallet_balance_vs_last_ledger_row_mismatches']) {
      assert.ok(present.includes("'" + key + "|'"), key + ' computed when the tables exist');
      assert.ok(absent.includes("'" + key + "|0'"), key + ' is 0 when the tables are missing');
    }
    assert.match(present, /sum\(delta_vnd\) FROM app\.shop_wallet_ledger_entries/);
    assert.match(present, /sum\(balance_vnd\) FROM app\.shop_wallets/);
    assert.match(present, /ORDER BY l\.sequence_no DESC LIMIT 1/);
    assert.match(present, /w\.balance_vnd <> last_row\.balance_after_vnd/);
    assert.ok(absent.includes('\\endif'));
  });

  test('backup.sh runs the shared wallet check right after the driver-ledger checks and fails with the code it returns', () => {
    const backup = readFileSync(script('backup.sh'), 'utf8');
    assert.match(backup, /bk_wallet_check "\$verify" \|\| check_fail "\$BK_WALLET_ERR"/);
    assert.ok(backup.indexOf('VERIFY_LEDGER_COUNT') < backup.indexOf('bk_wallet_check "$verify"'));
    assert.ok(backup.indexOf('bk_wallet_check "$verify"') < backup.indexOf('note="restored into scratch DB'));
  });

  describe('restore-drill.sh with a stubbed fetch and rehearsal', () => {
    const runDrill = (rehearsal) => {
      const dir = mkdtempSync(join(tmpdir(), 'drill-'));
      try {
        const bin = join(dir, 'bin');
        const ops = join(dir, 'ops');
        mkdirSync(bin);
        mkdirSync(ops);
        for (const name of ['restore-drill.sh', 'lib.sh', 'backup_tools.py']) copyFileSync(script(name), join(ops, name));
        writeFileSync(join(ops, 'restore-fetch.sh'), '#!/usr/bin/env bash\nmkdir -p "$2"\n: >"$2/ship11-DAILY-20261201T000000Z-abcdef12.tar.enc"\necho "FETCHED ship11-DAILY-20261201T000000Z-abcdef12 ok"\n', { mode: 0o700 });
        writeFileSync(join(ops, 'restore-rehearsal.sh'), '#!/usr/bin/env bash\nif [[ "$STUB_REHEARSAL_FAIL" == 1 ]]; then echo "pg_restore: boom" >&2; exit 1; fi\nprintf "%s\\n" "$STUB_REHEARSAL_OUTPUT"\n', { mode: 0o700 });
        writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
        writeFileSync(join(bin, 'rclone'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
        writeFileSync(join(bin, 'curl'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = --data ]; then printf "%s\\n" "$2" >>"$CAPTURE"; fi; shift; done\ncat >/dev/null\nexit 0\n', { mode: 0o700 });
        writeFileSync(join(dir, 'rclone.conf'), 'x');
        writeFileSync(join(dir, 'key'), 'k');
        writeFileSync(join(dir, 'pass'), 'p');
        mkdirSync(join(dir, 'spool'));
        const env = {
          PATH: bin + delimiter + process.env.PATH,
          BACKUP_DIR: join(dir, 'spool'),
          BACKUP_SCRATCH_URL: 'postgres://unused',
          BACKUP_PASSPHRASE_FILE: join(dir, 'pass'),
          BACKUP_REMOTE: 'gdrive:x',
          BACKUP_RCLONE_CONFIG: join(dir, 'rclone.conf'),
          BACKUP_OPS_URL: 'https://ops.invalid/x',
          BACKUP_INGEST_KEY_FILE: join(dir, 'key'),
          CAPTURE: join(dir, 'capture.txt'),
          ...rehearsal,
        };
        const result = spawnSync('bash', [join(ops, 'restore-drill.sh')], { env, encoding: 'utf8' });
        const reports = existsSync(env.CAPTURE) ? readFileSync(env.CAPTURE, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
        return { status: result.status, stdout: result.stdout, stderr: result.stderr, reports };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test('a clean restore keeps the old behaviour: exit 0, the rehearsal output is printed and RESTORE_TEST succeeds', () => {
      const out = runDrill({ STUB_REHEARSAL_OUTPUT: verifyOutput() });
      assert.equal(out.status, 0, out.stderr);
      assert.ok(out.stdout.includes('shop_wallet_balance_vs_last_ledger_row_mismatches|0'));
      assert.equal(out.reports.length, 1);
      assert.equal(out.reports[0].kind, 'RESTORE_TEST');
      assert.equal(out.reports[0].ok, true);
      assert.equal(out.reports[0].detail_code, undefined);
    });

    test('a restore from a backup without shop wallet tables (all zeros) still passes', () => {
      const out = runDrill({ STUB_REHEARSAL_OUTPUT: verifyOutput({ shop_wallets: '0', shop_wallet_ledger_entries: '0' }) });
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.reports[0].ok, true);
    });

    for (const [label, overrides] of [
      ['a shop wallet differs from its ledger', { shop_ledger_wallet_difference_vnd: '-1' }],
      ['shop errors offset each other', { shop_wallet_balance_vs_last_ledger_row_mismatches: '2' }],
      ['a driver wallet differs from its ledger', { ledger_wallet_difference_vnd: '5' }],
    ]) {
      test('the drill fails with VERIFY_LEDGER_DIFFERENCE when ' + label, () => {
        const out = runDrill({ STUB_REHEARSAL_OUTPUT: verifyOutput(overrides) });
        assert.equal(out.status, 1);
        assert.match(out.stderr, /drill FAILED for .*wallet and ledger totals differ/);
        assert.equal(out.reports.length, 1);
        assert.equal(out.reports[0].kind, 'RESTORE_TEST');
        assert.equal(out.reports[0].ok, false);
        assert.equal(out.reports[0].detail_code, 'VERIFY_LEDGER_DIFFERENCE');
      });
    }

    test('a rehearsal that fails midway is still reported as VERIFY_RESTORE', () => {
      const out = runDrill({ STUB_REHEARSAL_FAIL: '1', STUB_REHEARSAL_OUTPUT: verifyOutput() });
      assert.equal(out.status, 1);
      assert.equal(out.reports.length, 1);
      assert.equal(out.reports[0].ok, false);
      assert.equal(out.reports[0].detail_code, 'VERIFY_RESTORE');
    });

    test('running it a second time gives the same result', () => {
      for (const rehearsal of [{ STUB_REHEARSAL_OUTPUT: verifyOutput() }, { STUB_REHEARSAL_OUTPUT: verifyOutput({ shop_ledger_wallet_difference_vnd: '9' }) }]) {
        const strip = ({ reports, ...rest }) => ({ ...rest, reports: reports.map(({ finished_at, ...r }) => r), stderr: rest.stderr.replace(/^\S+ /gm, '') });
        assert.deepEqual(strip(runDrill(rehearsal)), strip(runDrill(rehearsal)));
      }
    });
  });

  test('the rehearsal seed refuses to run outside a rehearsal database', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(script('seed-rehearsal-data.sql'), 'utf8');
    assert.match(sql, /current_database\(\) !~ '\^ship11_rehearsal_/);
    assert.ok(sql.indexOf('REFUSED') < sql.indexOf('session_replication_role'), 'the guard comes before anything is written');
  });
});
