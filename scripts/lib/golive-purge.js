'use strict';

// Go-live data purge (issue #439), the engine. No connection logic and no argument parsing here (see scripts/golive-purge.js): it takes an
// already connected pg client of the OWNER role (ship11_migrator) so that the tests can run exactly the same code on a CI database.
//
// What it guarantees:
//   - fail closed: it refuses when a table of schema app is not classified in golive-purge-policy.js, when there is not exactly one SYSTEM
//     account (ACTIVE, with a password and an ACTIVE TOTP factor), or when the classification cannot be applied through the foreign keys;
//   - dry run (the default) reads inside a READ ONLY transaction that is rolled back, so it cannot write;
//   - execute is ONE transaction under an advisory lock with lock_timeout; the append-only / no-delete triggers are disabled by NAME only
//     on the tables the purge touches, and the original enable state of every trigger is restored and verified before COMMIT;
//   - any failed post-condition (a row left in a wiped table, a PARTIAL table not equal to the plan, a KEEP table that changed size, an
//     orphan foreign key, a trigger left in another state, not exactly one SYSTEM) throws, and the transaction is rolled back.
// It never drops anything, never changes a sequence (identity continues), never disables internal FK triggers and never touches roles or grants.

const fs = require('node:fs');
const path = require('node:path');
const { SCHEMA, KEEP, PARTIAL, WIPE, SOFT_ATTRIBUTION, classify } = require('./golive-purge-policy.js');

// Fixed key of the advisory lock: a second purge (or any other holder of this key) waits at most lock_timeout and then gives up.
const ADVISORY_LOCK_KEY = 4390439439;
const LOCK_TIMEOUT = '15s';
const STATEMENT_TIMEOUT = '10min';

class PurgeError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'PurgeError';
    this.details = details;
  }
}

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const rel = (table) => `${SCHEMA}.${quoteIdent(table)}`;

function keepExpr(table) {
  const kind = classify(table);
  if (kind === 'KEEP') return 'true';
  if (kind === 'WIPE') return 'false';
  return `(${PARTIAL[table].keep})`;
}
const usesSystemParam = (table) => keepExpr(table).includes('$1');

async function loadCatalog(client) {
  const tables = (await client.query('SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename', [SCHEMA])).rows.map((r) => r.tablename);
  const fks = (
    await client.query(
      `SELECT c.conname AS name, cl.relname AS child, pl.relname AS parent, c.condeferrable AS deferrable,
              ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum ORDER BY k.ord) AS child_cols,
              ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum ORDER BY k.ord) AS parent_cols
         FROM pg_constraint c
         JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace cn ON cn.oid = cl.relnamespace
         JOIN pg_class pl ON pl.oid = c.confrelid JOIN pg_namespace pn ON pn.oid = pl.relnamespace
        WHERE c.contype = 'f' AND cn.nspname = $1 AND pn.nspname = $1`,
      [SCHEMA],
    )
  ).rows.map((r) => ({ name: r.name, child: r.child, parent: r.parent, deferrable: r.deferrable, childCols: r.child_cols, parentCols: r.parent_cols }));
  return { tables, fks };
}

async function loadTriggers(client) {
  return (
    await client.query(
      `SELECT c.relname AS table_name, t.tgname AS name, t.tgenabled AS enabled
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal ORDER BY c.relname, t.tgname`,
      [SCHEMA],
    )
  ).rows.map((r) => ({ table: r.table_name, name: r.name, enabled: r.enabled }));
}

/** Exactly one SYSTEM, ACTIVE, able to sign in (password + ACTIVE TOTP factor). Throws PurgeError otherwise. */
async function findSystem(client) {
  const rows = (
    await client.query(
      `SELECT u.user_id, u.status AS user_status, m.status AS membership_status, length(u.password_hash) > 0 AS has_password
         FROM ${rel('users')} u JOIN ${rel('admin_memberships')} m ON m.user_id = u.user_id
        WHERE m.admin_role = 'SYSTEM'`,
    )
  ).rows;
  if (rows.length === 0) throw new PurgeError('REFUSED: there is no SYSTEM account (users JOIN admin_memberships, admin_role = SYSTEM). Nothing was changed.');
  if (rows.length > 1) throw new PurgeError(`REFUSED: ${rows.length} SYSTEM accounts found; exactly one is required. Nothing was changed.`);
  const system = rows[0];
  if (system.user_status !== 'ACTIVE' || system.membership_status !== 'ACTIVE') {
    throw new PurgeError('REFUSED: the SYSTEM account is not ACTIVE (user and membership must both be ACTIVE). Nothing was changed.');
  }
  if (!system.has_password) throw new PurgeError('REFUSED: the SYSTEM account has no password credential. Nothing was changed.');
  const factor = (await client.query(`SELECT 1 FROM ${rel('admin_totp_factors')} WHERE user_id = $1 AND state = 'ACTIVE' AND octet_length(ciphertext) > 0`, [system.user_id])).rows;
  if (factor.length !== 1) throw new PurgeError('REFUSED: the SYSTEM account has no ACTIVE TOTP factor. Nothing was changed.');
  return { userId: system.user_id };
}

