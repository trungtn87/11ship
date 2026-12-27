import { InvoiceBuyer, topupLogicalRequest } from '../invoice-buyer/invoice-buyer';
import { TopupInvoiceBuyers } from '../invoice-buyer/topup-invoice-buyers';
import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { AppError } from '../../platform/common/app-errors';
import { DeliveryActors } from '../../orders-delivery/delivery/delivery-actors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { TopupRequestRepository } from '../wallet/topup-request-repository';
import { ShopWalletOverview, ShopWalletService } from './shop-wallet-service';
import { ShopWalletRepository, TopupRequestRow } from './shop-wallet-repository';
import { FeeAccrualListQuery } from './shop-fee-accrual-validation';
import { encodeCursor } from '../wallet-topup/topup-request-validation';

const SCOPE_TYPE = 'user';
const OPERATION_CREATE = 'shop.wallet.topup_request.create.v1';
const LIST_LIMIT = 20;

const number = (value: bigint): number => Number(value);

export function overviewView(overview: ShopWalletOverview): JsonObject {
  return {
    balance_vnd: number(overview.balanceVnd),
    arrears_vnd: number(overview.arrearsVnd),
    month: overview.currentMonthKey,
    month_fees_vnd: number(overview.currentMonthFeesVnd),
    owed_vnd: number(overview.owedVnd),
    promo_remaining_vnd: number(overview.promoRemainingVnd),
    fee_per_order_vnd: number(overview.feePerOrderVnd),
    fee_free_now: overview.feeFreeNow,
    can_accept_orders: overview.canAcceptOrders,
    topup_min_vnd: number(overview.topupMinVnd),
    debt_cap_vnd: number(overview.debtCapVnd),
    available_after_debt_vnd: number(overview.availableAfterDebtVnd),
  };
}

export function requestView(row: TopupRequestRow): JsonObject {
  return { request_id: row.requestId, amount_vnd: number(row.amountRequestedVnd), state: row.state, version: number(row.version), transfer_code: row.transferCode, created_at: new Date(row.createdAtMs).toISOString() };
}

@Injectable()
export class ShopWalletApiService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actors: DeliveryActors,
    private readonly wallets: ShopWalletService,
    private readonly repository: ShopWalletRepository,
    private readonly accounts: TopupRequestRepository,
    private readonly buyers: TopupInvoiceBuyers,
  ) {}

  async overview(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopWriter(context, principal);
      return { ...overviewView(await this.wallets.overview(context, shop.shopId)), ...(await this.buyers.promptState(context, 'SHOP', shop.shopId)) };
    });
  }

  async feeAccruals(principal: AuthPrincipal, query: FeeAccrualListQuery): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const rows = await this.repository.listAccruals(context, shop.shopId, { limit: query.limit + 1, after: query.after });
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({ order_id: row.orderId, fee_vnd: number(row.feeVnd), accrued_at: new Date(row.createdAtMs).toISOString(), month: row.month })),
        next_cursor: rows.length > query.limit && last !== undefined ? encodeCursor(last.createdAtMs, last.accrualId) : null,
      };
    });
  }

  async receivingAccounts(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.actors.shopReader(context, principal);
      const accounts = await this.accounts.listReceivingAccounts(context);
      return { accounts: accounts.map((account) => ({ bank_id: account.bankId, account_number: account.accountNumber, account_holder: account.accountHolder })) };
    });
  }

  async listRequests(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      return { requests: (await this.repository.listRequests(context, shop.shopId, LIST_LIMIT)).map(requestView) };
    });
  }

  async readRequest(principal: AuthPrincipal, requestId: string): Promise<JsonObject> {
    if (!isCanonicalUuid(requestId)) {
      throw new AppError('TOPUP_REQUEST_NOT_FOUND');
    }
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const row = await this.repository.findRequestOfShop(context, shop.shopId, requestId);
      if (row === undefined) {
        throw new AppError('TOPUP_REQUEST_NOT_FOUND');
      }
      return requestView(row);
    });
  }

  async createRequest(principal: AuthPrincipal, amountVnd: number, invoiceBuyer: InvoiceBuyer | undefined, key: string | readonly string[] | undefined): Promise<JsonObject> {
    const outcome = await this.executor.execute(
      {
        scopeType: SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATION_CREATE,
        idempotencyKey: key,
        logicalRequest: topupLogicalRequest(amountVnd, invoiceBuyer),
        replay: {
          kind: 'sensitive' as const,
          authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
            if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
              throw new AppError('SESSION_INVALID');
            }
            await this.actors.shopWriter(context, principal);
            return true;
          },
        },
      },
      async (context) => {
        const { actor, shop } = await this.actors.shopWriter(context, principal);
        if ((await this.accounts.listReceivingAccounts(context)).length === 0) {
          throw new AppError('TOPUP_RECEIVING_ACCOUNT_NOT_CONFIGURED');
        }
        const row = await this.wallets.createTopupRequest(context, { shopId: shop.shopId, userId: actor.userId, amountVnd: BigInt(amountVnd) });
        await this.buyers.record(context, { kind: 'SHOP', requestId: row.requestId, ownerId: shop.shopId, userId: actor.userId, buyer: invoiceBuyer });
        return { status: 201, replayGuard: { user_id: actor.userId }, payload: requestView(row) };
      },
    );
    return outcome.payload as JsonObject;
  }
}
