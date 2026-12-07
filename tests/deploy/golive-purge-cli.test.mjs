// Go-live data purge (issue #439): the command line gates that run BEFORE any connection. No database, no network.
// The behaviour against a real PostgreSQL (dry run, execute, rollback, idempotent re-run) is tests/integration/golive-purge.int.spec.ts.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { main, parseArgs, readLine } = require('../../scripts/golive-purge.js');
const { PurgeError } = require('../../scripts/lib/golive-purge.js');
const policy = require('../../scripts/lib/golive-purge-policy.js');

const GOOD_ENV = {
  APP_ENV: 'production',
  DB_REMOTE_TARGET: 'SELF_HOSTED',
  MIGRATION_DATABASE_URL: 'postgres://ship11_migrator:pw@localhost:5432/ship11_staging',
  DATABASE_URL: 'postgres://ship11_app:pw2@localhost:5432/ship11_staging',
  MIGRATION_CONFIRM_TARGET: 'localhost:5432/ship11_staging',
  DB_SSL_CA_FILE: '/nonexistent',
};
const run = async (argv, env, deps) => {
  const lines = [];
  const code = await main({ argv, env, deps, out: (l) => lines.push(l), err: (l) => lines.push(l), ask: async () => '' });
  return { code, text: lines.join('\n') };
};
// A fake that must never be reached: it throws if the command tries to connect.
const noConnectDeps = {
  resolveDatabaseTls: () => ({ ok: true, tls: { ca: 'x' } }),
  safeErrorCode: () => 'X',
  createClient: () => {
    throw new Error('connected although a gate should have refused');
  },
};

describe('golive-purge command gates', () => {
  test('the default mode is a dry run; only --execute asks for more', () => {
    assert.equal(parseArgs([]).execute, false);
    assert.equal(parseArgs(['--execute']).execute, true);
    assert.match(parseArgs(['--force']).problem, /unknown argument/);
    assert.match(parseArgs(['--confirm', 'x']).problem, /unknown argument/); // the confirmation is typed, never an argument
  });

  test('refuses an unknown argument', async () => {
    const result = await run(['--yes'], GOOD_ENV, noConnectDeps);
    assert.equal(result.code, 1);
    assert.match(result.text, /unknown argument/);
  });

  test('refuses anything but APP_ENV=production', async () => {
    for (const appEnv of ['staging', 'test', undefined]) {
      const result = await run([], { ...GOOD_ENV, APP_ENV: appEnv }, noConnectDeps);
      assert.equal(result.code, 1);
      assert.match(result.text, /APP_ENV must be production/);
    }
  });

  test('refuses when the compiled application is missing', async () => {
    const result = await run([], GOOD_ENV, null);
    assert.equal(result.code, 1);
    assert.match(result.text, /npm run build/);
  });

  test('refuses another database role, host or the Supabase path, before connecting', async () => {
    for (const env of [
      { ...GOOD_ENV, MIGRATION_DATABASE_URL: 'postgres://ship11_app:pw@localhost:5432/ship11_staging' },
      { ...GOOD_ENV, MIGRATION_DATABASE_URL: 'postgres://ship11_migrator:pw@db.example.com:5432/ship11_staging' },
      { ...GOOD_ENV, DB_REMOTE_TARGET: undefined },
    ]) {
      const result = await run([], env, noConnectDeps);
      assert.equal(result.code, 1, result.text);
    }
  });

  test('refuses without the typed target in MIGRATION_CONFIRM_TARGET', async () => {
    const result = await run([], { ...GOOD_ENV, MIGRATION_CONFIRM_TARGET: undefined }, noConnectDeps);
    assert.equal(result.code, 1);
    assert.match(result.text, /MIGRATION_CONFIRM_TARGET/);
  });

  test('never prints the database password', async () => {
    const result = await run([], { ...GOOD_ENV, MIGRATION_CONFIRM_TARGET: undefined }, noConnectDeps);
    assert.ok(!result.text.includes('pw'));
  });
});

describe('golive-purge confirmation prompt (real readline over a stream)', () => {
  const typeInto = async (write) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const answer = readLine('> ', stdin, stdout);
    write(stdin);
    return answer;
  };
  test('returns the typed line (the exact phrase), not an empty string', async () => {
    assert.equal(await typeInto((s) => s.write('WIPE x KEEP SYSTEM 12345678' + String.fromCharCode(10))), 'WIPE x KEEP SYSTEM 12345678');
  });
  test('returns a wrong line as typed, and strips a CRLF', async () => {
    assert.equal(await typeInto((s) => s.write('wrong' + String.fromCharCode(13, 10))), 'wrong');
  });
  test('a last line without a newline before EOF is still the answer', async () => {
    assert.equal(await typeInto((s) => s.end('no newline')), 'no newline');
  });
  test('EOF without any input resolves to the empty string', async () => {
    assert.equal(await typeInto((s) => s.end()), '');
  });
});

