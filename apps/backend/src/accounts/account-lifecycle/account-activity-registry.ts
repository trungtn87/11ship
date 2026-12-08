import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { DriverEligibilityReader } from '../../orders-delivery/driver/driver-eligibility-reader';
import { ShopEligibilityReader } from '../../merchants/shop/shop-eligibility-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopWalletsOpen } from '../../finance/wallet/wallet-account-activity-reader';
import { AccountRecordReader } from './account-record-reader';

export interface AccountActivityCheck {
  readonly name: string;
  relatedData?(context: TransactionContext, userId: string): Promise<boolean>;
  activeWork?(context: TransactionContext, userId: string): Promise<number>;
}

export const REQUIRED_ACTIVITY_CHECKS: readonly string[] = [
  'SHOP',
  'DRIVER_PROFILE',
  'ORDERS',
  'DELIVERIES',
  'WALLET',
  'REVIEWS',
  'DISPUTES',
  'LINKED_RECORDS',
];

@Injectable()
export class AccountActivityRegistry {
  readonly #checks = new Map<string, AccountActivityCheck>();

  constructor(
    shops: ShopEligibilityReader,
    drivers: DriverEligibilityReader,
    private readonly records: AccountRecordReader,
  ) {
    this.register({ name: 'SHOP', relatedData: (context, userId) => shops.hasAnyMembership(context, userId) });
    this.register({ name: 'DRIVER_PROFILE', relatedData: (context, userId) => drivers.hasProfile(context, userId) });
    this.register({
      name: 'ORDERS',
      relatedData: (context, userId) => records.ordersExist(context, userId),
      activeWork: (context, userId) => records.ordersActive(context, userId),
    });
    this.register({
      name: 'DELIVERIES',
      relatedData: (context, userId) => records.deliveriesExist(context, userId),
      activeWork: (context, userId) => records.deliveriesActive(context, userId),
    });
    this.register({
      name: 'WALLET',
      relatedData: (context, userId) => records.walletExists(context, userId),
      activeWork: (context, userId) => records.walletActive(context, userId),
    });
    this.register({ name: 'REVIEWS', relatedData: (context, userId) => records.reviewsExist(context, userId) });
    this.register({ name: 'DISPUTES', relatedData: (context, userId) => records.complaintsExist(context, userId) });
    this.register({ name: 'LINKED_RECORDS', relatedData: (context, userId) => records.linkedRecords(context, userId) });
  }

  register(check: AccountActivityCheck): void {
    this.#checks.set(check.name, check);
  }

  unregister(name: string): void {
    this.#checks.delete(name);
  }

  async lockWorkSources(context: TransactionContext, userId: string): Promise<void> {
    await this.#answer(() => this.records.lockWorkSources(context, userId));
  }

  async walletBalanceOpen(context: TransactionContext, userId: string): Promise<boolean> {
    return this.#answer(() => this.records.walletBalanceOpen(context, userId));
  }

  async lockShopSources(context: TransactionContext, userId: string): Promise<void> {
    await this.#answer(() => this.records.lockShopSources(context, userId));
  }

  async shopWalletsOpen(context: TransactionContext, userId: string): Promise<ShopWalletsOpen> {
    return this.#answer(() => this.records.shopWalletsOpen(context, userId));
  }

  async relatedData(context: TransactionContext, userId: string): Promise<string[]> {
    this.#assertComplete();
    const found: string[] = [];
    for (const check of this.#checks.values()) {
      if (check.relatedData !== undefined) {
        const answer = check.relatedData.bind(check);
        if (await this.#answer(() => answer(context, userId))) {
          found.push(check.name);
        }
      }
    }
    return found;
  }

  async activeWork(context: TransactionContext, userId: string, except: readonly string[] = []): Promise<string[]> {
    this.#assertComplete();
    const found: string[] = [];
    for (const check of this.#checks.values()) {
      if (check.activeWork !== undefined && !except.includes(check.name)) {
        const answer = check.activeWork.bind(check);
        if ((await this.#answer(() => answer(context, userId))) > 0) {
          found.push(check.name);
        }
      }
    }
    return found;
  }

  #assertComplete(): void {
    for (const name of REQUIRED_ACTIVITY_CHECKS) {
      if (!this.#checks.has(name)) {
        throw new AppError('USER_ACCOUNT_ACTIVITY_UNVERIFIED');
      }
    }
  }

  async #answer<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('USER_ACCOUNT_ACTIVITY_UNVERIFIED');
    }
  }
}
