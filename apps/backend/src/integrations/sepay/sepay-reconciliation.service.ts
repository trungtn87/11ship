import { Inject, Injectable, Optional } from '@nestjs/common';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { readSepayConfig, SepayConfig } from './sepay-config';
import { parseSepayApiTransaction, unreadableSepayTransaction } from './sepay-event';
import { SepayReconciliationCursorRepository } from './sepay-reconciliation-cursor-repository';
import { SepaySettlementService } from './sepay-settlement-service';
import { SEPAY_TRANSACTIONS_CLIENT, SepayTransactionsClient } from './sepay-transactions-client';

export const SEPAY_PAGE_SIZE = 100;
export const SEPAY_PAGE_INTERVAL_MS = 400;
export const SEPAY_RECOVERY_BATCH = 200;
export const SEPAY_CURSOR_STALL_MS = 72 * 60 * 60 * 1000;

export type ReconciliationOutcome =
  | 'DISABLED'
  | 'NOT_CONFIGURED'
  | 'AUTH_HALTED'
  | 'BACKOFF'
  | 'RATE_LIMITED'
  | 'AUTH_FAILED'
  | 'PAYLOAD_INVALID'
  | 'CURSOR_STALLED'
  | 'FAILED'
  | 'OK';

export interface ReconciliationResult {
  readonly outcome: ReconciliationOutcome;
  readonly read: number;
  readonly recovered: number;
}

export interface ReconciliationOptions {
  readonly pageIntervalMs: number;
  readonly nowMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

const DEFAULT_OPTIONS: ReconciliationOptions = {
  pageIntervalMs: SEPAY_PAGE_INTERVAL_MS,
  nowMs: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

@Injectable()
export class SepayReconciliationService {
  #authHalted = false;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly cursor: SepayReconciliationCursorRepository,
    private readonly settlement: SepaySettlementService,
    @Inject(SEPAY_TRANSACTIONS_CLIENT) private readonly client: SepayTransactionsClient,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async runOnce(env: NodeJS.ProcessEnv, options: Partial<ReconciliationOptions> = {}): Promise<ReconciliationResult> {
    const opts: ReconciliationOptions = { ...DEFAULT_OPTIONS, ...options };
    const config: SepayConfig = readSepayConfig(env);
    if (!config.autoTopupEnabled) {
      return { outcome: 'DISABLED', read: 0, recovered: 0 };
    }
    if (!config.autoCreditReady) {
      return { outcome: 'NOT_CONFIGURED', read: 0, recovered: 0 };
    }
    const recovered = await this.#recoverHeld(config);
    if (this.#authHalted) {
      return { outcome: 'AUTH_HALTED', read: 0, recovered };
    }
    const start = await this.transactions.withTransaction((context) => this.cursor.read(context));
    if (start.notBeforeMs !== null && opts.nowMs() < start.notBeforeMs) {
      return { outcome: 'BACKOFF', read: 0, recovered };
    }
    const outcome = await this.#run(config, start.lastTransactionUuid, start.advancedAtMs, opts);
    return { ...outcome, recovered };
  }

  async #recoverHeld(config: SepayConfig): Promise<number> {
    const ids = await this.transactions.withTransaction((context) => this.settlement.recoverableIds(context, SEPAY_RECOVERY_BATCH));
    let settled = 0;
    for (const id of ids) {
      try {
        if (await this.transactions.withTransaction((context) => this.settlement.recoverOne(context, id, config))) {
          settled += 1;
        }
      } catch (error) {
        this.#reportItem(error);
      }
    }
    return settled;
  }

  async #run(config: SepayConfig, cursorBefore: string | null, advancedAtMs: number, opts: ReconciliationOptions): Promise<Omit<ReconciliationResult, 'recovered'>> {
    const apiKey = config.apiKey as string;
    const sinceId = cursorBefore ?? undefined;
    let lastSeen: string | null = null;
    let read = 0;
    let unreadable = false;
    let failed = false;
    try {
      for (let page = 1; ; page += 1) {
        const result = await this.client.fetchPage({ apiKey, sinceId, page, perPage: SEPAY_PAGE_SIZE });
        if (result.kind === 'RATE_LIMITED') {
          await this.#record(null, 'RATE_LIMITED', opts.nowMs() + result.retryAfterSeconds * 1000);
          return { outcome: 'RATE_LIMITED', read };
        }
        if (result.kind === 'UNAUTHORIZED') {
          this.#authHalted = true;
          await this.#record(null, 'AUTH_FAILED', null);
          return { outcome: 'AUTH_FAILED', read };
        }
        for (const row of result.rows) {
          try {
            const event = parseSepayApiTransaction(row);
            let seen: string | null;
            if (event === undefined) {
              const transaction = unreadableSepayTransaction(row, opts.nowMs());
              await this.transactions.withTransaction((context) => this.settlement.holdUnreadable(context, transaction));
              unreadable = true;
              seen = transaction.sepayId;
            } else {
              await this.transactions.withTransaction((context) => this.settlement.settle(context, event, config));
              seen = event.sepayTransactionUuid;
            }
            lastSeen = seen ?? lastSeen;
            read += 1;
          } catch (error) {
            failed = true;
            this.#reportItem(error);
          }
        }
        if (!result.hasMore || result.rows.length === 0) {
          break;
        }
        await opts.sleep(opts.pageIntervalMs);
      }
    } catch {
      await this.#record(null, 'FAILED', null);
      return { outcome: 'FAILED', read };
    }
    if (failed) {
      const failure = opts.nowMs() - advancedAtMs >= SEPAY_CURSOR_STALL_MS ? 'CURSOR_STALLED' : 'FAILED';
      await this.#record(null, failure, null);
      return { outcome: failure, read };
    }
    const advanced = lastSeen !== null && lastSeen !== cursorBefore;
    if (!advanced && (cursorBefore !== null || read > 0) && opts.nowMs() - advancedAtMs >= SEPAY_CURSOR_STALL_MS) {
      await this.#record(null, 'CURSOR_STALLED', null);
      return { outcome: 'CURSOR_STALLED', read };
    }
    const outcome = unreadable ? 'PAYLOAD_INVALID' : 'OK';
    await this.#record(lastSeen, outcome, null);
    return { outcome, read };
  }

  #reportItem(error: unknown): void {
    this.logger?.log('error', 'sepay_reconciliation_item_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
  }

  async #record(lastTransactionUuid: string | null, outcome: string, notBeforeMs: number | null): Promise<void> {
    await this.transactions.withTransaction((context) => this.cursor.record(context, { lastTransactionUuid, outcome, notBeforeMs }));
  }
}
