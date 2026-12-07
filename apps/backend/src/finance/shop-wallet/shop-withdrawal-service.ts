import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { OtpRequestOnce, OtpRequestResult, VerificationService } from '../../accounts/auth/verification-service';
import { digestToken } from '../../accounts/auth/tokens';
import { CustomerProfileRepository } from '../../accounts/auth/customer-profile-repository';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DeliveryActors, ShopCaller } from '../../orders-delivery/delivery/delivery-actors';
import { holderMatchesName } from '../../orders-delivery/driver/shipper-banks';
import { BankOtpVerifyInput } from '../../orders-delivery/shipper-self/shipper-self-validation';
import { encodeWithdrawalCursor, safeJsonNumber, WithdrawalListQuery } from '../driver-wallet/driver-wallet-validation';
import { maskAccount } from '../driver-wallet/driver-wallet-service';
import { WalletFeeParametersRepository } from '../wallet/wallet-fee-parameters-repository';
import { ShopBankRepository, ShopBankRow } from './shop-bank-repository';
import { ShopWalletService } from './shop-wallet-service';
import { ShopWithdrawalEventKind, ShopWithdrawalRepository, ShopWithdrawalRow } from './shop-withdrawal-repository';
import { ShopBankFields, ShopBankUpdateInput } from './shop-withdrawal-validation';

const SCOPE_TYPE = 'user';
const RESOURCE = 'shop_wallet_withdrawal';
const BANK_RESOURCE = 'shop_bank_account';
const EVENT_CHANGED = 'shop.wallet.withdrawal.changed.v1';
const EVENT_BANK_CHANGED = 'shop.bank.changed.v1';
const OPERATION = { create: 'shop.wallet.withdrawal.create.v1', cancel: 'shop.wallet.withdrawal.cancel.v1', bank: 'shop.bank.save.v1', bankOtp: 'shop.bank.otp.request.v1' } as const;

/** What a person can quote to the support desk: the first eight hex digits of the id, upper-case (same rule as the Shipper's). */
export const shopRequestCodeOf = (id: string): string => id.replace(/-/g, '').slice(0, 8).toUpperCase();

/**
 * The shop's own bank account and withdrawal requests (Owner decision 2026-12-07). A request asks for money to be paid out by hand. The money moves at creation: the
 * amount is DEBITED from the main wallet (ledger WITHDRAW_DEBIT) so the monthly settlement can never reach it, and is refunded (WITHDRAW_REFUND) when the shop cancels a
 * PENDING request or an Administrator settles it as certainly not sent. Promotion money is not part of the wallet balance and cannot be withdrawn. The caller is the
 * principal only (no shop id, wallet id or state from a client). Lock order of every write: idempotency record -> user -> session -> shop -> shop wallet (last) -> the
 * withdrawal -> audit -> outbox -> the executor's record.
 */