/** Split of the WIPE tables: TRUNCATE (closed set, nothing outside it points at it) or DELETE (a kept table still references it). */
function partition(present, fks) {
  const wipe = new Set(WIPE.filter((t) => present.has(t)));
  const truncate = new Set(wipe);
  let changed = true;
  while (changed) {
    changed = false;
    for (const fk of fks) {
      if (fk.child !== fk.parent && truncate.has(fk.parent) && !truncate.has(fk.child)) {
        truncate.delete(fk.parent);
        changed = true;
      }
    }
  }
  const deleteTables = [...wipe].filter((t) => !truncate.has(t));
  const partials = Object.keys(PARTIAL).filter((t) => present.has(t));
  // Delete order: a table is deleted BEFORE the tables it references (children first). Self references are one statement, so ignored.
  const nodes = new Set([...deleteTables, ...partials]);
  const indegree = new Map([...nodes].map((n) => [n, 0])); // number of nodes that still have to be deleted before n
  const children = new Map([...nodes].map((n) => [n, []]));
  for (const fk of fks) {
    if (fk.child !== fk.parent && nodes.has(fk.child) && nodes.has(fk.parent)) {
      children.get(fk.child).push(fk.parent);
      indegree.set(fk.parent, indegree.get(fk.parent) + 1);
    }
  }
  const order = [];
  const queue = [...nodes].filter((n) => indegree.get(n) === 0).sort();
  while (queue.length > 0) {
    const n = queue.shift();
    order.push(n);
    for (const parent of children.get(n)) {
      indegree.set(parent, indegree.get(parent) - 1);
      if (indegree.get(parent) === 0) queue.push(parent);
    }
  }
  if (order.length !== nodes.size) {
    throw new PurgeError(`REFUSED: the foreign keys between ${[...nodes].filter((n) => !order.includes(n)).join(', ')} form a cycle that a plain DELETE cannot order. Review the policy. Nothing was changed.`);
  }
  return { truncate: [...truncate].sort(), deleteOrder: order };
}

function attributionColumns(present, fks) {
  const cols = [];
  for (const fk of fks) {
    if (fk.parent !== 'users' || fk.childCols.length !== 1 || !present.has(fk.child)) continue;
    const kind = classify(fk.child);
    if (kind !== 'KEEP' && kind !== 'PARTIAL') continue;
    const column = fk.childCols[0];
    if (kind === 'PARTIAL' && PARTIAL[fk.child].rowOwnerColumn === column) continue; // that column decides which rows stay (they are SYSTEM's)
    cols.push({ table: fk.child, column, kind: 'FK' });
  }
  for (const soft of SOFT_ATTRIBUTION) {
    if (present.has(soft.table)) cols.push({ table: soft.table, column: soft.column, kind: 'SOFT' });
  }
  return cols.sort((a, b) => (a.table + a.column).localeCompare(b.table + b.column));
}

async function countTable(client, table, systemId) {
  const params = usesSystemParam(table) ? [systemId] : [];
  const row = (await client.query(`SELECT count(*)::int AS total, (count(*) FILTER (WHERE ${keepExpr(table)}))::int AS keep FROM ${rel(table)}`, params)).rows[0];
  return { total: row.total, keep: row.keep };
}