// A scripted engine: the command line logic after the transaction, without any database.
const fakeClient = () => ({ connect: async () => undefined, on() {}, end: async () => undefined, query: async () => ({ rows: [{}] }) });
const SYSTEM_ID = '11111111-2222-3333-4444-555555555555';
const identityDeps = {
  resolveDatabaseTls: () => ({ ok: true, tls: { ca: 'x' } }),
  safeErrorCode: () => 'E_REPORT',
  createClient: fakeClient,
};
const scriptedEngine = (over = {}) => ({
  checkBackupFreshness: async () => ({ ok: true, ageMinutes: 3, backupId: 'abcdef12-0000-0000-0000-000000000000', source: 'backup_records' }),
  buildPlan: async () => ({ system: { userId: SYSTEM_ID } }),
  purge: async () => ({ mode: 'execute', summary: { wipeRows: 1 }, committed: true }),
  finalReport: async () => ({ rows: [{ table: 'users', rows: 1 }], systemLogin: { structureOk: true, signInTested: false, checks: 'c', sessionsLeft: 0 } }),
  ...over,
});
const identityOk = async () => undefined;
describe('golive-purge after the transaction', () => {
  const phrase = `WIPE localhost:5432/ship11_staging KEEP SYSTEM ${SYSTEM_ID.slice(0, 8)}`;
  const exec = async (engine, argv = ['--execute']) => {
    const lines = [];
    const code = await main({ argv, env: GOOD_ENV, deps: identityDeps, engine, identity: identityOk, out: (l) => lines.push(l), err: (l) => lines.push(l), ask: async () => phrase });
    return { code, text: lines.join(String.fromCharCode(10)) };
  };
  test('hands the engine the FULL confirmed SYSTEM id and the approved backup', async () => {
    let seen;
    const result = await exec(scriptedEngine({ purge: async (_c, options) => ((seen = options), { mode: 'execute', summary: {}, committed: true }) }));
    assert.equal(result.code, 0, result.text);
    assert.equal(seen.systemUserId, SYSTEM_ID);
    assert.equal(seen.backup.backupId, 'abcdef12-0000-0000-0000-000000000000');
    assert.equal(seen.confirmed, true);
    assert.match(result.text, /sign-in was NOT tested/);
  });
  test('a failing report AFTER the commit is reported as committed, never as nothing changed', async () => {
    const result = await exec(scriptedEngine({ finalReport: async () => { throw new Error('boom'); } }));
    assert.equal(result.code, 2);
    assert.match(result.text, /COMMITTED: the purge IS applied/);
    assert.doesNotMatch(result.text, /nothing was changed/i);
  });
  test('a report file that cannot be written AFTER the commit is reported as committed', async () => {
    const result = await exec(scriptedEngine(), ['--execute', '--report-file', '/nonexistent-dir-for-golive-test/report.json']);
    assert.equal(result.code, 2);
    assert.match(result.text, /COMMITTED: the purge IS applied/);
    assert.doesNotMatch(result.text, /nothing was changed/i);
  });
  test('a lost connection during COMMIT is "outcome unknown", not rolled back and not committed', async () => {
    const result = await exec(scriptedEngine({ purge: async () => { throw new PurgeError('OUTCOME UNKNOWN: the connection was lost while COMMIT was in flight.', undefined, 'UNKNOWN'); } }));
    assert.equal(result.code, 3);
    assert.match(result.text, /OUTCOME UNKNOWN/);
    assert.doesNotMatch(result.text, /nothing was changed|committed./i);
  });
  test('an engine failure before the commit stays a clean refusal', async () => {
    const result = await exec(scriptedEngine({ purge: async () => { throw new PurgeError('REFUSED: x. Nothing was changed.', undefined, 'REFUSED'); } }));
    assert.equal(result.code, 1);
    assert.match(result.text, /Nothing was changed/);
  });
  test('the old --backup-dir option is gone (a spool file is not evidence)', () => {
    assert.match(parseArgs(['--backup-dir', '/x']).problem, /unknown argument/);
  });
});

describe('golive-purge policy', () => {
  test('every table is in exactly one list and the config of issue #439 is kept', () => {
    const all = [...policy.KEEP, ...Object.keys(policy.PARTIAL), ...policy.WIPE];
    assert.equal(new Set(all).size, all.length);
    for (const kept of ['service_areas', 'menu_categories', 'system_settings', 'wallet_commission_policies', 'shop_finance_policy', 'sms_gateway_devices', 'sms_gateway_control', 'ops_config', 'ops_releases', 'ops_checks', 'ops_ingest_keys']) {
      assert.equal(policy.classify(kept), 'KEEP', kept);
    }
    for (const wiped of ['audit_logs', 'sessions', 'admin_sessions', 'outbox_events', 'idempotency_records', 'driver_wallets', 'wallet_ledger_entries', 'orders', 'shops', 'drivers', 'notifications', 'complaints', 'reviews', 'shop_wallets', 'phone_verifications']) {
      assert.equal(policy.classify(wiped), 'WIPE', wiped);
    }
    for (const partial of ['users', 'admin_memberships', 'admin_totp_factors', 'admin_auth_challenges']) {
      assert.equal(policy.classify(partial), 'PARTIAL', partial);
    }
    assert.equal(policy.classify('a_table_nobody_classified'), undefined);
  });
});