@Injectable()
export class ShopWithdrawalService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actors: DeliveryActors,
    private readonly wallets: ShopWalletService,
    private readonly banks: ShopBankRepository,
    private readonly withdrawals: ShopWithdrawalRepository,
    private readonly parameters: WalletFeeParametersRepository,
    private readonly verification: VerificationService,
    private readonly profiles: CustomerProfileRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
  ) {}

  // ---- bank account -----------------------------------------------------------------------------------------------------------
  async readBank(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const bank = await this.banks.find(context, shop.shopId);
      return { bank: bank === undefined ? null : bankView(bank) };
    });
  }

  /**
   * Step 1: the code goes to the phone of the signed-in account ONLY, bound to the bank content sent here. It takes an Idempotency-Key: the same key (and the same
   * content) answers with the first challenge and neither issues a second code nor sends a second SMS; the same key with other content is refused by the executor.
   */
  async requestBankOtp(principal: AuthPrincipal, input: ShopBankFields, key: string | readonly string[] | undefined, clientIp: string): Promise<JsonObject> {
    await this.transactions.withTransaction((context) => this.actors.shopReader(context, principal));
    const binding = this.verification.bankBindingDigest(input.bank.code, input.accountNumber, input.accountHolder, 'SHOP');
    const once: OtpRequestOnce = {
      run: async (prepare) => {
        const outcome = await this.executor.execute(
          { scopeType: SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATION.bankOtp, idempotencyKey: key, logicalRequest: { binding_digest: binding }, replay: this.#replay(principal) },
          async (context) => {
            const result = await prepare(context);
            return { status: 200, replayGuard: { user_id: principal.userId }, payload: { ...result } };
          },
        );
        return { replayed: outcome.replayed, result: outcome.payload as unknown as OtpRequestResult };
      },
    };
    const sent = await this.verification.requestBankOtp(principal.phoneNormalized, clientIp, binding, 'SHOP', once);
    return {
      verification_id: sent.verification_id,
      expires_in_seconds: sent.expires_in_seconds,
      resend_after_seconds: sent.resend_after_seconds,
      ...(sent.delivery_status === undefined ? {} : { delivery_status: sent.delivery_status }),
    };
  }

  /** Step 2: checks the code of this phone's bank challenge and returns the one-time proof the save spends. */
  async verifyBankOtp(principal: AuthPrincipal, input: BankOtpVerifyInput, requestId: string): Promise<JsonObject> {
    await this.transactions.withTransaction((context) => this.actors.shopReader(context, principal));
    const proof = await this.verification.verifyBankOtp(principal.phoneNormalized, input.verificationId, input.otp, requestId, 'SHOP');
    return { verification_token: proof.verification_token, purpose: proof.purpose, expires_in_seconds: proof.expires_in_seconds };
  }

  /**
   * Step 3: saves the account with the proof of step 2 for EXACTLY this content (spent inside this transaction). A holder equal to the owner's profile name is VERIFIED
   * now; any other holder (or an owner without a profile name) is saved UNVERIFIED and waits for an Administrator. It cannot withdraw until verified. Refused while a
   * withdrawal is not finished (its destination is a snapshot, and the open request must be settled or cancelled first).
   */
  async saveBank(principal: AuthPrincipal, input: ShopBankUpdateInput, key: string | readonly string[] | undefined, requestId: string): Promise<JsonObject> {
    const bindingDigest = this.verification.bankBindingDigest(input.bank.code, input.accountNumber, input.accountHolder, 'SHOP');
    const outcome = await this.executor.execute(
      {
        scopeType: SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATION.bank,
        idempotencyKey: key,
        logicalRequest: { bank_code: input.bank.code, account_number: input.accountNumber, account_holder: input.accountHolder, verification_digest: digestToken(input.verificationToken) },
        replay: this.#replay(principal),
      },
      async (context) => {
        const { actor, shop } = await this.actors.shopWriter(context, principal);
        if ((await this.withdrawals.openCount(context, shop.shopId)) > 0) {
          throw new AppError('SHOP_WITHDRAWAL_OPEN');
        }
        await this.verification.spendBankProof(context, input.verificationToken, principal.phoneNormalized, bindingDigest, 'SHOP');
        const profile = await this.profiles.findProfile(context, actor.userId);
        const autoVerified = profile?.fullName != null && holderMatchesName(profile.fullName, input.accountHolder);
        const current = await this.banks.find(context, shop.shopId);
        const sameDetails = current !== undefined && current.bankCode === input.bank.code && current.accountNumber === input.accountNumber && current.accountHolder === input.accountHolder;
        let bank = current;
        let changed = false;
        if (!(sameDetails && (current.verificationState === 'VERIFIED' || !autoVerified))) {
          if (!sameDetails) {
            bank = await this.banks.upsertUnverified(context, shop.shopId, { bankCode: input.bank.code, bankName: input.bank.name, accountNumber: input.accountNumber, accountHolder: input.accountHolder });
          }
          if (autoVerified) {
            bank = await this.banks.markVerified(context, shop.shopId, actor.userId);
          }
          changed = true;
        }
        if (bank === undefined) {
          throw new TechnicalError('internal', 'Shop bank account missing after its save');
        }
        if (changed) {
          await this.audit.append(context, {
            requestId,
            actorType: 'USER',
            actorId: actor.userId,
            action: OPERATION.bank,
            resourceType: BANK_RESOURCE,
            resourceId: shop.shopId,
            resourceVersion: 1,
            outcome: 'SUCCESS',
            // No bank, number or holder: only whether the account is verified now.
            metadata: { change: 'bank_changed', state: bank.verificationState },
          });
          await this.outbox.append(context, { eventType: EVENT_BANK_CHANGED, eventSchemaVersion: 1, resourceType: BANK_RESOURCE, resourceId: shop.shopId, resourceVersion: 1, payload: { shop_id: shop.shopId, state: bank.verificationState } });
        }
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: { bank: bankView(bank) } };
      },
    );
    return outcome.payload as JsonObject;
  }

  // ---- withdrawals ------------------------------------------------------------------------------------------------------------
  /** What the shop may withdraw now (after the lazy settlement of closed months), the minimum, and the destination. */
  async options(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopWriter(context, principal);
      const params = await this.parameters.feeParameters(context);
      // ONE clock read, after the wallet lock: the same instant (month) settles the closed months and decides the limit.
      const { wallet, nowMs } = await this.wallets.lockSettledWalletAt(context, shop.shopId);
      const max = await this.wallets.maxWithdrawable(context, wallet, nowMs);
      const bank = await this.banks.find(context, shop.shopId);
      return {
        balance_vnd: safeJsonNumber(wallet.balanceVnd),
        max_withdrawable_vnd: safeJsonNumber(max),
        min_withdrawal_vnd: safeJsonNumber(params.shopWithdrawalMinVnd),
        can_withdraw: bank?.verificationState === 'VERIFIED' && max >= params.shopWithdrawalMinVnd,
        open_withdrawals: await this.withdrawals.openCount(context, shop.shopId),
        bank: bank === undefined ? null : bankView(bank),
      };
    });
  }

  async list(principal: AuthPrincipal, query: WithdrawalListQuery): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const rows = await this.withdrawals.listForShop(context, shop.shopId, { state: query.state, limit: query.limit + 1, after: query.after });
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return { items: page.map(view), next_cursor: rows.length > query.limit && last !== undefined ? encodeWithdrawalCursor(last.createdAtMs, last.withdrawalId) : null };
    });
  }

  async read(principal: AuthPrincipal, withdrawalId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { shop } = await this.actors.shopReader(context, principal);
      const row = await this.withdrawals.findOwned(context, withdrawalId, shop.shopId);
      if (row === undefined) {
        throw new AppError('WITHDRAWAL_NOT_FOUND');
      }
      return view(row);
    });
  }

  async create(principal: AuthPrincipal, amountVnd: number, key: string | readonly string[] | undefined, requestId: string): Promise<JsonObject> {
    const outcome = await this.executor.execute(
      { scopeType: SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATION.create, idempotencyKey: key, logicalRequest: { amount_vnd: amountVnd }, replay: this.#replay(principal) },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        const amount = BigInt(amountVnd);
        const params = await this.parameters.feeParameters(context);
        if (amount < params.shopWithdrawalMinVnd) {
          throw new AppError('WITHDRAWAL_AMOUNT_BELOW_MINIMUM');
        }
        // The shop wallet is the LAST lock. Everything below is decided under it: two requests at once cannot both pass the limit. The month (settlement and the
        // current month's fees) comes from ONE clock read after that lock.
        const { wallet, nowMs } = await this.wallets.lockSettledWalletAt(context, caller.shop.shopId);
        if (amount > (await this.wallets.maxWithdrawable(context, wallet, nowMs))) {
          throw new AppError('WITHDRAWAL_INSUFFICIENT_AVAILABLE');
        }
        const row = await this.withdrawals.insertPending(context, { withdrawalId: randomUUID(), walletId: wallet.walletId, shopId: caller.shop.shopId, amountVnd: amount, createdByUserId: caller.actor.userId });
        if (row === undefined) {
          throw new AppError('WITHDRAWAL_BANK_NOT_VERIFIED');
        }
        await this.wallets.postWithdrawalEntry(context, wallet, { kind: 'WITHDRAW_DEBIT', withdrawalId: row.withdrawalId, amountVnd: amount });
        await this.#record(context, caller, requestId, OPERATION.create, 'created', 'CREATED', null, row);
        return { status: 201, replayGuard: { user_id: caller.actor.userId }, payload: view(row) };
      },
    );
    return outcome.payload as JsonObject;
  }

  /** Cancelling is possible only while PENDING: once an Administrator has taken the transfer (PROCESSING) it can no longer be taken back by the shop. */
  async cancel(principal: AuthPrincipal, withdrawalId: string, expectedVersion: number, key: string | readonly string[] | undefined, requestId: string): Promise<JsonObject> {
    const outcome = await this.executor.execute(
      { scopeType: SCOPE_TYPE, scopeId: principal.userId, operationId: OPERATION.cancel, idempotencyKey: key, logicalRequest: { withdrawal_id: withdrawalId, expected_version: expectedVersion }, replay: this.#replay(principal) },
      async (context) => {
        const caller = await this.actors.shopWriter(context, principal);
        // The wallet is locked first and NOTHING is settled yet: the ceiling for the refund is checked before the settlement writes. A shop without a wallet has no
        // withdrawal: the lookup below then reads as not found.
        const locked = await this.wallets.lockWalletOnly(context, caller.shop.shopId);
        const current = await this.withdrawals.lockOwned(context, withdrawalId, caller.shop.shopId);
        if (current === undefined) {
          throw new AppError('WITHDRAWAL_NOT_FOUND');
        }
        if (current.state !== 'PENDING') {
          throw new AppError('WITHDRAWAL_STATE_CONFLICT');
        }
        if (current.version !== expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        this.wallets.assertCreditFits(locked, current.amountVnd);
        // The closed months are settled under the wallet lock BEFORE the refund is added (never with the money that comes back), so the outcome does not depend on
        // whether the shop read its wallet first.
        const wallet = await this.wallets.settleLocked(context, locked);
        const cancelled = await this.withdrawals.cancelByShop(context, withdrawalId, expectedVersion, caller.actor.userId);
        if (cancelled === undefined) {
          throw new TechnicalError('internal', 'Withdrawal changed under its lock');
        }
        await this.wallets.postWithdrawalEntry(context, wallet, { kind: 'WITHDRAW_REFUND', withdrawalId, amountVnd: current.amountVnd });
        await this.#record(context, caller, requestId, OPERATION.cancel, 'cancelled', 'CANCELLED', 'PENDING', cancelled);
        return { status: 200, replayGuard: { user_id: caller.actor.userId }, payload: view(cancelled) };
      },
    );
    return outcome.payload as JsonObject;
  }

  #replay(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        await this.actors.shopWriter(context, principal);
        return true;
      },
    };
  }

  async #record(context: TransactionContext, caller: ShopCaller, requestId: string, action: string, change: string, kind: ShopWithdrawalEventKind, fromState: ShopWithdrawalRow['state'] | null, row: ShopWithdrawalRow): Promise<void> {
    await this.withdrawals.insertEvent(context, { eventId: randomUUID(), withdrawalId: row.withdrawalId, kind, fromState, toState: row.state, actorUserId: caller.actor.userId, reasonCode: null, version: row.version });
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: caller.actor.userId,
      action,
      resourceType: RESOURCE,
      resourceId: row.withdrawalId,
      resourceVersion: row.version,
      outcome: 'SUCCESS',
      // The amount is money data the audit allowlist carries; no bank, account number or holder name ever.
      metadata: { change, state: row.state, amount_vnd: safeJsonNumber(row.amountVnd) },
    });
    await this.outbox.append(context, { eventType: EVENT_CHANGED, eventSchemaVersion: 1, resourceType: RESOURCE, resourceId: row.withdrawalId, resourceVersion: row.version, payload: { withdrawal_id: row.withdrawalId, state: row.state, version: row.version } });
  }
}

function bankView(row: ShopBankRow): JsonObject {
  return {
    bank_code: row.bankCode,
    bank_name: row.bankName,
    account_number_masked: maskAccount(row.accountNumber),
    account_holder: row.accountHolder,
    verification_state: row.verificationState,
    rejection_reason: row.rejectionReason,
  };
}

/** The shop's view of its own request: the destination MASKED to its last four digits. */
function view(row: ShopWithdrawalRow): JsonObject {
  return {
    withdrawal_id: row.withdrawalId,
    request_code: shopRequestCodeOf(row.withdrawalId),
    amount_vnd: safeJsonNumber(row.amountVnd),
    state: row.state,
    version: row.version,
    can_cancel: row.state === 'PENDING',
    created_at: new Date(row.createdAtMs).toISOString(),
    resolved_at: row.resolvedAtMs === null ? null : new Date(row.resolvedAtMs).toISOString(),
    account: { bank_code: row.bankCode, bank_name: row.bankName, account_number_masked: maskAccount(row.accountNumber), account_holder: row.accountHolder },
  };
}
