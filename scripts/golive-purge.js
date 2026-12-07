'use strict';

// `node scripts/golive-purge.js [--execute] [--report-file <file>]` — go-live data purge (issue #439): keeps ONLY the
// SYSTEM account and the configuration allowlist (scripts/lib/golive-purge-policy.js), wipes every other account and all test business data.
//
// Default is a DRY RUN: prints the rows that would be deleted / kept per table and writes nothing. --execute additionally needs the exact
// confirmation text typed back on the terminal. Run it as the OWNER role from /root/ship11-secrets/operator.env:
//   set -a; . /root/ship11-secrets/operator.env; set +a; node scripts/golive-purge.js
// Needs `npm run build` first (the TLS rules are the compiled application's). Same target contract as db:migrate:remote: SELF_HOSTED only,
// ship11_migrator, verified TLS, MIGRATION_CONFIRM_TARGET typed in the environment. Nothing here prints a URL, password or key.

const { existsSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { TARGET_SELF_HOSTED } = require('./db-remote-target.js');
const { checkRemoteTargets, checkConnectedIdentity } = require('./db-migrate-remote.js');
const engineLib = require('./lib/golive-purge.js');
const { PurgeError } = engineLib;

const PROGRAM = 'golive-purge';
const MAX_BACKUP_AGE_MINUTES = 60;
const EXIT_COMMITTED_REPORT_FAILED = 2; // committed, only the report failed
const EXIT_UNKNOWN = 3; // the connection was lost while COMMIT was in flight

function parseArgs(argv) {
  const opts = { execute: false, reportFile: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') opts.execute = true;
    else if (arg === '--report-file' && argv[i + 1]) opts.reportFile = argv[++i];
    else return { problem: `unknown argument ${arg}. Options: --execute, --report-file <file>.` };
  }
  return opts;
}

function readLine(prompt, stdin = process.stdin, stdout = process.stdout) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stdout, terminal: false });
    stdout.write(prompt);
    // The first resolve wins: settle with the typed line BEFORE closing (close fires synchronously and would otherwise resolve ''), and with ''
    // only when the input ended without a line (EOF).
    rl.once('line', (line) => {
      resolve(line.replace(/\r$/, ''));
      rl.close();
    });
    rl.once('close', () => resolve(''));
  });
}

function loadDefaultDeps() {
  const dist = path.join(__dirname, '..', 'apps', 'backend', 'dist');
  const tlsModule = path.join(dist, 'platform', 'database', 'tls-config.js');
  const safeErrorModule = path.join(dist, 'platform', 'common', 'safe-error.js');
  if (!existsSync(tlsModule) || !existsSync(safeErrorModule)) return undefined;
  const { Client } = require('pg');
  return { resolveDatabaseTls: require(tlsModule).resolveDatabaseTls, safeErrorCode: require(safeErrorModule).safeErrorCode, createClient: (config) => new Client(config) };
}

