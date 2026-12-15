import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, AppErrorCode, TechnicalError } from '../../platform/common/app-errors';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TopupRequestRepository } from '../../finance/wallet/topup-request-repository';
import { TopupPostingService } from '../../finance/wallet/topup-posting-service';
import { TopupAutoLookupRepository } from '../../finance/wallet/topup-auto-lookup-repository';
import { ShopTopupGateway } from '../../finance/shop-wallet/shop-topup-gateway';
import { SEPAY_BANK_ID, SepayConfig } from './sepay-config';
import { SepayTransferEvent, UnreadableSepayTransaction } from './sepay-event';
import { SepaySettlementRepository, InboxState } from './sepay-settlement-repository';
import { decideTransfer } from './sepay-transfer-rules';

const RESOURCE = 'wallet_topup_request';
const EVENT_CHANGED = 'wallet.topup_request.changed.v1';
const EVENT_HELD = 'wallet.topup_request.held.v1';
const ACTION_CREDITED = 'sepay.wallet_topup.credited.v1';
const ACTOR_ID = 'sepay_webhook';

const HELD_FOR_ADMIN: ReadonlySet<AppErrorCode> = new Set<AppErrorCode>(['BANK_TRANSACTION_ALREADY_RECORDED', 'TOPUP_ACCOUNT_NOT_RECEIVING', 'TOPUP_WALLET_LIMIT_EXCEEDED']);

@Injectable()
export class SepaySettlementService {
  constructor(
    private readonly inbox: SepaySettlementRepository,
    private readonly lookups: TopupAutoLookupRepository,
    private readonly drivers: DriverRepository,
    private readonly posting: TopupPostingService,
    private readonly requests: TopupRequestRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly shopTopups: ShopTopupGateway,
  ) {}

  async settle(context: TransactionContext, event: SepayTransferEvent, config: SepayConfig): Promise<boolean> {
    await this.inbox.lockTransfer(context, event.accountNumber, event.referenceCode, event.transferAmountVnd.toString());
    const inboxId = randomUUID();
    const recorded = await this.inbox.insertReceived(context, event, inboxId);
    if (recorded) {
      await this.#decide(context, inboxId, event, config);
      return true;
    }
    const existing = await this.inbox.findByIdentity(context, event);
    if (existing === undefined) {
      throw new TechnicalError('internal', 'SePay inbox conflict without a matching row');
    }
    return this.recoverOne(context, existing.inboxId, config);
  }

  async holdUnreadable(context: TransactionContext, transaction: UnreadableSepayTransaction): Promise<void> {
    if ((await this.inbox.findByIdentity(context, transaction.identity)) !== undefined) {
      return;
    }
    const inboxId = randomUUID();
    if (await this.inbox.insertReceived(context, transaction.evidence, inboxId)) {
      await this.#hold(context, inboxId, 'PAYLOAD_INVALID');
    }
  }

  async recoverOne(context: TransactionContext, inboxId: string, config: SepayConfig): Promise<boolean> {
    if (!config.autoCreditReady) {
      return false;
    }
    const peeked = await this.inbox.peekRecoverable(context, inboxId);
    if (peeked === undefined) {
      return false;
    }
    await this.inbox.lockTransfer(context, peeked.accountNumber, peeked.referenceCode, peeked.transferAmountVnd.toString());
    const claimed = await this.inbox.claimRecoverable(context, inboxId);
    if (claimed === undefined) {
      return false;
    }
    await this.#decide(context, inboxId, claimed, config);
    return true;
  }

  recoverableIds(context: TransactionContext, limit: number): Promise<string[]> {
    return this.inbox.listRecoverable(context, limit);
  }

