import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { AppError } from '../common/app-errors';
import { isSqlState, isSystemErrorCode } from '../common/safe-error';
import { QueryRows, TransactionContext, UniqueRecovery } from './transaction-context';
import { classifyParticipantStatement } from './sql-guard';
import { driverFailureCode, TransactionError } from './transaction-error';

export interface TransactionClient {
  query(text: string, values?: readonly unknown[]): Promise<QueryRows>;
  release(destroy?: boolean): void;
  onError(listener: (error: Error) => void): () => void;
}

export interface TransactionClientSource {
  acquire(): Promise<TransactionClient>;
}

export interface TransactionOptions {
  readonly timeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
}

interface ServerRejection {
  readonly code: string;
  readonly severity: string;
}

function serverRejectionOf(error: unknown): ServerRejection | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  if (isSqlState(code) && typeof severity === 'string' && /^(ERROR|FATAL|PANIC)$/.test(severity)) {
    return { code, severity };
  }
  return undefined;
}

function isFatal(rejection: ServerRejection | undefined): boolean {
  return rejection !== undefined && (rejection.severity === 'FATAL' || rejection.severity === 'PANIC');
}

const CONNECTION_FAILURE_MESSAGE =
  /^(Connection terminated|Client has encountered a connection error|Client was closed|Client has already been released)/;

const DEADLINE = Symbol('transaction-deadline');

class TransactionSession {
  state: 'ACTIVE' | 'CLOSED' = 'ACTIVE';
  inFlight = 0;
  connectionError: Error | undefined;
  dirty = false;
  readonly context: TransactionContext;
  readonly #client: TransactionClient;
  readonly #unsubscribe: () => void;
  #finished = false;
  #savepointActive = false;

  constructor(client: TransactionClient) {
    this.#client = client;
    this.#unsubscribe = client.onError((error) => {
      this.connectionError = error;
    });
    this.context = new BoundContext(this);
  }

  participantQuery(
    text: string,
    values?: readonly unknown[],
    options?: UniqueRecovery,
  ): Promise<QueryRows> {
    if (this.state !== 'ACTIVE') {
      return Promise.reject(new TransactionError('CONTEXT_CLOSED'));
    }
    const verdict = typeof text === 'string' ? classifyParticipantStatement(text) : 'invalid';
    if (verdict === 'control') {
      return Promise.reject(new TransactionError('CONTROL_STATEMENT'));
    }
    if (verdict === 'invalid') {
      return Promise.reject(new TransactionError('INVALID_STATEMENT'));
    }
    if (this.#savepointActive || (options !== undefined && this.inFlight !== 0)) {
      return Promise.reject(new TransactionError('INVALID_STATEMENT'));
    }
    return options === undefined
      ? this.execute(text, values)
      : this.#executeWithUniqueRecovery(text, values, options);
  }

  async #executeWithUniqueRecovery(text: string, values: readonly unknown[] | undefined, recovery: UniqueRecovery): Promise<QueryRows> {
    this.#savepointActive = true;
    const run = (sql: string, params?: readonly unknown[]) => {
      if (this.state !== 'ACTIVE') {
        throw new TransactionError('CONTEXT_CLOSED');
      }
      return this.execute(sql, params);
    };
    try {
      await run('SAVEPOINT participant_unique_recovery');
      let result: QueryRows;
      try {
        result = await run(text, values);
      } catch (error) {
        const rejected = error as { constraint?: unknown; message?: unknown };
        const named = rejected.constraint === recovery.recoverUniqueConstraint;
        const byMessage = recovery.recoverUniqueMessage !== undefined && typeof rejected.message === 'string' && rejected.message.startsWith(recovery.recoverUniqueMessage);
        if (serverRejectionOf(error)?.code !== '23505' || !(named || byMessage)) {
          throw error;
        }
        await run('ROLLBACK TO SAVEPOINT participant_unique_recovery');
        result = { rows: [], rowCount: 0 };
      }
      await run('RELEASE SAVEPOINT participant_unique_recovery');
      return result;
    } finally {
      this.#savepointActive = false;
    }
  }

  execute(text: string, values?: readonly unknown[]): Promise<QueryRows> {
    this.inFlight += 1;
    let pending: Promise<QueryRows>;
    try {
      pending = this.#client.query(text, values);
    } catch (error) {
      this.inFlight -= 1;
      this.dirty = true;
      return Promise.reject(error);
    }
    return pending.then(
      (result) => {
        this.inFlight -= 1;
        return result;
      },
      (error: unknown) => {
        this.inFlight -= 1;
        const rejection = serverRejectionOf(error);
        if (rejection === undefined || isFatal(rejection)) {
          this.dirty = true;
        }
        throw error;
      },
    );
  }

  close(): void {
    this.state = 'CLOSED';
  }

  mustDestroy(): boolean {
    return this.inFlight > 0 || this.dirty || this.connectionError !== undefined;
  }

  finish(destroy: boolean): void {
    if (this.#finished) {
      return;
    }
    this.#finished = true;
    this.#unsubscribe();
    try {
      this.#client.release(destroy);
    } catch {
    }
  }
}

