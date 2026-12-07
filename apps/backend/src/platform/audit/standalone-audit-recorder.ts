import { performance } from 'node:perf_hooks';
import {
  TransactionClient,
  TransactionClientSource,
  TransactionManager,
} from '../transaction/transaction-manager';
import { TransactionError } from '../transaction/transaction-error';
import { AuditWriter } from './audit-writer';
import { prepareAuditEntry, StandaloneAuditEntry } from './audit-entry';

export const STANDALONE_AUDIT_BUDGET_MS = 500;

export type StandaloneAuditFailureCode =
  | 'AUDIT_ENTRY_REJECTED'
  | 'AUDIT_ACQUIRE_TIMEOUT'
  | 'AUDIT_WRITE_TIMEOUT'
  | 'AUDIT_WRITE_FAILED';

const LOG_EVENT = 'audit_standalone_failed';

export type AuditAppender = Pick<AuditWriter, 'append'>;

export interface AuditFailureLogger {
  log(level: 'warn', event: string, meta: { code: StandaloneAuditFailureCode }): void;
}

export interface StandaloneAuditRecorderOptions {
  readonly budgetMs?: number;
  readonly now?: () => number;
}

type Acquired =
  | { readonly kind: 'client'; readonly client: TransactionClient }
  | { readonly kind: 'failed' }
  | { readonly kind: 'expired' };

function releaseQuietly(client: TransactionClient): void {
  try {
    client.release(false);
  } catch {
  }
}

function classifyWriteFailure(error: unknown): StandaloneAuditFailureCode {
  if (error instanceof TransactionError && error.reason === 'DEADLINE_EXCEEDED') {
    return 'AUDIT_WRITE_TIMEOUT';
  }
  return 'AUDIT_WRITE_FAILED';
}

export class StandaloneAuditRecorder {
  readonly #source: TransactionClientSource;
  readonly #writer: AuditAppender;
  readonly #logger: AuditFailureLogger;
  readonly #budgetMs: number;
  readonly #now: () => number;

  constructor(
    source: TransactionClientSource,
    writer: AuditAppender,
    logger: AuditFailureLogger,
    options: StandaloneAuditRecorderOptions = {},
  ) {
    const budgetMs = options.budgetMs ?? STANDALONE_AUDIT_BUDGET_MS;
    if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > STANDALONE_AUDIT_BUDGET_MS) {
      throw new RangeError('the standalone audit budget must be an integer between 1 and 500 ms');
    }
    this.#source = source;
    this.#writer = writer;
    this.#logger = logger;
    this.#budgetMs = budgetMs;
    this.#now = options.now ?? (() => performance.now());
  }

  async recordBestEffort(entry: StandaloneAuditEntry): Promise<void> {
    let failure: StandaloneAuditFailureCode | undefined;
    try {
      failure = await this.#attempt(entry);
    } catch (error) {
      failure = classifyWriteFailure(error);
    }
    if (failure !== undefined) {
      this.#report(failure);
    }
  }

  async #attempt(entry: StandaloneAuditEntry): Promise<StandaloneAuditFailureCode | undefined> {
    if (typeof entry !== 'object' || entry === null || (entry.outcome !== 'DENIED' && entry.outcome !== 'FAILURE')) {
      return 'AUDIT_ENTRY_REJECTED';
    }
    try {
      prepareAuditEntry(entry);
    } catch {
      return 'AUDIT_ENTRY_REJECTED';
    }

    const deadline = this.#now() + this.#budgetMs;
    const acquired = await this.#acquire();
    if (acquired.kind === 'expired') {
      return 'AUDIT_ACQUIRE_TIMEOUT';
    }
    if (acquired.kind === 'failed') {
      return 'AUDIT_WRITE_FAILED';
    }

    const { client } = acquired;
    const remainingMs = Math.floor(deadline - this.#now());
    if (remainingMs < 1) {
      releaseQuietly(client);
      return 'AUDIT_ACQUIRE_TIMEOUT';
    }

    let handedOver = false;
    const preAcquired: TransactionClientSource = {
      acquire: () => {
        handedOver = true;
        return Promise.resolve(client);
      },
    };
    try {
      const manager = new TransactionManager(preAcquired, {
        timeoutMs: remainingMs,
        idleInTransactionTimeoutMs: STANDALONE_AUDIT_BUDGET_MS,
      });
      await manager.withTransaction((context) => this.#writer.append(context, entry));
      return undefined;
    } catch (error) {
      return classifyWriteFailure(error);
    } finally {
      if (!handedOver) {
        releaseQuietly(client);
      }
    }
  }

  async #acquire(): Promise<Acquired> {
    const settled: Promise<Acquired> = Promise.resolve()
      .then(() => this.#source.acquire())
      .then(
        (client): Acquired => ({ kind: 'client', client }),
        (): Acquired => ({ kind: 'failed' }),
      );

    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<Acquired>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'expired' }), this.#budgetMs);
    });

    let first: Acquired;
    try {
      first = await Promise.race([settled, expired]);
    } finally {
      clearTimeout(timer);
    }

    if (first.kind === 'expired') {
      settled
        .then((late) => {
          if (late.kind === 'client') {
            releaseQuietly(late.client);
          }
        })
        .catch(() => undefined);
    }
    return first;
  }

  #report(code: StandaloneAuditFailureCode): void {
    try {
      this.#logger.log('warn', LOG_EVENT, { code });
    } catch {
    }
  }
}