async function main({ argv, env, deps = loadDefaultDeps(), out = console.log, err = console.error, ask = readLine, engine = engineLib, identity = checkConnectedIdentity }) {
  const { buildPlan, purge, checkBackupFreshness } = engine;
  const fail = (message) => {
    err(`${PROGRAM}: ${message}`);
    return 1;
  };
  const opts = parseArgs(argv);
  if (opts.problem) return fail(opts.problem);
  if (env.APP_ENV !== 'production') return fail('APP_ENV must be production (operator.env of the VPS).');
  if (!deps) return fail('the compiled application is missing. Run "npm run build" first.');

  const targets = checkRemoteTargets(env);
  if (targets.problem !== undefined) return fail(targets.problem);
  if (targets.kind !== TARGET_SELF_HOSTED) return fail('only the self-hosted VPS database (DB_REMOTE_TARGET=SELF_HOSTED) is supported.');
  const tls = deps.resolveDatabaseTls({ env, required: true, databaseUrl: targets.rawUrl });
  if (!tls.ok || tls.tls === undefined) return fail('invalid or missing TLS configuration (DB_SSL_CA / DB_SSL_CA_FILE).');
  if (env.MIGRATION_CONFIRM_TARGET !== targets.confirmTarget) return fail(`confirm the target by setting MIGRATION_CONFIRM_TARGET=${targets.confirmTarget}`);

  const client = deps.createClient({ connectionString: targets.rawUrl, ssl: { ca: tls.tls.ca, rejectUnauthorized: true }, connectionTimeoutMillis: 10_000 });
  client.on('error', () => undefined);
  try {
    await client.connect();
    const identityProblem = await identity(client);
    if (identityProblem !== undefined) return fail(identityProblem);
    out(`${PROGRAM}: connected over verified TLS to ${targets.confirmTarget} as the migration role. Mode: ${opts.execute ? 'EXECUTE' : 'DRY RUN (nothing is written)'}`);

    // The evidence is one verified backup record of this database, measured from its start time (see checkBackupFreshness). The dry run reports
    // the gate but does not stop on it.
    const backup = await checkBackupFreshness(client, { maxAgeMinutes: MAX_BACKUP_AGE_MINUTES });
    out(`${PROGRAM}: backup gate (${MAX_BACKUP_AGE_MINUTES} min): ${backup.ok ? `OK, backup ${backup.backupId.slice(0, 8)} started ${backup.ageMinutes} min ago (${backup.source})` : `NOT MET: ${backup.reason}`}`);

    let confirmed = false;
    let systemUserId;
    if (opts.execute) {
      if (!backup.ok) return fail('REFUSED: take a backup first (ops/backup/backup.sh), then run again within 60 minutes. Nothing was changed.');
      const plan = await buildPlan(client); // refusal reasons (no/many SYSTEM, unclassified table, unapproved trigger) surface before the prompt
      systemUserId = plan.system.userId;
      const phrase = `WIPE ${targets.confirmTarget} KEEP SYSTEM ${systemUserId.slice(0, 8)}`;
      out(`${PROGRAM}: this permanently deletes every account except SYSTEM and all test business data (see the dry run). Type exactly:\n  ${phrase}`);
      const typed = await ask('> ');
      if (typed !== phrase) return fail('the confirmation text did not match. Nothing was changed.');
      confirmed = true;
    }

    let result;
    try {
      // The engine re-checks the confirmed SYSTEM id and the approved backup under its lock, right before the first write.
      result = await purge(client, { execute: opts.execute, confirmed, backup, systemUserId, maxBackupAgeMinutes: MAX_BACKUP_AGE_MINUTES, log: out });
    } catch (error) {
      if (error instanceof PurgeError && error.outcome === 'UNKNOWN') {
        err(`${PROGRAM}: ${error.message}`);
        return EXIT_UNKNOWN;
      }
      throw error;
    }
    if (!opts.execute) return 0;

    // From here the purge IS committed: nothing below may say it was rolled back.
    out(`\n${PROGRAM}: EXECUTED: committed.`);
    try {
      const report = await engine.finalReport(client);
      out(`\n${PROGRAM}: rows left per table:`);
      for (const r of report.rows) out(`  ${r.table.padEnd(45)} ${r.rows}`);
      out(`${PROGRAM}: SYSTEM account structure intact: ${report.systemLogin.structureOk ? 'YES' : 'NO'} (${report.systemLogin.checks}); sessions left: ${report.systemLogin.sessionsLeft}`);
      out(`${PROGRAM}: a real sign-in was NOT tested here: sign in as SYSTEM with the password and a TOTP code before reopening the system.`);
      if (opts.reportFile) {
        writeFileSync(opts.reportFile, JSON.stringify({ at: new Date().toISOString(), summary: result.summary, rows: report.rows, systemLogin: report.systemLogin }, null, 2), { mode: 0o600 });
      }
    } catch (error) {
      err(`${PROGRAM}: COMMITTED: the purge IS applied and is NOT rolled back. Only the report failed (${deps.safeErrorCode(error)}). Run the dry run (no --execute) to see the state, and treat the system as purged.`);
      return EXIT_COMMITTED_REPORT_FAILED;
    }
    return 0;
  } catch (error) {
    if (error instanceof PurgeError) return fail(error.message);
    return fail(`unexpected failure before the commit (${deps.safeErrorCode(error)}); the transaction was rolled back, nothing was changed.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

module.exports = { main, parseArgs, readLine, PROGRAM };

if (require.main === module) {
  main({ argv: process.argv.slice(2), env: process.env }).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error(`${PROGRAM}: unexpected failure.`);
      process.exitCode = 1;
    },
  );
}
