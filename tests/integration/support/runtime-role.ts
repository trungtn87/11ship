import { TransactionContext } from '../../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../../apps/backend/src/platform/transaction/transaction-manager';
import { ALLOWED_TEST_USER } from './assert-test-target';
import { AuthApp } from './auth-fixtures';

class RollbackOnly extends Error {}

export async function rolledBack<T>(app: AuthApp, work: (context: TransactionContext) => Promise<T>): Promise<T> {
  const transactions = app.running.app.get(TransactionManager);
  let result: T | undefined;
  try {
    await transactions.withTransaction(async (context) => {
      result = await work(context);
      throw new RollbackOnly('rolled back');
    });
  } catch (error) {
    if (!(error instanceof RollbackOnly)) throw error;
  }
  return result as T;
}

export function asRuntimeRole<T>(app: AuthApp, table: string, grants: string, work: (context: TransactionContext) => Promise<T>): Promise<T> {
  return rolledBack(app, async (context) => {
    await context.query(`REVOKE ALL ON ${table} FROM ${ALLOWED_TEST_USER}`);
    await context.query(`GRANT ${grants} ON ${table} TO ${ALLOWED_TEST_USER}`);
    return work(context);
  });
}
