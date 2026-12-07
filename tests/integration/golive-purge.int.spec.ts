import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Client } from 'pg';
import { REPO_ROOT } from './support/test-helpers';

// Go-live data purge (issue #439), scripts/golive-purge.js and scripts/lib/golive-purge.js, on a DISPOSABLE database.
//
// It needs the fixture that only CI creates (.github/workflows/ci.yml, "Create restricted test role..."): an empty database ship11_purge_test whose
// OWNER is the non-superuser role ship11_purge_owner (the role that owns the tables, like ship11_migrator on the VPS). Without
// TEST_PURGE_DATABASE_URL the block is skipped like the other CI-only fixtures; CI asserts that it is NOT skipped.
//
// The seed has every kind of account (SYSTEM, a second Admin with invitation/profile/permissions/finance grant, shop owner, shipper, customer) and
// business data across the foreign keys (shops, drivers, wallets, holds, deliveries, assignments, notifications, sessions, OTP, idempotency,
// audit, outbox), configuration whose created_by / updated_by points at the second Admin, and a kept maintenance window.

const PURGE_URL = process.env.TEST_PURGE_DATABASE_URL ?? '';
const ALLOWED_DATABASE = 'ship11_purge_test';
const OWNER_ROLE = 'ship11_purge_owner';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function assertDisposableUrl(raw: string): void {
  const url = new URL(raw);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!LOOPBACK_HOSTS.has(url.hostname) || database !== ALLOWED_DATABASE || decodeURIComponent(url.username) !== OWNER_ROLE) {
    throw new Error(`Refusing to run: the purge fixture must be ${OWNER_ROLE}@loopback/${ALLOWED_DATABASE}.`);
  }
}

type Rows = Array<Record<string, unknown>>;
interface PurgeResult {
  mode: string;
  summary: Record<string, number | string>;
  plan: { system: { userId: string }; truncate: string[]; deleteOrder: string[]; attribution: Array<{ table: string; column: string; rows: number }> };
}
interface PurgeLib {
  PurgeError: new (message: string) => Error;
  purge(client: Client, options: { execute?: boolean; confirmed?: boolean; backup?: { ok: boolean }; log?: (line: string) => void }): Promise<PurgeResult>;
  buildPlan(client: Client): Promise<{ tables: Array<{ table: string; policy: string; total: number; keep: number; delete: number }> }>;
  finalReport(client: Client): Promise<{ rows: Array<{ table: string; rows: number }>; systemLogin: { ready: boolean; sessionsLeft: number } }>;
  checkBackupFreshness(client: Client, options: { dir?: string; maxAgeMinutes?: number; now?: number }): Promise<{ ok: boolean; reason?: string; source?: string }>;
}
interface PolicyLib {
  KEEP: string[];
  WIPE: string[];
  PARTIAL: Record<string, unknown>;
}

const requireJs = createRequire(__filename);
const lib = requireJs(path.join(REPO_ROOT, 'scripts', 'lib', 'golive-purge.js')) as PurgeLib;
const policy = requireJs(path.join(REPO_ROOT, 'scripts', 'lib', 'golive-purge-policy.js')) as PolicyLib;
const execFileAsync = promisify(execFile);

const describeIfFixture = PURGE_URL === '' ? describe.skip : describe;

