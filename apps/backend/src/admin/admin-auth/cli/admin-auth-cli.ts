import { Readable } from 'node:stream';
import { Pool } from 'pg';
import { AuditWriter } from '../../../platform/audit/audit-writer';
import { AdminIdentityParticipant } from '../../../accounts/auth/admin-identity-participant';
import { AdminPasswordVerifier } from '../../../accounts/auth/admin-password-verifier';
import { Argon2idPasswordHasher } from '../../../accounts/auth/password-hasher';
import { UserRepository } from '../../../accounts/auth/user-repository';
import { safeErrorCode } from '../../../platform/common/safe-error';
import { loadLimiterConfig } from '../../../platform/config/admin-auth-config';
import { poolClientSource } from '../../../platform/transaction/pg-client-source';
import { TransactionManager } from '../../../platform/transaction/transaction-manager';
import { AdminBootstrapService } from '../admin-bootstrap-service';
import { AdminCliError } from '../admin-cli-errors';
import { AdminLimitConfigRepository } from '../admin-limit-config-repository';
import { AdminLimitConfigService } from '../admin-limit-config-service';
import { AdminMembershipRepository } from '../admin-membership-repository';
import { runSystemRecoveryCli } from './system-recovery-cli';
import {
  CliEnvSource,
  SelfHostedIdentityRow,
  connectedIdentityMatches,
  resolveCliTarget,
  selfHostedIdentityProblem,
} from './cli-target-guard';
import { CliInputError, readBootstrapInput } from './stdin-input';

export const SELF_HOSTED_IDENTITY_SQL =
  'SELECT current_database() AS database_name, current_user AS user_name, session_user AS session_user_name, ' +
  'inet_server_port() AS server_port, ' +
  'COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS tls, ' +
  '(SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS privileged';

export type AdminCliCommand = 'init-limit-config' | 'bootstrap-system' | 'recover-system';

export interface AdminCliIo {
  readonly env: CliEnvSource;
  readonly argv?: readonly string[];
  readonly stdin: Readable;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export async function runAdminAuthCli(command: string, io: AdminCliIo): Promise<number> {
  const program = `admin-auth:${command}`;
  const fail = (message: string, code = 1): number => {
    io.err(`${program}: ${message}`);
    return code;
  };
  if (command === 'recover-system') {
    return runSystemRecoveryCli(io);
  }
  if (command !== 'init-limit-config' && command !== 'bootstrap-system') {
    return fail('unknown command', 2);
  }

  const resolved = resolveCliTarget(io.env);
  if (!resolved.ok) {
    return fail(resolved.problem);
  }
  const limiter = loadLimiterConfig(io.env);
  if (!limiter.ok) {
    return fail(`invalid or missing configuration. Check environment variable(s): ${limiter.invalid.join(', ')}`);
  }

  let input: { phoneNormalized: string; password: string } | undefined;
  if (command === 'bootstrap-system') {
    try {
      input = await readBootstrapInput(io.stdin);
    } catch (error) {
      return fail(error instanceof CliInputError ? 'INVALID_INPUT: stdin must be one JSON object with exactly "phone" and "password"' : 'INVALID_INPUT');
    }
  }

  const { target } = resolved;
  const pool = new Pool({
    connectionString: target.connectionString,
    ...(target.tls === undefined ? {} : { ssl: { ca: target.tls.ca, rejectUnauthorized: true } }),
    max: 2,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
    query_timeout: 15_000,
  });
  pool.on('error', () => undefined);

  try {
    if (target.selfHosted) {
      const identity = await pool.query<SelfHostedIdentityRow>(SELF_HOSTED_IDENTITY_SQL);
      const problem = selfHostedIdentityProblem(identity.rows[0]);
      if (problem !== undefined) {
        return fail(problem);
      }
    } else {
      const identity = await pool.query<{ database_name: string; user_name: string }>(
        'SELECT current_database() AS database_name, current_user AS user_name',
      );
      const reported = identity.rows[0];
      if (reported === undefined || !connectedIdentityMatches(target, { database: reported.database_name, user: reported.user_name })) {
        return fail('refused: the connected database and role are not the allowed target for this APP_ENV');
      }
    }

    const transactions = new TransactionManager(poolClientSource(pool), { timeoutMs: 30_000, idleInTransactionTimeoutMs: 15_000 });
    const limitConfig = new AdminLimitConfigService(transactions, new AdminLimitConfigRepository());

    if (command === 'init-limit-config') {
      const outcome = await limitConfig.initialize(limiter.limiter);
      io.out(`${program}: ${outcome === 'CREATED' ? 'created' : 'unchanged'}`);
      return 0;
    }

    if (input === undefined) {
      return fail('INVALID_INPUT');
    }
    const bootstrap = new AdminBootstrapService(
      transactions,
      new AdminIdentityParticipant(new UserRepository()),
      new AdminMembershipRepository(),
      limitConfig,
      new AdminPasswordVerifier(new Argon2idPasswordHasher()),
      new AuditWriter(),
    );
    const outcome = await bootstrap.bootstrapSystem(input, limiter.limiter);
    io.out(`${program}: ${outcome === 'CREATED' ? 'created' : 'unchanged'}`);
    return 0;
  } catch (error) {
    if (error instanceof AdminCliError) {
      return fail(`refused: ${error.code}`);
    }
    return fail(`failed (code ${safeErrorCode(error)})`);
  } finally {
    await pool.end().catch(() => undefined);
  }
}