  async #decide(context: TransactionContext, inboxId: string, event: SepayTransferEvent, config: SepayConfig): Promise<void> {
    const settledRequestId = event.transferType === 'in' ? await this.inbox.findSettledSibling(context, event, inboxId) : undefined;
    if (settledRequestId !== undefined) {
      await this.inbox.finish(context, inboxId, 'LINKED', 'ALREADY_RECORDED', settledRequestId);
      return;
    }
    const decision = decideTransfer(event);
    if (decision.kind === 'IGNORED') {
      await this.inbox.finish(context, inboxId, 'IGNORED', decision.reason, null);
      return;
    }
    if (decision.kind === 'NEEDS_ADMIN') {
      await this.inbox.finish(context, inboxId, 'NEEDS_ADMIN', decision.reason, null);
      return;
    }
    if (!config.autoCreditReady) {
      await this.inbox.finish(context, inboxId, 'RECEIVED', config.holdReason, null);
      return;
    }
    await this.#credit(context, inboxId, event, decision.transferCode, decision.canonicalTransactionId);
  }

  async #credit(context: TransactionContext, inboxId: string, event: SepayTransferEvent, transferCode: string, canonicalTransactionId: string): Promise<void> {
    const account = await this.lookups.findReceivingAccount(context, SEPAY_BANK_ID, event.accountNumber);
    if (account === undefined || !account.canReceive) {
      return this.#hold(context, inboxId, 'ACCOUNT_NOT_RECEIVING');
    }
    if (await this.#recorded(context, account.systemAccountId, canonicalTransactionId)) {
      return this.#alreadyRecorded(context, inboxId, account.systemAccountId, canonicalTransactionId);
    }
    const found = await this.lookups.findRequestByCode(context, transferCode);
    const shopRequest = await this.shopTopups.findRequestByCode(context, transferCode);
    if (found !== undefined && shopRequest !== undefined) {
      return this.#hold(context, inboxId, 'AMBIGUOUS_CODE');
    }
    if (found === undefined && shopRequest !== undefined) {
      return this.#creditShop(context, inboxId, event, shopRequest.requestId, shopRequest.walletId, account.systemAccountId, canonicalTransactionId);
    }
    if (found === undefined) {
      return this.#hold(context, inboxId, 'NO_REQUEST_FOR_CODE');
    }
    const driver = await this.drivers.lockById(context, found.driverId);
    if (driver === undefined || driver.status !== 'ACTIVE') {
      return this.#holdForRequest(context, inboxId, found.requestId, 'DRIVER_NOT_ACTIVE');
    }
    if (!(await this.posting.lockWalletOf(context, found.walletId, found.driverId))) {
      return this.#holdForRequest(context, inboxId, found.requestId, 'WALLET_NOT_FOUND');
    }
    const request = await this.requests.lockById(context, found.requestId);
    if (request === undefined || request.walletId !== found.walletId || request.driverId !== found.driverId) {
      return this.#holdForRequest(context, inboxId, found.requestId, 'REQUEST_NOT_FOUND');
    }
    if (request.state !== 'PENDING') {
      if (await this.#recorded(context, account.systemAccountId, canonicalTransactionId)) {
        return this.#alreadyRecorded(context, inboxId, account.systemAccountId, canonicalTransactionId);
      }
      return this.#holdForRequest(context, inboxId, found.requestId, 'REQUEST_NOT_PENDING');
    }
    if (BigInt(event.transferAmountVnd) !== request.amountRequestedVnd) {
      return this.#holdForRequest(context, inboxId, found.requestId, 'AMOUNT_MISMATCH');
    }
    try {
      await this.posting.creditTopup(context, {
        walletId: found.walletId,
        driverId: found.driverId,
        requestId: found.requestId,
        bankId: SEPAY_BANK_ID,
        systemAccountId: account.systemAccountId,
        canonicalTransactionId,
        actualAmountVnd: BigInt(event.transferAmountVnd),
        receivedAtIso: event.transactionAtIso,
        settledBy: { kind: 'SEPAY_WEBHOOK' },
      });
    } catch (error) {
      if (error instanceof AppError && HELD_FOR_ADMIN.has(error.code)) {
        if (error.code === 'BANK_TRANSACTION_ALREADY_RECORDED') {
          return this.#alreadyRecorded(context, inboxId, account.systemAccountId, canonicalTransactionId);
        }
        return this.#holdForRequest(context, inboxId, found.requestId, error.code);
      }
      throw error;
    }
    const resolved = await this.requests.resolve(context, found.requestId, request.version, 'CONFIRMED', { kind: 'SEPAY_WEBHOOK' });
    if (resolved === undefined) {
      throw new TechnicalError('internal', 'Top-up request changed under its lock');
    }
    await this.audit.append(context, {
      requestId: randomUUID(),
      actorType: 'SYSTEM',
      actorId: ACTOR_ID,
      action: ACTION_CREDITED,
      resourceType: RESOURCE,
      resourceId: found.requestId,
      resourceVersion: resolved.version,
      outcome: 'SUCCESS',
      metadata: {
        actual_amount_vnd: event.transferAmountVnd,
        ...(event.webhookEventId === null ? {} : { webhook_event_id: event.webhookEventId }),
        ...(event.sepayTransactionUuid === null ? {} : { sepay_transaction_uuid: event.sepayTransactionUuid }),
      },
    });
    await this.outbox.append(context, {
      eventType: EVENT_CHANGED,
      eventSchemaVersion: 1,
      resourceType: RESOURCE,
      resourceId: found.requestId,
      resourceVersion: resolved.version,
      payload: { request_id: found.requestId, state: resolved.state, version: resolved.version, actual_amount_vnd: event.transferAmountVnd },
    });
    await this.inbox.finish(context, inboxId, 'CREDITED', null, found.requestId);
    await this.inbox.linkSettledSiblings(context, event, inboxId, found.requestId);
  }

  async #alreadyRecorded(context: TransactionContext, inboxId: string, systemAccountId: string, canonicalTransactionId: string): Promise<void> {
    const requestId = (await this.lookups.requestIdOfBankRecord(context, SEPAY_BANK_ID, systemAccountId, canonicalTransactionId)) ?? (await this.shopTopups.requestIdOfTopup(context, SEPAY_BANK_ID, systemAccountId, canonicalTransactionId));
    if (requestId === undefined) {
      return this.#hold(context, inboxId, 'BANK_TRANSACTION_ALREADY_RECORDED');
    }
    await this.inbox.finish(context, inboxId, 'LINKED', 'ALREADY_RECORDED', requestId);
  }

  async #recorded(context: TransactionContext, systemAccountId: string, canonicalTransactionId: string): Promise<boolean> {
    return (await this.lookups.bankRecordExists(context, SEPAY_BANK_ID, systemAccountId, canonicalTransactionId)) || (await this.shopTopups.topupExists(context, SEPAY_BANK_ID, systemAccountId, canonicalTransactionId));
  }

  async #creditShop(context: TransactionContext, inboxId: string, event: SepayTransferEvent, requestId: string, walletId: string, systemAccountId: string, canonicalTransactionId: string): Promise<void> {
    const outcome = await this.shopTopups.creditTopupFromBank(context, { walletId, requestId, bankId: SEPAY_BANK_ID, systemAccountId, canonicalTransactionId, amountVnd: BigInt(event.transferAmountVnd), receivedAtIso: event.transactionAtIso });
    if (outcome.kind === 'bank_record_exists') {
      return this.#alreadyRecorded(context, inboxId, systemAccountId, canonicalTransactionId);
    }
    if (outcome.kind !== 'credited') {
      const reasons = { not_pending: 'REQUEST_NOT_PENDING', owner_closed: 'SHOP_OWNER_ACCOUNT_CLOSED', amount_mismatch: 'AMOUNT_MISMATCH', account_not_receiving: 'ACCOUNT_NOT_RECEIVING', wallet_limit: 'TOPUP_WALLET_LIMIT_EXCEEDED' } as const;
      return this.#hold(context, inboxId, reasons[outcome.kind]);
    }
    await this.audit.append(context, {
      requestId: randomUUID(),
      actorType: 'SYSTEM',
      actorId: ACTOR_ID,
      action: 'sepay.shop_wallet_topup.credited.v1',
      resourceType: 'shop_wallet_topup_request',
      resourceId: requestId,
      resourceVersion: 2,
      outcome: 'SUCCESS',
      metadata: { actual_amount_vnd: event.transferAmountVnd },
    });
    await this.inbox.finish(context, inboxId, 'CREDITED', null, requestId);
    await this.inbox.linkSettledSiblings(context, event, inboxId, requestId);
  }

  async #hold(context: TransactionContext, inboxId: string, reason: string): Promise<void> {
    const state: InboxState = 'NEEDS_ADMIN';
    await this.inbox.finish(context, inboxId, state, reason, null);
  }

  async #holdForRequest(context: TransactionContext, inboxId: string, requestId: string, reason: string): Promise<void> {
    await this.#hold(context, inboxId, reason);
    await this.outbox.append(context, {
      eventType: EVENT_HELD,
      eventSchemaVersion: 1,
      resourceType: RESOURCE,
      resourceId: requestId,
      resourceVersion: 1,
      payload: { request_id: requestId, inbox_id: inboxId, reason },
    });
  }
}