/** Everything the purge is going to do, computed from the live catalog. Read-only. */
async function buildPlan(client) {
  const catalog = await loadCatalog(client);
  const present = new Set(catalog.tables);
  const unclassified = catalog.tables.filter((t) => classify(t) === undefined);
  if (unclassified.length > 0) {
    throw new PurgeError(
      `REFUSED: ${unclassified.length} table(s) of schema ${SCHEMA} are not classified KEEP / PARTIAL / WIPE in scripts/lib/golive-purge-policy.js: ${unclassified.join(', ')}. ` +
        'A person must classify them first. Nothing was changed.',
    );
  }
  const system = await findSystem(client);
  const { truncate, deleteOrder } = partition(present, catalog.fks);
  const attribution = attributionColumns(present, catalog.fks);

  const tables = [];
  for (const table of catalog.tables) {
    const { total, keep } = await countTable(client, table, system.userId);
    tables.push({ table, policy: classify(table), total, keep, delete: total - keep });
  }
  const attributionRows = [];
  for (const a of attribution) {
    const params = [system.userId];
    const sql = `SELECT count(*)::int AS n FROM ${rel(a.table)} WHERE ${keepExpr(a.table).replace(/\$1/g, '$1')} AND ${quoteIdent(a.column)} IS NOT NULL AND ${quoteIdent(a.column)} <> $1`;
    attributionRows.push({ ...a, rows: (await client.query(sql, params)).rows[0].n });
  }
  const absent = [...KEEP, ...Object.keys(PARTIAL), ...WIPE].filter((t) => !present.has(t));
  const triggers = await loadTriggers(client);
  const touched = new Set([...WIPE, ...Object.keys(PARTIAL), ...attribution.map((a) => a.table)]);
  const toDisable = triggers.filter((t) => touched.has(t.table) && t.enabled !== 'D');
  return { system, catalog, present, tables, truncate, deleteOrder, attribution: attributionRows, absent, triggers, toDisable };
}

function summarize(plan) {
  const by = (p) => plan.tables.filter((t) => t.policy === p);
  const sum = (rows, f) => rows.reduce((n, r) => n + r[f], 0);
  return {
    systemUserIdPrefix: plan.system.userId.slice(0, 8),
    tables: plan.tables.length,
    wipeRows: sum(by('WIPE'), 'delete'),
    partialRowsToDelete: sum(by('PARTIAL'), 'delete'),
    keepRows: sum(by('KEEP'), 'keep'),
    keptPartialRows: sum(by('PARTIAL'), 'keep'),
    attributionRowsToMove: plan.attribution.reduce((n, a) => n + a.rows, 0),
    triggersToDisableTemporarily: plan.toDisable.length,
  };
}

function renderPlan(plan, log) {
  log(`SYSTEM account: ${plan.system.userId.slice(0, 8)}… (ACTIVE, password set, ACTIVE TOTP factor)`);
  log('');
  log('table                                         policy   rows   keep   delete');
  for (const t of plan.tables) {
    log(`${t.table.padEnd(45)} ${t.policy.padEnd(8)} ${String(t.total).padStart(5)} ${String(t.keep).padStart(6)} ${String(t.delete).padStart(8)}`);
  }
  log('');
  log(`TRUNCATE (one statement, RESTRICT, identity continues): ${plan.truncate.length} tables`);
  log(`DELETE in order (a kept table still references them, or PARTIAL): ${plan.deleteOrder.join(', ')}`);
  for (const a of plan.attribution) {
    log(`attribution -> SYSTEM: ${a.table}.${a.column} (${a.kind}): ${a.rows} row(s)`);
  }
  log(`triggers disabled by name, then restored: ${plan.toDisable.length}`);
  if (plan.absent.length > 0) log(`classified but absent in this database (not yet migrated here; ignored): ${plan.absent.join(', ')}`);
  const wipedInbox = plan.tables.find((t) => t.table === 'sepay_transfer_inbox');
  if (wipedInbox && wipedInbox.delete > 0) {
    log('NOTE: sepay_transfer_inbox is wiped; the poller must stay OFF until sepay_reconciliation_cursor (kept) is checked against the go-live cutover.');
  }
  const s = summarize(plan);
  log('');
  log(`summary: ${s.wipeRows} row(s) in WIPE tables + ${s.partialRowsToDelete} in PARTIAL tables will be deleted; ${s.keepRows} KEEP rows and ${s.keptPartialRows} PARTIAL rows stay; ${s.attributionRowsToMove} attribution value(s) move to SYSTEM`);
}