describeIfFixture('go-live data purge (issue #439)', () => {
  const client = new Client({ connectionString: PURGE_URL });
  const q = async (sql: string, values: unknown[] = []): Promise<Rows> => (await client.query(sql, values)).rows as Rows;
  const ids = {
    system: randomUUID(),
    admin: randomUUID(),
    shopOwner: randomUUID(),
    shipper: randomUUID(),
    customer: randomUUID(),
  };
  let spool = '';

  async function allCounts(): Promise<Record<string, number>> {
    const tables = (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'app' ORDER BY 1`)).map((r) => String(r.tablename));
    const out: Record<string, number> = {};
    for (const t of tables) out[t] = Number((await q(`SELECT count(*)::int AS n FROM app."${t}"`))[0]?.n);
    return out;
  }
  async function triggerStates(): Promise<string> {
    return (
      await q(
        `SELECT c.relname || '.' || t.tgname || '=' || t.tgenabled::text AS s FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app' AND NOT t.tgisinternal ORDER BY 1`,
      )
    )
      .map((r) => r.s)
      .join('|');
  }
  /** Row checksums of the kept configuration, WITHOUT the attribution columns (those move on purpose). */
  async function configChecksums(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of policy.KEEP) {
      const cols = (
        await q(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = $1
              AND column_name NOT IN ('updated_by', 'created_by', 'created_by_user_id', 'applied_by', 'granted_by_user_id', 'revoked_by_user_id') ORDER BY ordinal_position`,
          [t],
        )
      ).map((r) => `"${String(r.column_name)}"`);
      out[t] = String((await q(`SELECT md5(coalesce(string_agg(row(${cols.join(', ')})::text, '|' ORDER BY row(${cols.join(', ')})::text), '')) AS h FROM app."${t}"`))[0]?.h);
    }
    return out;
  }
  const withTriggersOff = async (tables: string[], body: () => Promise<void>): Promise<void> => {
    for (const t of tables) await client.query(`ALTER TABLE app."${t}" DISABLE TRIGGER USER`);
    try {
      await body();
    } finally {
      for (const t of tables) await client.query(`ALTER TABLE app."${t}" ENABLE TRIGGER USER`);
    }
  };

  async function insertUser(userId: string, phone: string, origin: string): Promise<void> {
    await client.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, '$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA', CASE WHEN $3 = 'PHONE_VERIFIED' THEN now() END, $3, 'ACTIVE', 1, now(), now())`,
      [userId, phone, origin],
    );
  }
  const hex64 = 'ab'.repeat(32);
  async function insertAdminSession(userId: string): Promise<void> {
    await client.query(
      `INSERT INTO app.admin_sessions (session_id, user_id, token_digest, csrf_nonce, csrf_key_id, password_binding, password_key_id, membership_version, factor_id, factor_version, device_id, mfa_completed_at, expires_at, created_at)
       VALUES ($1::uuid, $2::uuid, $3, decode('${'ab'.repeat(32)}', 'hex'), 'k1', '${hex64}', 'k1', 1, $4::uuid, 1, 'dev-1', now(), now() + interval '8 hours', now())`,
      [randomUUID(), userId, randomUUID().replace(/-/g, '').padEnd(64, '1'), randomUUID()],
    );
  }
  async function insertFactor(userId: string, state: 'ACTIVE' | 'PENDING', challengeId: string | null): Promise<void> {
    await client.query(
      `INSERT INTO app.admin_totp_factors (user_id, factor_id, state, version, key_id, ciphertext, iv, tag, last_accepted_step, pending_challenge_id, created_at, activated_at)
       VALUES ($1::uuid, $2::uuid, $3, 1, 'k1', decode('00112233', 'hex'), decode('${'00'.repeat(12)}', 'hex'), decode('${'00'.repeat(16)}', 'hex'),
               ${state === 'ACTIVE' ? '5' : 'NULL'}, $4, now(), ${state === 'ACTIVE' ? 'now()' : 'NULL'})`,
      [userId, randomUUID(), state, challengeId],
    );
  }
  async function insertChallenge(userId: string): Promise<string> {
    const challengeId = randomUUID();
    await client.query(
      `INSERT INTO app.admin_auth_challenges (challenge_id, user_id, token_digest, csrf_nonce, csrf_key_id, password_binding, password_key_id, membership_version, factor_id, factor_version, device_id, expires_at, attempt_count, consumed_at, created_at)
       VALUES ($1::uuid, $2::uuid, $3, decode('${'cd'.repeat(32)}', 'hex'), 'k1', '${hex64}', 'k1', 1, NULL, NULL, 'dev-1', now() + interval '10 minutes', 0, NULL, now())`,
      [challengeId, userId, randomUUID().replace(/-/g, '').padEnd(64, '2')],
    );
    return challengeId;
  }

  async function seed(): Promise<void> {
    await insertUser(ids.system, '+84900000100', 'ADMIN_PROVISIONED');
    await insertUser(ids.admin, '+84900000101', 'ADMIN_PROVISIONED');
    await insertUser(ids.shopOwner, '+84900000102', 'PHONE_VERIFIED');
    await insertUser(ids.shipper, '+84900000103', 'PHONE_VERIFIED');
    await insertUser(ids.customer, '+84900000104', 'PHONE_VERIFIED');
    await client.query(`INSERT INTO app.admin_memberships (user_id, admin_role, status, version, created_at, updated_at) VALUES ($1::uuid, 'SYSTEM', 'ACTIVE', 1, now(), now()), ($2::uuid, 'ADMIN', 'ACTIVE', 1, now(), now())`, [ids.system, ids.admin]);
    await insertFactor(ids.system, 'ACTIVE', null);
    const pendingChallenge = await insertChallenge(ids.admin);
    await insertFactor(ids.admin, 'PENDING', pendingChallenge);
    await insertChallenge(ids.system); // history of SYSTEM: wiped (its factor is ACTIVE, nothing references it)
    await insertAdminSession(ids.system);
    await insertAdminSession(ids.admin);
    for (const [userId, role] of [[ids.shopOwner, 'SHOP'], [ids.shipper, 'DRIVER'], [ids.customer, 'CUSTOMER']] as const) {
      await client.query(`INSERT INTO app.user_roles (user_id, role, created_at) VALUES ($1::uuid, $2, now())`, [userId, role]);
    }
        // Second Admin: invitation (by SYSTEM) -> profile and permissions; plus finance grant and ops scope of both.
    await withTriggersOff(['admin_invitations', 'admin_invitation_permissions'], async () => {
      const invitationId = randomUUID();
      await client.query(
        `INSERT INTO app.admin_invitations (invitation_id, generation_id, phone_normalized, full_name, note, token_digest, status, version, created_by, created_at, expires_at, snapshot_sealed)
         VALUES ($1::uuid, $2::uuid, '+84900000101', 'Admin Two', NULL, $3, 'PENDING', 1, $4::uuid, now(), now() + interval '72 hours', true)`,
        [invitationId, randomUUID(), randomUUID().replace(/-/g, '').padEnd(64, '0'), ids.system],
      );
      await client.query(`INSERT INTO app.admin_invitation_permissions (invitation_id, app, can_view, can_review_profile, can_lock) VALUES ($1::uuid, 'SHOP', true, false, false)`, [invitationId]);
      await client.query(`INSERT INTO app.admin_app_permissions (user_id, app, can_view, can_review_profile, can_lock) VALUES ($1::uuid, 'SHOP', true, false, false)`, [ids.admin]);
      await client.query(`INSERT INTO app.admin_profiles (user_id, invitation_id, full_name, note, phone_verified_at, created_at) VALUES ($1::uuid, $2::uuid, 'Admin Two', NULL, now(), now())`, [ids.admin, invitationId]);
    });
    await withTriggersOff(['admin_finance_grants'], async () => {
      await client.query(
        `INSERT INTO app.admin_finance_grants (user_id, permission_key, state, granted_by_user_id, granted_at, version, created_at, updated_at)
         VALUES ($1::uuid, 'wallet.review', 'GRANTED', $2::uuid, now(), 1, now(), now()), ($2::uuid, 'wallet.review', 'GRANTED', $1::uuid, now(), 1, now(), now())`,
        [ids.admin, ids.system],
      );
    });
    await client.query(`INSERT INTO app.ops_admin_scopes (user_id, level, version, updated_by, updated_at) VALUES ($1::uuid, 'VIEW', 1, $2::uuid, now()), ($3::uuid, 'VIEW', 1, $2::uuid, now())`, [ids.admin, ids.admin, ids.system]);

    // Configuration written by the second Admin (every created_by / updated_by that has a foreign key to users, and the soft one).
    const attribution = await q(
      `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = 'app.users'::regclass AND c.connamespace = 'app'::regnamespace AND array_length(c.conkey, 1) = 1`,
    );
    for (const row of attribution) {
      const table = String(row.tbl).replace('app.', '');
      if (!policy.KEEP.includes(table) || table === 'wallet_commission_policies') continue;
      await withTriggersOff([table], async () => {
        await client.query(`UPDATE app."${table}" SET "${String(row.col)}" = $1::uuid`, [ids.admin]);
      });
    }
    await withTriggersOff(['wallet_commission_policies'], async () => {
      await client.query(`INSERT INTO app.wallet_commission_policies (policy_version, commission_vnd, created_by_user_id, created_at) VALUES (2, 2000, $1::uuid, now())`, [ids.admin]);
    });
    await client.query(`UPDATE app.ops_anomaly_settings SET updated_by = $1::uuid`, [ids.admin]);
    await client.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at) VALUES ('otp_registration_enabled', true, 1, $1::uuid, now()) `,
      [ids.admin],
    );
    await client.query(
      `INSERT INTO app.ops_maintenance (maintenance_id, scopes, reason, starts_at, ends_at, created_by, created_at)
       VALUES (gen_random_uuid(), '["API"]'::jsonb, 'go-live purge window', now() - interval '1 hour', now() + interval '2 hours', $1::uuid, now() - interval '2 hours'),
              (gen_random_uuid(), '["API"]'::jsonb, 'old window', now() - interval '3 days', now() - interval '2 days', $1::uuid, now() - interval '4 days')`,
      [ids.admin],
    );
    await client.query(`INSERT INTO app.ops_version_reports (component, reporter_ref, version_name, version_code, reported_at) VALUES ('FOOD', 'phone-1', '1.0.0', 1, now()), ('BACKEND', 'vps', '1.0.0', NULL, now())`);

    // Business data across the foreign keys.
    const areaId = randomUUID();
    await client.query(`INSERT INTO app.service_areas (service_area_id, code, name, status, created_at, updated_at) VALUES ($1::uuid, 'GL-1', 'Go-live area', 'ACTIVE', now(), now())`, [areaId]);
    const shopId = randomUUID();
    await client.query(
      `INSERT INTO app.shops (shop_id, name, contact_phone_normalized, address_text, pickup_lat, pickup_lng, service_area_id, status, accepting_orders, version, created_at, updated_at)
       VALUES ($1::uuid, 'Test shop', '+84900000001', 'Addr', 21.0, 105.8, $2::uuid, 'ACTIVE', false, 2, now(), now())`,
      [shopId, areaId],
    );
    await client.query(`INSERT INTO app.shop_members (shop_id, user_id, member_role, created_at) VALUES ($1::uuid, $2::uuid, 'OWNER', now())`, [shopId, ids.shopOwner]);
    const driverId = randomUUID();
    await client.query(
      `INSERT INTO app.drivers (driver_id, user_id, full_name, plate_number, driver_type, status, accepting_deliveries, version, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'Test driver', NULL, 'EXTERNAL', 'ACTIVE', false, 1, now(), now())`,
      [driverId, ids.shipper],
    );
    const deliveryId = randomUUID();
    const assignmentId = randomUUID();
    const walletId = randomUUID();
    await withTriggersOff(['deliveries', 'delivery_assignments', 'wallet_holds', 'driver_wallets'], async () => {
      await client.query(`INSERT INTO app.driver_wallets (wallet_id, driver_id, balance_vnd, held_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, 100000, 3000, 1, now(), now())`, [walletId, driverId]);
      await client.query(
        `INSERT INTO app.deliveries (delivery_id, code, source, shop_id, requested_by, state, shop_name, shop_phone, pickup_address_text, pickup_lat, pickup_lng, recipient_name, recipient_phone, dropoff_address_text,
           dropoff_lat, dropoff_lng, goods_description, goods_value_vnd, paid_vnd, fee_mode, fee_payer, fee_vnd, search_started_at, search_expires_at, version, created_at, updated_at)
         VALUES ($1::uuid, $2, 'DIRECT', $3::uuid, $4::uuid, 'accepted', 'Test shop', '+84900000001', 'Addr', 21.0, 105.8, 'Khách', '+84912345678', '12 Phố Huế', 21.0, 105.82, 'Hộp quà', 0, 0, 'STANDARD', 'CUSTOMER', 20000,
           date_trunc('milliseconds', now()), date_trunc('milliseconds', now()) + interval '30 minutes', 1, now(), now())`,
        [deliveryId, `GL-${deliveryId.slice(0, 8)}`, shopId, ids.shopOwner],
      );
      await client.query(
        `INSERT INTO app.delivery_assignments (assignment_id, delivery_id, driver_id, status, accepted_at, commission_vnd, commission_policy, version, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'ACTIVE', now(), 3000, 'COMMISSION_V1', 1, now(), now())`,
        [assignmentId, deliveryId, driverId],
      );
      await client.query(
        `INSERT INTO app.wallet_holds (hold_id, wallet_id, purpose, amount_vnd, status, commission_assignment_id, version, created_at, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, 'COMMISSION', 3000, 'ACTIVE', $2::uuid, 1, now(), now())`,
        [walletId, assignmentId],
      );
    });
    await client.query(
      `INSERT INTO app.sessions (session_id, user_id, token_digest, device_id, platform, app, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2, 'dev-1', 'ANDROID', 'FOOD', now() + interval '1 day', now(), now()), (gen_random_uuid(), $3::uuid, $4, 'dev-2', 'ANDROID', 'SHIP11', now() + interval '1 day', now(), now())`,
      [ids.customer, 'a'.repeat(64), ids.shipper, 'b'.repeat(64)],
    );
    await client.query(
      `INSERT INTO app.notifications (notification_id, recipient_user_id, app, kind, category, title, body, target_type, target_version, dedupe_key, item_count, purge_after, created_at, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, 'FOOD', 'ORDER_UPDATED', 'ORDERS', 'Đơn hàng', 'Nội dung', 'NONE', 0, md5(random()::text), 1, now() + interval '30 days', now(), now())`,
      [ids.customer],
    );
    await client.query(
      `INSERT INTO app.phone_verifications (verification_id, phone_normalized, purpose, otp_digest, status, attempt_count, expires_at, resend_not_before, invalidated_at, created_at)
       VALUES (gen_random_uuid(), '+84900000104', 'REGISTER', $1, 'INVALIDATED', 0, now() + interval '5 minutes', now(), now(), now())`,
      ['a'.repeat(64)],
    );
    await client.query(
      `INSERT INTO app.idempotency_records (record_id, scope_type, scope_id, operation_id, idempotency_key, request_fingerprint, crypto_key_id, response_status, replay_format_version, replay_guard, replay_ciphertext, replay_iv, replay_tag, created_at, replay_expires_at, dedupe_expires_at)
       VALUES (gen_random_uuid(), 'golive', 's1', 'op', '3f2b8c1e-9d4a-4b6f-8a21-5c7e0d9f1a34', repeat('a', 64), 'k1', 201, 1, '{}'::jsonb, '\\x01'::bytea, decode(repeat('00', 12), 'hex'), decode(repeat('00', 16), 'hex'), timestamptz '2030-01-01 00:00:00+00', timestamptz '2030-01-01 00:15:00+00', timestamptz '2030-01-08 00:00:00+00')`,
    );
    await client.query(
      `INSERT INTO app.audit_logs (audit_id, occurred_at, request_id, actor_type, actor_id, action, resource_type, resource_id, resource_version, outcome, reason_code, metadata)
       VALUES (gen_random_uuid(), now(), gen_random_uuid(), 'ADMIN', 'a', 'golive.probe.v1', 'probe', 'r', 1, 'SUCCESS', NULL, '{}'::jsonb)`,
    );
    await client.query(
      `INSERT INTO app.outbox_events (event_id, event_type, event_schema_version, resource_type, resource_id, resource_version, occurred_at, payload, status, attempt_count, available_at)
       VALUES (gen_random_uuid(), 'order.created', 1, 'order', 'o-1', 1, timestamptz '2030-01-01 00:00:00+00', '{}'::jsonb, 'PENDING', 0, timestamptz '2030-01-01 00:00:00+00')`,
    );
    // A verified backup of the last minutes (the gate of the execute mode).
    await client.query(
      `INSERT INTO app.backup_records (backup_id, kind, state, started_at, finished_at, size_bytes, sha256, schema_version, encrypted, offsite, verified_at, stage, trigger_kind)
       VALUES (gen_random_uuid(), 'MANUAL', 'SUCCEEDED', now() - interval '5 minutes', now() - interval '4 minutes', 1000, repeat('a', 64), 'x', true, false, now() - interval '3 minutes', 'LOCAL', 'MANUAL')`,
    );
  }

  beforeAll(async () => {
    assertDisposableUrl(PURGE_URL);
    spool = mkdtempSync(path.join(tmpdir(), 'golive-spool-'));
    await client.connect();
    const identity = (await q('SELECT current_database() AS db, current_user AS usr, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su'))[0];
    if (identity?.db !== ALLOWED_DATABASE || identity?.usr !== OWNER_ROLE || identity?.su !== false) {
      throw new Error('Refusing to run: the server does not report the disposable purge fixture.');
    }
    await client.query('CREATE SCHEMA IF NOT EXISTS app');
    // The runner `npm run db:migrate` uses, as a child process (jest cannot load the ESM package in-process).
    await execFileAsync(process.execPath, [path.join(REPO_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js'), 'up', '--migrations-dir', 'database/migrations'], {
      cwd: REPO_ROOT,
      env: { PATH: process.env.PATH, APP_ENV: 'test', DATABASE_URL: PURGE_URL },
      maxBuffer: 16 * 1024 * 1024,
    });
    await seed();
  }, 300_000);

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (spool !== '') rmSync(spool, { recursive: true, force: true });
  });

  it('classifies every table of the migrated schema (a table nobody classified would stop the purge)', async () => {
    const tables = (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'app'`)).map((r) => String(r.tablename));
    const classified = [...policy.KEEP, ...Object.keys(policy.PARTIAL), ...policy.WIPE];
    expect(tables.filter((t) => !classified.includes(t))).toEqual([]);
    expect(new Set(classified).size).toBe(classified.length); // in exactly one list
    expect(classified.filter((t) => !tables.includes(t))).toEqual([]);
  });

  it('refuses to run when a table is not classified, and changes nothing', async () => {
    await client.query('CREATE TABLE app.zz_unclassified_probe (id int)');
    try {
      await expect(lib.purge(client, { execute: false })).rejects.toThrow(/not classified/);
    } finally {
      await client.query('DROP TABLE app.zz_unclassified_probe');
    }
  });

  it('dry run (the default) reports the plan and writes nothing at all', async () => {
    const before = { counts: await allCounts(), triggers: await triggerStates(), config: await configChecksums() };
    const lines: string[] = [];
    const result = await lib.purge(client, { log: (l) => lines.push(l) });
    expect(result.mode).toBe('dry-run');
    expect(lines.join('\n')).toContain('DRY RUN: nothing was written.');
    expect(Number(result.summary.wipeRows)).toBeGreaterThan(0);
    expect(Number(result.summary.attributionRowsToMove)).toBeGreaterThan(0);
    expect(result.plan.system.userId).toBe(ids.system);
    expect({ counts: await allCounts(), triggers: await triggerStates(), config: await configChecksums() }).toEqual(before);
    // It runs read only: a write inside it would have failed; prove the mode with a probe of the same call shape.
    await client.query('BEGIN READ ONLY');
    await expect(client.query('CREATE TABLE app.zz_ro_probe (id int)')).rejects.toBeDefined();
    await client.query('ROLLBACK');
  });

  it('execute refuses without the typed confirmation and without a fresh backup, changing nothing', async () => {
    const before = await allCounts();
    await expect(lib.purge(client, { execute: true, confirmed: false, backup: { ok: true } })).rejects.toThrow(/typed confirmation/);
    await expect(lib.purge(client, { execute: true, confirmed: true, backup: { ok: false } })).rejects.toThrow(/no backup/);
    expect(await allCounts()).toEqual(before);
  });

  it('backup gate: a verified record or a spool file of the last 60 minutes passes, an older or missing one does not', async () => {
    expect((await lib.checkBackupFreshness(client, { dir: path.join(spool, 'missing'), maxAgeMinutes: 60 })).ok).toBe(true); // seeded record, 4 minutes old
    expect((await lib.checkBackupFreshness(client, { maxAgeMinutes: 60, now: Date.now() + 3 * 3600_000 })).ok).toBe(false); // the same record seen 3 hours later
    const file = path.join(spool, 'ship11-MANUAL-20261122T010203Z-abcdef12.manifest.json');
    writeFileSync(file, '{}');
    const hoursAgo = new Date(Date.now() - 5 * 3600_000);
    utimesSync(file, hoursAgo, hoursAgo);
    const stale = await lib.checkBackupFreshness(client, { dir: spool, maxAgeMinutes: 60, now: Date.now() + 3 * 3600_000 });
    expect(stale.ok).toBe(false);
    utimesSync(file, new Date(), new Date());
    expect((await lib.checkBackupFreshness(client, { dir: spool, maxAgeMinutes: 60, now: Date.now() + 3 * 3600_000 })).source).toContain('manifest');
  });

  it('a failure in the middle rolls EVERYTHING back (rows, attribution and trigger states)', async () => {
    const before = { counts: await allCounts(), triggers: await triggerStates(), config: await configChecksums() };
    // The kept configuration refuses SYSTEM as an author: the attribution UPDATE fails after the triggers were already switched off.
    await client.query(`ALTER TABLE app.system_settings ADD CONSTRAINT zz_no_system_author CHECK (updated_by <> '${ids.system}'::uuid)`);
    try {
      await expect(lib.purge(client, { execute: true, confirmed: true, backup: { ok: true } })).rejects.toBeDefined();
    } finally {
      await client.query('ALTER TABLE app.system_settings DROP CONSTRAINT zz_no_system_author');
    }
    expect({ counts: await allCounts(), triggers: await triggerStates(), config: await configChecksums() }).toEqual(before);
    expect(Number((await q('SELECT count(*)::int AS n FROM app.users'))[0]?.n)).toBe(5);
  });

  it('execute keeps ONLY SYSTEM, keeps the configuration, moves attribution to SYSTEM and restores the triggers', async () => {
    const before = { triggers: await triggerStates(), config: await configChecksums(), counts: await allCounts() };
    const result = await lib.purge(client, { execute: true, confirmed: true, backup: { ok: true } });
    expect(result.mode).toBe('execute');

    const users = await q('SELECT user_id FROM app.users');
    expect(users.map((u) => u.user_id)).toEqual([ids.system]);
    expect(Number((await q(`SELECT count(*)::int AS n FROM app.admin_memberships WHERE admin_role = 'SYSTEM' AND status = 'ACTIVE'`))[0]?.n)).toBe(1);
    expect(Number((await q('SELECT count(*)::int AS n FROM app.admin_memberships'))[0]?.n)).toBe(1);
    expect(Number((await q(`SELECT count(*)::int AS n FROM app.admin_totp_factors WHERE user_id = $1 AND state = 'ACTIVE'`, [ids.system]))[0]?.n)).toBe(1);
    expect(Number((await q('SELECT count(*)::int AS n FROM app.admin_auth_challenges'))[0]?.n)).toBe(0);

    // Every wiped table is empty; every KEEP table kept its rows.
    const after = await allCounts();
    for (const t of policy.WIPE) expect({ t, n: after[t] }).toEqual({ t, n: 0 });
    for (const t of policy.KEEP) expect({ t, n: after[t] }).toEqual({ t, n: before.counts[t] });
    // The kept configuration is byte-for-byte the same apart from the attribution columns; the trigger states are the original ones.
    expect(await configChecksums()).toEqual(before.config);
    expect(await triggerStates()).toBe(before.triggers);
    // Authors are SYSTEM now (not NULL): the kept commission policy v2, the setting and the kept maintenance window.
    expect((await q('SELECT created_by_user_id FROM app.wallet_commission_policies WHERE policy_version = 2'))[0]?.created_by_user_id).toBe(ids.system);
    expect((await q(`SELECT updated_by FROM app.system_settings WHERE setting_key = 'otp_registration_enabled'`))[0]?.updated_by).toBe(ids.system);
    expect((await q('SELECT created_by FROM app.ops_maintenance'))).toEqual([{ created_by: ids.system }]); // the window in force stays, the old one is gone
    expect((await q(`SELECT component FROM app.ops_version_reports`)).map((r) => r.component)).toEqual(['BACKEND']);
    expect((await q('SELECT policy_version FROM app.wallet_commission_policies ORDER BY 1')).map((r) => r.policy_version)).toEqual([1, 2]);

    // No orphan foreign key anywhere, and SYSTEM can still sign in.
    const report = await lib.finalReport(client);
    expect(report.systemLogin.ready).toBe(true);
    expect(report.systemLogin.sessionsLeft).toBe(0);
    expect(report.rows.length).toBe(Object.keys(after).length);
  });

  it('can be run again: the second execute is a clean no-op (idempotent)', async () => {
    const before = { counts: await allCounts(), config: await configChecksums(), triggers: await triggerStates() };
    const again = await lib.purge(client, { execute: true, confirmed: true, backup: { ok: true } });
    expect(Number(again.summary.wipeRows) + Number(again.summary.partialRowsToDelete) + Number(again.summary.attributionRowsToMove)).toBe(0);
    expect({ counts: await allCounts(), config: await configChecksums(), triggers: await triggerStates() }).toEqual(before);
  });

  it('the command line: dry run, a wrong confirmation changes nothing, the right one prints the SYSTEM login check', async () => {
    const cli = requireJs(path.join(REPO_ROOT, 'scripts', 'golive-purge.js')) as {
      main(options: Record<string, unknown>): Promise<number>;
    };
    const identitySql = (requireJs(path.join(REPO_ROOT, 'scripts', 'db-remote-target.js')) as { SELF_HOSTED_IDENTITY_SQL: string }).SELF_HOSTED_IDENTITY_SQL;
    const env = {
      APP_ENV: 'production',
      DB_REMOTE_TARGET: 'SELF_HOSTED',
      MIGRATION_DATABASE_URL: 'postgres://ship11_migrator:x@localhost:5432/ship11_staging',
      DATABASE_URL: 'postgres://ship11_app:y@localhost:5432/ship11_staging',
      MIGRATION_CONFIRM_TARGET: 'localhost:5432/ship11_staging',
    };
    // The disposable database stands in for the VPS one: only the identity probe is answered as the VPS would; every other statement is the real one.
    const makeDeps = (): Record<string, unknown> => ({
      resolveDatabaseTls: () => ({ ok: true, tls: { ca: 'x' } }),
      safeErrorCode: () => 'X',
      createClient: () => {
        const real = new Client({ connectionString: PURGE_URL });
        const wrapped = {
          connect: () => real.connect(),
          on: () => wrapped,
          end: () => real.end(),
          query: (text: string, params?: unknown[]) =>
            text === identitySql
              ? Promise.resolve({ rows: [{ database_name: 'ship11_staging', user_name: 'ship11_migrator', session_user_name: 'ship11_migrator', privileged: false, server_port: 5432, tls: true }] })
              : real.query(text, params),
        };
        return wrapped;
      },
    });
    const run = async (argv: string[], typed = ''): Promise<{ code: number; text: string }> => {
      const lines: string[] = [];
      const code = await cli.main({ argv, env, deps: makeDeps(), out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), ask: async () => typed });
      return { code, text: lines.join('\n') };
    };
    const before = await allCounts();

    const dry = await run(['--backup-dir', spool]);
    expect(dry.code).toBe(0);
    expect(dry.text).toContain('DRY RUN');
    expect(dry.text).toContain('backup gate (60 min): OK');

    const wrong = await run(['--execute', '--backup-dir', spool], 'WIPE everything');
    expect(wrong.code).toBe(1);
    expect(wrong.text).toContain('did not match');
    expect(await allCounts()).toEqual(before);

    const phrase = `WIPE localhost:5432/ship11_staging KEEP SYSTEM ${ids.system.slice(0, 8)}`;
    const right = await run(['--execute', '--backup-dir', spool], phrase);
    expect(right.code).toBe(0);
    expect(right.text).toContain('EXECUTED: committed.');
    expect(right.text).toContain('SYSTEM can sign in: YES');
    expect(right.text).not.toContain('x@'); // no connection string or password in the output
  });

  it('refuses a database without a usable SYSTEM account', async () => {
    await client.query(`UPDATE app.admin_memberships SET status = 'DISABLED', version = version + 1, updated_at = now() WHERE user_id = $1::uuid`, [ids.system]);
    try {
      await expect(lib.purge(client, { execute: false })).rejects.toThrow(/not ACTIVE/);
    } finally {
      await client.query(`UPDATE app.admin_memberships SET status = 'ACTIVE', version = version + 1, updated_at = now() WHERE user_id = $1::uuid`, [ids.system]);
    }
    await client.query(`DELETE FROM app.admin_totp_factors WHERE user_id = $1::uuid`, [ids.system]);
    await expect(lib.purge(client, { execute: false })).rejects.toThrow(/TOTP/);
    await client.query(`UPDATE app.admin_memberships SET admin_role = 'ADMIN', version = version + 1, updated_at = now() WHERE user_id = $1::uuid`, [ids.system]);
    await expect(lib.purge(client, { execute: false })).rejects.toThrow(/no SYSTEM/);
  });
});
