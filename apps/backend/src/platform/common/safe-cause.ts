import { TransactionError } from '../transaction/transaction-error';

export interface SafeCause {
  readonly cause?: string;
  readonly sql_state?: string;
}

export function safeCauseOf(error: unknown): SafeCause {
  if (error instanceof TransactionError) {
    return { cause: error.reason, ...(error.sqlState === undefined ? {} : { sql_state: error.sqlState }) };
  }
  return {};
}