async function setTriggerState(client, entry, enabled) {
  const target = `${rel(entry.table)}`;
  const name = quoteIdent(entry.name);
  const clause = enabled === 'O' ? 'ENABLE TRIGGER' : enabled === 'A' ? 'ENABLE ALWAYS TRIGGER' : enabled === 'R' ? 'ENABLE REPLICA TRIGGER' : 'DISABLE TRIGGER';
  await client.query(`ALTER TABLE ${target} ${clause} ${name}`);
}

async function assertPostconditions(client, plan) {
  const problems = [];
  const sys = plan.system.userId;

  const users = (await client.query(`SELECT user_id FROM ${rel('users')}`)).rows;
  if (users.length !== 1 || users[0].user_id !== sys) problems.push(`users: expected only the SYSTEM account, found ${users.length} row(s)`);
  const systems = (
    await client.query(
      `SELECT count(*)::int AS n FROM ${rel('users')} u JOIN ${rel('admin_memberships')} m ON m.user_id = u.user_id WHERE m.admin_role = 'SYSTEM' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND u.user_id = $1`,
      [sys],
    )
  ).rows[0].n;
  if (systems !== 1) problems.push(`expected exactly one ACTIVE SYSTEM, found ${systems}`);
  const factor = (await client.query(`SELECT count(*)::int AS n FROM ${rel('admin_totp_factors')} WHERE user_id = $1 AND state = 'ACTIVE'`, [sys])).rows[0].n;
  if (factor !== 1) problems.push('the SYSTEM ACTIVE TOTP factor is missing');

  for (const t of plan.tables) {
    const now = await countTable(client, t.table, sys);
    const expected = t.policy === 'KEEP' ? t.total : t.policy === 'WIPE' ? 0 : t.keep;
    if (now.total !== expected) problems.push(`${t.table}: ${now.total} row(s) remain, expected ${expected}`);
  }

  for (const fk of plan.catalog.fks) {
    const notNull = fk.childCols.map((c) => `c.${quoteIdent(c)} IS NOT NULL`).join(' AND ');
    const match = fk.childCols.map((c, i) => `p.${quoteIdent(fk.parentCols[i])} = c.${quoteIdent(c)}`).join(' AND ');
    const orphans = (await client.query(`SELECT count(*)::int AS n FROM ${rel(fk.child)} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${rel(fk.parent)} p WHERE ${match})`)).rows[0].n;
    if (orphans > 0) problems.push(`${orphans} orphan row(s) in ${fk.child} (${fk.name})`);
  }
  for (const a of plan.attribution) {
    const left = (await client.query(`SELECT count(*)::int AS n FROM ${rel(a.table)} WHERE ${quoteIdent(a.column)} IS NOT NULL AND ${quoteIdent(a.column)} <> $1`, [sys])).rows[0].n;
    if (left > 0) problems.push(`${a.table}.${a.column}: ${left} value(s) still point at a deleted account`);
  }
  const after = await loadTriggers(client);
  const key = (t) => `${t.table}.${t.name}=${t.enabled}`;
  const before = plan.triggers.map(key).join('|');
  if (after.map(key).join('|') !== before) problems.push('trigger enable states differ from the state before the purge');

  if (problems.length > 0) throw new PurgeError(`post-condition check failed; the transaction is rolled back:\n  - ${problems.join('\n  - ')}`, problems);
}

/**
 * Dry run (execute=false) or the real purge (execute=true and confirmed=true). Returns { mode, plan, summary }.
 * `backup` is the evidence returned by checkBackupFreshness; it is required for execute.
 */