class BoundContext implements TransactionContext {
  readonly #session: TransactionSession;

  constructor(session: TransactionSession) {
    this.#session = session;
  }

  get isActive(): boolean {
    return this.#session.state === 'ACTIVE';
  }

  query<R extends object = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
    options?: UniqueRecovery,
  ): Promise<QueryRows<R>> {
    return this.#session.participantQuery(text, values, options) as Promise<QueryRows<R>>;
  }
}

const insideTransaction = new AsyncLocalStorage<true>();

export class TransactionManager {
  readonly #source: TransactionClientSource;
  readonly #options: TransactionOptions;

  constructor(source: TransactionClientSource, options: TransactionOptions) {
    for (const value of [options.timeoutMs, options.idleInTransactionTimeoutMs]) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError('transaction timeouts must be positive integers');
      }
    }
    this.#source = source;
    this.#options = options;
  }

  async withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
    if (insideTransaction.getStore() !== undefined) {
      throw new TransactionError('NESTED_TRANSACTION');
    }

    let client: TransactionClient;
    try {
      client = await this.#source.acquire();
    } catch (error) {
      throw new TransactionError('ACQUIRE_FAILED', undefined, driverFailureCode(error));
    }

    const session = new TransactionSession(client);
    return insideTransaction.run(true, () => this.#run(session, work));
  }

  async #run<T>(
    session: TransactionSession,
    work: (context: TransactionContext) => Promise<T>,
  ): Promise<T> {
    const startedAt = performance.now();
    const timeoutMs = this.#options.timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(DEADLINE);
      }, timeoutMs);
    });
    deadline.catch(() => undefined);
    const budgetLeft = (): boolean => !expired && performance.now() - startedAt < timeoutMs;

    try {
      return await this.#runWithin(session, work, deadline, budgetLeft);
    } finally {
      clearTimeout(timer);
    }
  }

  async #runWithin<T>(
    session: TransactionSession,
    work: (context: TransactionContext) => Promise<T>,
    deadline: Promise<never>,
    budgetLeft: () => boolean,
  ): Promise<T> {
    const begin = session
      .execute('BEGIN')
      .then(() => {
        if (session.state !== 'ACTIVE') {
          throw new TransactionError('CONTEXT_CLOSED');
        }
        return session.execute("SELECT set_config('idle_in_transaction_session_timeout', $1, true)", [
          String(this.#options.idleInTransactionTimeoutMs),
        ]);
      });
    begin.catch(() => undefined);
    try {
      await Promise.race([begin, deadline]);
    } catch (error) {
      session.close();
      session.finish(true);
      if (error === DEADLINE) {
        throw new TransactionError('DEADLINE_EXCEEDED');
      }
      throw new TransactionError('BEGIN_FAILED', serverRejectionOf(error)?.code, driverFailureCode(error));
    }

    if (!budgetLeft()) {
      session.close();
      await this.#abort(session, deadline, budgetLeft);
      throw new TransactionError('DEADLINE_EXCEEDED');
    }

    const running = Promise.resolve().then(() => work(session.context));
    running.catch(() => undefined);

    let value: T | undefined;
    let failure: unknown;
    let failed = false;
    try {
      value = await Promise.race([running, deadline]);
    } catch (error) {
      failed = true;
      failure = error;
    }

    if (failed) {
      session.close();
      const original: unknown =
        failure === DEADLINE ? new TransactionError('DEADLINE_EXCEEDED') : this.#translate(failure, session);
      await this.#abort(session, deadline, budgetLeft);
      throw original;
    }

    session.close();
    if (!budgetLeft()) {
      await this.#abort(session, deadline, budgetLeft);
      throw new TransactionError('DEADLINE_EXCEEDED');
    }
    if (session.inFlight > 0) {
      session.finish(true);
      throw new TransactionError('DETACHED_QUERY');
    }
    if (session.connectionError !== undefined || session.dirty) {
      session.finish(true);
      throw new TransactionError(
        session.connectionError !== undefined ? 'CONNECTION_LOST' : 'CLIENT_STATE_UNKNOWN',
      );
    }

    const commit = session.execute('COMMIT');
    commit.catch(() => undefined);
    let committed: QueryRows;
    try {
      committed = await Promise.race([commit, deadline]);
    } catch (error) {
      if (error === DEADLINE) {
        session.finish(true);
        throw new AppError('TRANSACTION_OUTCOME_UNKNOWN');
      }
      if (!budgetLeft()) {
        const rejection = serverRejectionOf(error);
        session.finish(rejection === undefined || isFatal(rejection));
        throw new AppError('TRANSACTION_OUTCOME_UNKNOWN');
      }
      throw this.#afterFailedCommit(session, error);
    }
    if (committed.command !== undefined && committed.command !== 'COMMIT') {
      session.finish(false);
      throw new TransactionError('COMMIT_REJECTED');
    }
    session.finish(false);
    if (!budgetLeft()) {
      throw new AppError('TRANSACTION_OUTCOME_UNKNOWN');
    }
    return value as T;
  }

  async #abort(
    session: TransactionSession,
    deadline: Promise<never>,
    budgetLeft: () => boolean,
  ): Promise<void> {
    if (!budgetLeft() || session.mustDestroy()) {
      session.finish(true);
      return;
    }
    const rollback = session.execute('ROLLBACK');
    rollback.catch(() => undefined);
    try {
      await Promise.race([rollback, deadline]);
    } catch {
      session.finish(true);
      return;
    }
    session.finish(!budgetLeft() || session.mustDestroy());
  }

  #translate(error: unknown, session: TransactionSession): unknown {
    if (error instanceof TransactionError || error instanceof AppError) {
      return error;
    }
    const rejection = serverRejectionOf(error);
    if (rejection?.code === '40001') {
      return new TransactionError('SERIALIZATION_FAILURE', '40001');
    }
    if (rejection?.code === '40P01') {
      return new TransactionError('DEADLOCK_DETECTED', '40P01');
    }
    const message = error instanceof Error ? error.message : '';
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    if (
      session.connectionError !== undefined ||
      isFatal(rejection) ||
      (rejection === undefined && (CONNECTION_FAILURE_MESSAGE.test(message) || isSystemErrorCode(code)))
    ) {
      return new TransactionError('CONNECTION_LOST', rejection?.code, driverFailureCode(error));
    }
    return error;
  }

  #afterFailedCommit(session: TransactionSession, error: unknown): unknown {
    const rejection = serverRejectionOf(error);
    if (rejection === undefined) {
      session.finish(true);
      return new AppError('TRANSACTION_OUTCOME_UNKNOWN');
    }
    session.finish(isFatal(rejection));
    if (rejection.code === '40001') {
      return new TransactionError('SERIALIZATION_FAILURE', '40001');
    }
    if (rejection.code === '40P01') {
      return new TransactionError('DEADLOCK_DETECTED', '40P01');
    }
    return new TransactionError('COMMIT_REJECTED', rejection.code);
  }
}
