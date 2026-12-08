import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { AccountDeletionFinalizer } from '../account-lifecycle/account-deletion-finalizer';
import { AdminUserAccountParticipant } from '../auth/admin-user-account-participant';
import { UserRepository } from '../auth/user-repository';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { DEFAULT_ACCOUNT_DELETION_CONFIG } from '../../platform/config/account-deletion-config';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AccountDeletionService } from './account-deletion-service';
import { AccountErasureRepository } from './account-erasure-repository';

const BATCH = 50;

export interface AccountDeletionSweepResult {
  readonly finalized: number;
  readonly waiting: number;
  readonly skipped: number;
  readonly failed: number;
}

@Injectable()
export class AccountDeletionSweeper {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly users: UserRepository,
    private readonly accounts: AdminUserAccountParticipant,
    private readonly finalizer: AccountDeletionFinalizer,
    private readonly deletion: AccountDeletionService,
    private readonly erasures: AccountErasureRepository,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  async sweep(): Promise<AccountDeletionSweepResult> {
    const candidates = await this.transactions.withTransaction((context) => this.erasures.accountsWithValidRequest(context, BATCH));
    let finalized = 0;
    let waiting = 0;
    let skipped = 0;
    let failed = 0;
    for (const userId of candidates) {
      try {
        const step = await this.transactions.withTransaction((context) => this.#one(context, userId));
        if (step === 'FINALIZED') {
          finalized += 1;
        } else if (step === 'WAITING') {
          waiting += 1;
        } else {
          skipped += 1;
        }
      } catch (error) {
        failed += 1;
        this.logger?.log('error', 'account_deletion_sweep_item_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
      }
    }
    return { finalized, waiting, skipped, failed };
  }

  async #one(context: TransactionContext, userId: string): Promise<'FINALIZED' | 'WAITING' | 'SKIPPED'> {
    const user = await this.users.lockByIdSkipLocked(context, userId);
    if (user === undefined) {
      return 'SKIPPED';
    }
    const request = await this.erasures.validRequest(context, userId);
    const account = await this.accounts.lockOrdinary(context, userId, 'write');
    if (request === undefined || account === undefined || account.status !== 'DISABLED' || account.lockReason !== 'DELETE_REQUEST') {
      return 'SKIPPED';
    }
    const outcome = await this.finalizer.finalize(context, account, request);
    if (outcome.kind === 'DELETED') {
      await this.deletion.recordFinalized(context, { userId, version: account.version, result: 'DELETED', trigger: 'SWEEPER', relatedData: outcome.relatedData, revokedSessions: 0 });
      return 'FINALIZED';
    }
    return outcome.kind === 'ACTIVE_WORK' ? 'WAITING' : 'SKIPPED';
  }
}

@Injectable()
export class AccountDeletionSweeperRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;

  constructor(
    private readonly sweeper: AccountDeletionSweeper,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.appEnv === 'test') {
      return;
    }
    const interval = (this.config.accountDeletion ?? DEFAULT_ACCOUNT_DELETION_CONFIG).sweepIntervalMs;
    this.#timer = setInterval(() => void this.#tick(), interval);
    this.#timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  async #tick(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      await this.sweeper.sweep();
    } catch (error) {
      this.logger?.log('error', 'account_deletion_sweep_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.#running = false;
    }
  }
}
