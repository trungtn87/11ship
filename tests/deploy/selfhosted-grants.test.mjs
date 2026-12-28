
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (relative) => fileURLToPath(new URL(`../../${relative}`, import.meta.url));
const read = (relative) => readFileSync(root(relative), 'utf8');

const KINDS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];

function runbookMatrix() {
  const lines = read('ops/runbooks/render-supabase-staging.md').replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.startsWith('| Table | Privileges'));
  assert.ok(start >= 0, 'runbook grants table not found');
  const matrix = new Map();
  for (const line of lines.slice(start + 2)) {
    const match = /^\| ([a-z_]+) \| ([^|]+) \|$/.exec(line);
    if (match === null) break;
    matrix.set(match[1], (match[2].split('(')[0].match(/SELECT|INSERT|UPDATE|DELETE/g) ?? []).sort());
  }
  return matrix;
}

const SCHEMA_USAGE = 'GRANT USAGE ON SCHEMA app TO ship11_app';

function sqlStatements() {
  const text = read('ops/selfhosted/02-runtime-grants.sql');
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  return code
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '' && statement !== SCHEMA_USAGE);
}

const COLUMN_GRANT = /^GRANT (UPDATE) \(([a-z_]+)\) ON app\.([a-z_]+) TO ship11_app$/;

function migrationRelations() {
  const dir = root('database/migrations');
  const tables = new Set();
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql'))) {
    const up = readFileSync(`${dir}/${name}`, 'utf8').split(/^-- Down Migration/m)[0];
    for (const match of up.matchAll(/^\s*CREATE (?:TABLE|VIEW) app\.([a-z_]+)\s*(?:\(|AS\b)/gm)) {
      tables.add(match[1]);
    }
    for (const match of up.matchAll(/^\s*DROP (?:TABLE|VIEW) app\.([a-z_]+)/gm)) {
      tables.delete(match[1]);
    }
  }
  return tables;
}

