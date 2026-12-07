'use strict';

// `node scripts/golive-purge.js [--execute] [--backup-dir <dir>] [--report-file <file>]` — go-live data purge (issue #439): keeps ONLY the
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
const { PurgeError, buildPlan, purge, finalReport, checkBackupFreshness } = require('./lib/golive-purge.js');

const PROGRAM = 'golive-purge';
const DEFAULT_BACKUP_DIR = '/var/backups/11ship/spool';
const MAX_BACKUP_AGE_MINUTES = 60;

function parseArgs(argv) {
  const opts = { execute: false, backupDir: process.env.BACKUP_DIR || DEFAULT_BACKUP_DIR, reportFile: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') opts.execute = true;
    else if (arg === '--backup-dir' && argv[i + 1]) opts.backupDir = argv[++i];
    else if (arg === '--report-file' && argv[i + 1]) opts.reportFile = argv[++i];
    else return { problem: `unknown argument ${arg}. Options: --execute, --backup-dir <dir>, --report-file <file>.` };
  }
  return opts;
}

function readLine(prompt, stdin = process.stdin, stdout = process.stdout) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stdout, terminal: false });
    stdout.write(prompt);
    rl.once('line', (line) => {
      rl.close();
      resolve(line.replace(/\r$/, ''));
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

async function main({ argv, env, deps = loadDefaultDeps(), out = console.log, err = console.error, ask = readLine }) {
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
    const identityProblem = await checkConnectedIdentity(client);
    if (identityProblem !== undefined) return fail(identityProblem);
    out(`${PROGRAM}: connected over verified TLS to ${targets.confirmTarget} as the migration role. Mode: ${opts.execute ? 'EXECUTE' : 'DRY RUN (nothing is written)'}`);

    // Refuse BEFORE anything else when the gate cannot be met; the dry run reports the same gate but does not stop on it.
    const backup = await checkBackupFreshness(client, { dir: opts.backupDir, maxAgeMinutes: MAX_BACKUP_AGE_MINUTES });
    out(`${PROGRAM}: backup gate (${MAX_BACKUP_AGE_MINUTES} min): ${backup.ok ? `OK, newest ${backup.ageMinutes} min old (${backup.source})` : `NOT MET: ${backup.reason}`}`);

    let confirmed = false;
    if (opts.execute) {
      if (!backup.ok) return fail('REFUSED: take a backup first (ops/backup/backup.sh), then run again within 60 minutes. Nothing was changed.');
      const plan = await buildPlan(client); // refusal reasons (no/many SYSTEM, unclassified table) surface before the prompt
      const phrase = `WIPE ${targets.confirmTarget} KEEP SYSTEM ${plan.system.userId.slice(0, 8)}`;
      out(`${PROGRAM}: this permanently deletes every account except SYSTEM and all test business data (see the dry run). Type exactly:\n  ${phrase}`);
      const typed = await ask('> ');
      if (typed !== phrase) return fail('the confirmation text did not match. Nothing was changed.');
      confirmed = true;
    }

    const result = await purge(client, { execute: opts.execute, confirmed, backup, log: out });
    if (opts.execute) {
      const report = await finalReport(client);
      out(`\n${PROGRAM}: rows left per table:`);
      for (const r of report.rows) out(`  ${r.table.padEnd(45)} ${r.rows}`);
      out(`${PROGRAM}: SYSTEM can sign in: ${report.systemLogin.ready ? 'YES' : 'NO'} (${report.systemLogin.checks}); sessions left: ${report.systemLogin.sessionsLeft}`);
      if (opts.reportFile) {
        writeFileSync(opts.reportFile, JSON.stringify({ at: new Date().toISOString(), summary: result.summary, rows: report.rows, systemLogin: report.systemLogin }, null, 2), { mode: 0o600 });
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof PurgeError) return fail(error.message);
    return fail(`unexpected failure (${deps.safeErrorCode(error)}); the transaction was rolled back, nothing was changed.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

module.exports = { main, parseArgs, PROGRAM };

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