async function purge(client, { execute = false, confirmed = false, backup, log = () => undefined } = {}) {
  if (execute && confirmed !== true) throw new PurgeError('REFUSED: --execute needs the typed confirmation. Nothing was changed.');
  if (execute && !(backup && backup.ok === true)) throw new PurgeError('REFUSED: no backup newer than the allowed age was found. Nothing was changed.');

  await client.query(execute ? 'BEGIN' : 'BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    if (execute) await client.query('SELECT pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);

    const plan = await buildPlan(client);
    renderPlan(plan, log);
    if (!execute) {
      await client.query('ROLLBACK');
      log('\nDRY RUN: nothing was written.');
      return { mode: 'dry-run', plan, summary: summarize(plan) };
    }

    const sys = plan.system.userId;
    for (const entry of plan.toDisable) await setTriggerState(client, entry, 'D');
    await client.query('SET CONSTRAINTS ALL DEFERRED');

    // 1. Attribution moves to SYSTEM before any account is deleted (the foreign keys of the kept configuration).
    for (const a of plan.attribution) {
      if (a.rows === 0) continue;
      await client.query(
        `UPDATE ${rel(a.table)} SET ${quoteIdent(a.column)} = $1 WHERE ${keepExpr(a.table)} AND ${quoteIdent(a.column)} IS NOT NULL AND ${quoteIdent(a.column)} <> $1`,
        [sys],
      );
    }
    // 2. The closed set of wipe tables in one TRUNCATE ... RESTRICT (CONTINUE IDENTITY is the default and is not overridden).
    if (plan.truncate.length > 0) await client.query(`TRUNCATE TABLE ${plan.truncate.map(rel).join(', ')} RESTRICT`);
    // 3. Everything else by DELETE, children before the tables they reference; PARTIAL tables only lose the rows outside their keep predicate.
    for (const table of plan.deleteOrder) {
      const kind = classify(table);
      if (kind === 'WIPE') await client.query(`DELETE FROM ${rel(table)}`);
      else await client.query(`DELETE FROM ${rel(table)} WHERE NOT ${keepExpr(table)}`, usesSystemParam(table) ? [sys] : []);
    }

    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const entry of plan.toDisable) await setTriggerState(client, entry, entry.enabled);
    await assertPostconditions(client, plan);
    await client.query('COMMIT');
    log('\nEXECUTED: committed.');
    return { mode: 'execute', plan, summary: summarize(plan) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** The state after a commit, read on its own transaction: rows left per table and whether SYSTEM can still sign in. */
async function finalReport(client) {
  const catalog = await loadCatalog(client);
  const system = await findSystem(client);
  const rows = [];
  for (const table of catalog.tables) {
    rows.push({ table, rows: (await client.query(`SELECT count(*)::int AS n FROM ${rel(table)}`)).rows[0].n });
  }
  const sessions = (await client.query(`SELECT (SELECT count(*) FROM ${rel('sessions')})::int + (SELECT count(*) FROM ${rel('admin_sessions')})::int AS n`)).rows[0].n;
  return {
    rows,
    systemLogin: { ready: true, userIdPrefix: system.userId.slice(0, 8), checks: 'user ACTIVE, membership SYSTEM ACTIVE, password credential present, TOTP factor ACTIVE', sessionsLeft: sessions },
  };
}

/**
 * Backup gate. A backup is recent when EITHER the verified backup record of M12 (app.backup_records, state SUCCEEDED, which the table's
 * CHECK ties to an encrypted, verified copy) OR a manifest/encrypted file in the backup spool is not older than maxAgeMinutes.
 */
async function checkBackupFreshness(client, { dir, maxAgeMinutes = 60, now = Date.now() } = {}) {
  const evidence = [];
  try {
    const row = (await client.query(`SELECT max(finished_at) AS at FROM ${rel('backup_records')} WHERE state = 'SUCCEEDED'`)).rows[0];
    if (row && row.at) evidence.push({ source: 'backup_records', at: new Date(row.at).getTime() });
  } catch {
    /* table not readable: the file evidence below may still prove it */
  }
  if (dir) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!/^ship11-[A-Za-z_]+-\d{8}T\d{6}Z-[0-9a-f]{8}\.(manifest\.json|tar\.enc)$/.test(name)) continue;
        evidence.push({ source: `spool:${name.split('.').slice(1).join('.')}`, at: fs.statSync(path.join(dir, name)).mtimeMs });
      }
    } catch {
      /* directory missing: reported below */
    }
  }
  const newest = evidence.sort((a, b) => b.at - a.at)[0];
  if (!newest) return { ok: false, reason: 'no backup record and no backup file found' };
  const ageMinutes = Math.floor((now - newest.at) / 60000);
  if (ageMinutes < -5) return { ok: false, reason: 'the newest backup is dated in the future', ageMinutes };
  if (ageMinutes > maxAgeMinutes) return { ok: false, reason: `the newest backup is ${ageMinutes} minute(s) old; at most ${maxAgeMinutes} allowed`, ageMinutes, source: newest.source };
  return { ok: true, ageMinutes, source: newest.source };
}

module.exports = { PurgeError, buildPlan, purge, finalReport, checkBackupFreshness, partition, attributionColumns, ADVISORY_LOCK_KEY };
