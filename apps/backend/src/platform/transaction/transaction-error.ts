import { isSqlState, safeErrorCode } from '../common/safe-error';
import { TechnicalError, TechnicalErrorKind } from '../common/app-errors';

export type TransactionFailureReason =
  | 'ACQUIRE_FAILED'
  | 'BEGIN_FAILED'
  | 'DEADLINE_EXCEEDED'
  | 'CONNECTION_LOST'
  | 'CLIENT_STATE_UNKNOWN'
  | 'SERIALIZATION_FAILURE'
  | 'DEADLOCK_DETECTED'
  | 'COMMIT_REJECTED'
  | 'CONTEXT_CLOSED'
  | 'CONTROL_STATEMENT'
  | 'INVALID_STATEMENT'
  | 'NESTED_TRANSACTION'
  | 'DETACHED_QUERY';

const PROGRAMMING_ERRORS: ReadonlySet<TransactionFailureReason> = new Set([
  'CONTEXT_CLOSED',
  'CONTROL_STATEMENT',
  'INVALID_STATEMENT',
  'NESTED_TRANSACTION',
  'DETACHED_QUERY',
]);

const CODELESS_DRIVER_FAILURES: ReadonlyMap<string, string> = new Map([
  ['timeout exceeded when trying to connect', 'ETIMEDOUT'],
  ['Connection terminated due to connection timeout', 'ETIMEDOUT'],
  ['Query read timeout', 'ETIMEDOUT'],
  ['Connection terminated unexpectedly', 'ECONNRESET'],
]);

export function driverFailureCode(error: unknown): string | undefined {
  const code = safeErrorCode(error);
  if (code !== 'UNKNOWN') {
    return code;
  }
  return error instanceof Error ? CODELESS_DRIVER_FAILURES.get(error.message) : undefined;
}

export class TransactionError extends TechnicalError {
  readonly reason: TransactionFailureReason;
  readonly sqlState: string | undefined;
  readonly causeCode: string | undefined;

  constructor(reason: TransactionFailureReason, sqlState?: string, causeCode?: string) {
    const kind: TechnicalErrorKind = PROGRAMMING_ERRORS.has(reason) ? 'internal' : 'unavailable';
    super(kind, `Transaction failed (${reason})`);
    this.name = 'TransactionError';
    this.reason = reason;
    this.sqlState = isSqlState(sqlState) ? sqlState : undefined;
    this.causeCode = causeCode;
  }
}