describe('ops/selfhosted/02-runtime-grants.sql', () => {
  const all = sqlStatements();
  const statements = all.filter((statement) => !COLUMN_GRANT.test(statement));
  const columns = all.map((statement) => COLUMN_GRANT.exec(statement)).filter((match) => match !== null).map((match) => `${match[3]}.${match[2]}:${match[1]}`);
  const parsed = new Map();
  for (const statement of statements) {
    const match = /^GRANT ((?:SELECT|INSERT|UPDATE|DELETE)(?:, (?:SELECT|INSERT|UPDATE|DELETE))*) ON app\.([a-z_]+) TO ship11_app$/.exec(statement);
    parsed.set(match?.[2] ?? `UNPARSED: ${statement.slice(0, 40)}`, match === null ? [] : match[1].split(', ').sort());
  }

  test('the schema usage grant survives a pg_restore --clean, so the runtime role can read tables again', () => {
    assert.match(read('ops/selfhosted/02-runtime-grants.sql'), /^GRANT USAGE ON SCHEMA app TO ship11_app;$/m);
  });

  test('every statement is one explicit per-table GRANT to ship11_app (no ALL, no PUBLIC, no default privileges, no sequence)', () => {
    assert.ok([...parsed.keys()].every((key) => !key.startsWith('UNPARSED')), `unexpected statement: ${[...parsed.keys()].find((key) => key.startsWith('UNPARSED'))}`);
    assert.equal(parsed.size, statements.length, 'no table is granted twice');
    const text = read('ops/selfhosted/02-runtime-grants.sql');
    assert.doesNotMatch(text.replace(/--.*$/gm, ''), /\b(ALL|PUBLIC|DEFAULT PRIVILEGES|SEQUENCE|TRUNCATE|REFERENCES|TRIGGER|WITH GRANT OPTION|pgmigrations)\b/i);
  });

  test('the only column grant is the outcome of a consumed notification event, and the VPS check verifies it', () => {
    assert.deepEqual(columns, ['notification_consumed_events.outcome:UPDATE']);
    assert.match(read('ops/selfhosted/04-check-runtime-grants.sql'), /VALUES \('notification_consumed_events', 'outcome', 'UPDATE'\)/);
  });

  test('the VPS check reports an error when the runtime role holds UPDATE on the whole notification_consumed_events table', () => {
    const check = read('ops/selfhosted/04-check-runtime-grants.sql');
    assert.match(check, /column_only_tables\(table_name, privilege\) AS \(\s*VALUES \('notification_consumed_events', 'UPDATE'\)\s*\)/);
    assert.match(check, /has_table_privilege\('ship11_app', to_regclass\('app\.' \|\| table_name\), privilege\) THEN 'EXTRA_PRIVILEGE'/);
    assert.match(check, /UNION ALL SELECT \* FROM column_only_checks/);
    const wholeTable = all.filter((statement) => /^GRANT .*\bUPDATE\b.* ON app\.notification_consumed_events TO ship11_app$/.test(statement) && !COLUMN_GRANT.test(statement));
    assert.deepEqual(wholeTable, []);
  });

  test('is the same matrix as the runbook table, row by row', () => {
    const matrix = runbookMatrix();
    assert.deepEqual([...parsed.keys()].sort(), [...matrix.keys()].sort());
    for (const [table, privileges] of matrix) {
      assert.deepEqual(parsed.get(table), privileges, table);
    }
  });

  test('the read-only VPS privilege check covers the full table matrix and all explicitly granted functions', () => {
    const check = read('ops/selfhosted/04-check-runtime-grants.sql');
    const expected = new Map([...check.matchAll(/\('([a-z_]+)', ARRAY\[([^\]]+)\]::text\[\]\)/g)].map((match) =>
      [match[1], [...match[2].matchAll(/'([A-Z]+)'/g)].map((privilege) => privilege[1]).sort()]));
    assert.deepEqual(expected, parsed);
    const functions = [...read('ops/selfhosted/03-runtime-function-grants.sql').matchAll(/^GRANT EXECUTE ON FUNCTION (app\.[a-z_]+\([^)]*\))/gm)].map((match) => match[1]);
    for (const signature of functions) assert.ok(check.includes(`'${signature}'`), signature);
    assert.match(check, /BEGIN READ ONLY;/);
    const code = check.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''");
    assert.doesNotMatch(code, /\b(?:GRANT|REVOKE|INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|COPY)\b/i);
  });

  test('covers exactly the tables and views the migrations create', () => {
    assert.deepEqual([...parsed.keys()].sort(), [...migrationRelations()].sort());
    assert.ok(parsed.size >= 28);
  });

  test('keeps the append-only and write-once rules: audit_logs SELECT + INSERT only (never UPDATE or DELETE); limiter configuration SELECT only; no DELETE where a trigger forbids it', () => {
    assert.deepEqual(parsed.get('audit_logs'), ['INSERT', 'SELECT']);
    assert.deepEqual(parsed.get('admin_auth_limit_config'), ['SELECT']);
    for (const table of ['admin_invitations', 'admin_sensitive_operations', 'admin_activation_attempts', 'admin_activation_otp_challenges', 'customer_profiles', 'user_consents']) {
      assert.ok(!(parsed.get(table) ?? []).includes('DELETE'), table);
    }
    assert.deepEqual(parsed.get('user_consents'), ['INSERT', 'SELECT']);
    assert.deepEqual(parsed.get('driver_wallets'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('wallet_ledger_entries'), ['INSERT', 'SELECT']);
    assert.deepEqual(parsed.get('wallet_holds'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('delivery_events'), ['INSERT', 'SELECT']);
    for (const table of ['wallet_bank_transactions', 'wallet_topups']) {
      assert.deepEqual(parsed.get(table), ['INSERT', 'SELECT'], table);
    }
    assert.deepEqual(parsed.get('system_owned_bank_accounts'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('admin_finance_grants'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('wallet_topup_requests'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('wallet_withdrawals'), ['INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual(parsed.get('wallet_withdrawal_events'), ['INSERT', 'SELECT']);
    assert.deepEqual(parsed.get('wallet_commission_policies'), ['INSERT', 'SELECT']);
    for (const privileges of parsed.values()) {
      assert.ok(privileges.every((kind) => KINDS.includes(kind)));
    }
  });
});

describe('ops/selfhosted/05-rollback-complaint-attachment-delete.sql (#261 rollback)', () => {
  test('revokes exactly the DELETE on app.complaint_attachments that 02 grants, and changes nothing else', () => {
    const granted = read('ops/selfhosted/02-runtime-grants.sql').match(/^GRANT ([A-Z, ]+) ON app\.complaint_attachments TO ship11_app;$/m);
    assert.ok(granted, '02 grants complaint_attachments');
    assert.ok(granted[1].split(', ').includes('DELETE'));
    const code = read('ops/selfhosted/05-rollback-complaint-attachment-delete.sql').replace(/--.*$/gm, '');
    const revokes = [...code.matchAll(/REVOKE ([A-Z, ]+) ON app\.([a-z_]+) FROM ship11_app;/g)].map((match) => [match[2], match[1]]);
    assert.deepEqual(revokes, [['complaint_attachments', 'DELETE']]);
    assert.doesNotMatch(code, /\b(GRANT|TRUNCATE|ALTER|CREATE|DROP|INSERT|UPDATE|ALL)\b/i);
    assert.match(code, /current_database\(\) <> 'ship11_staging'/);
  });
});

describe('ops/selfhosted configuration files', () => {
  test('pg_hba.conf allows only TLS + SCRAM from loopback for the two project roles on ship11_staging, and rejects everything else', () => {
    const rules = read('ops/selfhosted/pg_hba.conf')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
      .map((line) => line.trim().split(/\s+/));
    assert.deepEqual(rules, [
      ['local', 'all', 'postgres', 'peer'],
      ['hostssl', 'ship11_staging', 'ship11_app', '127.0.0.1/32', 'scram-sha-256'],
      ['hostssl', 'ship11_staging', 'ship11_app', '::1/128', 'scram-sha-256'],
      ['hostssl', 'ship11_staging', 'ship11_migrator', '127.0.0.1/32', 'scram-sha-256'],
      ['hostssl', 'ship11_staging', 'ship11_migrator', '::1/128', 'scram-sha-256'],
      ['host', 'all', 'all', 'all', 'reject'],
    ]);
    assert.doesNotMatch(read('ops/selfhosted/pg_hba.conf').replace(/#.*$/gm, ''), /\b(trust|md5|password)\b/);
  });

  test('postgresql-ship11.conf listens on localhost only and requires TLS 1.3 with SCRAM', () => {
    const settings = new Map(
      read('ops/selfhosted/postgresql-ship11.conf')
        .split('\n')
        .filter((line) => /^[a-z_]+\s*=/.test(line))
        .map((line) => {
          const [key, ...value] = line.split('=');
          return [key.trim(), value.join('=').replace(/#.*$/, '').trim()];
        }),
    );
    assert.equal(settings.get('listen_addresses'), "'localhost'");
    assert.equal(settings.get('port'), '5432');
    assert.equal(settings.get('ssl'), 'on');
    assert.equal(settings.get('ssl_min_protocol_version'), "'TLSv1.3'");
    assert.equal(settings.get('password_encryption'), "'scram-sha-256'");
  });

  test('01-roles-database.sql creates the two non-superuser roles and the database and schema the contract names, with no password in the file', () => {
    const sql = read('ops/selfhosted/01-roles-database.sql');
    const code = sql.replace(/^--.*$/gm, '');
    assert.match(code, /CREATE ROLE ship11_migrator LOGIN PASSWORD :'migrator_password'\s+NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;/);
    assert.match(code, /CREATE ROLE ship11_app LOGIN PASSWORD :'app_password'\s+NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;/);
    assert.match(code, /CREATE DATABASE ship11_staging /);
    assert.match(code, /CREATE SCHEMA app AUTHORIZATION ship11_migrator;/);
    assert.match(code, /GRANT USAGE ON SCHEMA app TO ship11_app;/);
    assert.doesNotMatch(code, /\bSUPERUSER\b(?<!NOSUPERUSER)/);
    assert.doesNotMatch(code, /PASSWORD\s+'/);
  });

  test('make-pki.sh names localhost only (no IP address), refuses to overwrite, and never prints key material', () => {
    const script = read('ops/selfhosted/make-pki.sh');
    assert.match(script, /subjectAltName = DNS:localhost\r?\n/);
    assert.doesNotMatch(script, /IP:/);
    assert.match(script, /already exists/);
    assert.doesNotMatch(script, /cat\s+\S*\.key|echo\s+.*\.key"?\s*\)/);
  });
});
