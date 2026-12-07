// Go-live data purge (issue #439): the command line gates that run BEFORE any connection. No database, no network.
// The behaviour against a real PostgreSQL (dry run, execute, rollback, idempotent re-run) is tests/integration/golive-purge.int.spec.ts.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { main, parseArgs } = require('../../scripts/golive-purge.js');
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
