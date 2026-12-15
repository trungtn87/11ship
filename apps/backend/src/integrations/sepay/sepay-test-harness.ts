import { AppError } from '../../platform/common/app-errors';
import { OutboxEventInput } from '../../platform/outbox/outbox-event';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { SepayTransferEvent } from './sepay-event';
import { SepaySettlementService } from './sepay-settlement-service';
import { SepayWebhookService } from './sepay-webhook.service';

export const SECRET = 'test-only-secret-not-a-real-key';
export const API_KEY = 'test-only-api-key-not-a-real-key';
export const NOW = 1_800_000_000;
export const CODE = 'NAPA1B2C3D4E5';
export const REQUEST_ID = 'a1b2c3d4-e5f6-4789-8abc-0123456789ab';
export const WALLET_ID = '11111111-1111-4111-8111-111111111111';
export const DRIVER_ID = '22222222-2222-4222-8222-222222222222';
export const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';

const RECOVERABLE = ['AUTO_TOPUP_DISABLED', 'AUTO_TOPUP_NOT_CONFIGURED'];

export interface Store {
  requestState: 'PENDING' | 'CONFIRMED';
  requestVersion: number;
  requestAmount: bigint;
  driverStatus: string;
  accountCanReceive: boolean;
  accountExists: boolean;
  bankRecords: Map<string, string | null>;
  inbox: Map<number | string, { state: string; reason: string | null; topupRequestId: string | null }>;
  inboxEvents: Map<number | string, SepayTransferEvent>;
  inboxIds: Map<number | string, string>;
  inboxBankKeys: Map<string, number | string>;
  topups: number;
  resolvedBy: unknown[];
  auditRows: number;
  outboxRows: number;
  outboxEvents: OutboxEventInput[];
  creditCalls: unknown[];
  creditError?: unknown;
}

export function freshStore(overrides: Partial<Store> = {}): Store {
  return {
    requestState: 'PENDING',
    requestVersion: 1,
    requestAmount: 150000n,
    driverStatus: 'ACTIVE',
    accountCanReceive: true,
    accountExists: true,
    bankRecords: new Map(),
    inbox: new Map(),
    inboxEvents: new Map(),
    inboxIds: new Map(),
    inboxBankKeys: new Map(),
    topups: 0,
    resolvedBy: [],
    auditRows: 0,
    outboxRows: 0,
    outboxEvents: [],
    creditCalls: [],
    ...overrides,
  };
}

export function buildService(store: Store): { service: SepayWebhookService; transactions: { count: number }; settlement: SepaySettlementService } {
  const transactions = { count: 0 };
  const context = {} as TransactionContext;
  const naturalOfInboxId = (inboxId: string): number | string | undefined => [...store.inboxIds.entries()].find(([, id]) => id === inboxId)?.[0];
  const bankKeyOf = (event: SepayTransferEvent): string | undefined =>
    event.referenceCode === '' ? undefined : `${event.accountNumber}|${event.referenceCode}|${event.transferAmountVnd}|${event.transactionAtIso}`;
  const naturalOf = (event: SepayTransferEvent): number | string | undefined => event.webhookEventId ?? event.sepayTransactionUuid ?? undefined;
  const inbox = {
    insertReceived: async (_c: unknown, event: SepayTransferEvent, inboxId: string) => {
      const natural = naturalOf(event);
      const bankKey = bankKeyOf(event);
      if (natural === undefined) throw new Error('an event always carries one identifier');
      if (store.inbox.has(natural) || (bankKey !== undefined && store.inboxBankKeys.has(bankKey))) return false;
      store.inbox.set(natural, { state: 'RECEIVED', reason: null, topupRequestId: null });
      store.inboxEvents.set(natural, event);
      store.inboxIds.set(natural, inboxId);
      if (bankKey !== undefined) store.inboxBankKeys.set(bankKey, natural);
      return true;
    },
    findByIdentity: async (_c: unknown, event: SepayTransferEvent) => {
      const natural = naturalOf(event);
      const bankKey = bankKeyOf(event);
      const found = (natural !== undefined && store.inbox.has(natural)) ? natural : bankKey !== undefined ? store.inboxBankKeys.get(bankKey) : undefined;
      if (found === undefined) return undefined;
      const row = store.inbox.get(found);
      return row === undefined ? undefined : { inboxId: store.inboxIds.get(found) as string, state: row.state, reason: row.reason };
    },
    listRecoverable: async (_c: unknown, limit: number) =>
      [...store.inbox.entries()].filter(([, row]) => row.state === 'RECEIVED' && RECOVERABLE.includes(row.reason ?? '')).slice(0, limit).map(([natural]) => store.inboxIds.get(natural) as string),
    claimRecoverable: async (_c: unknown, inboxId: string): Promise<SepayTransferEvent | undefined> => {
      const natural = naturalOfInboxId(inboxId);
      const row = natural === undefined ? undefined : store.inbox.get(natural);
      if (natural === undefined || row === undefined || row.state !== 'RECEIVED' || !RECOVERABLE.includes(row.reason ?? '')) return undefined;
      return store.inboxEvents.get(natural);
    },
    finish: async (_c: unknown, inboxId: string, state: string, reason: string | null, topupRequestId: string | null) => {
      const key = naturalOfInboxId(inboxId);
      if (key === undefined) throw new Error('unknown inbox row');
      store.inbox.set(key, { state, reason, topupRequestId });
    },
    lockTransfer: async () => undefined,
    peekRecoverable: async (_c: unknown, inboxId: string): Promise<SepayTransferEvent | undefined> => {
      const natural = naturalOfInboxId(inboxId);
      const row = natural === undefined ? undefined : store.inbox.get(natural);
      if (natural === undefined || row === undefined || row.state !== 'RECEIVED' || !RECOVERABLE.includes(row.reason ?? '')) return undefined;
      return store.inboxEvents.get(natural);
    },
    findSettledSibling: async (_c: unknown, event: SepayTransferEvent, inboxId: string): Promise<string | undefined> => {
      if (event.referenceCode === '') return undefined;
      for (const [natural, row] of store.inbox.entries()) {
        const other = store.inboxEvents.get(natural);
        if (store.inboxIds.get(natural) === inboxId || other === undefined || row.topupRequestId === null || (row.state !== 'CREDITED' && row.state !== 'LINKED')) continue;
        if (other.gateway.toLowerCase() === event.gateway.toLowerCase() && other.accountNumber === event.accountNumber && other.referenceCode === event.referenceCode && other.transferAmountVnd === event.transferAmountVnd) return row.topupRequestId;
      }
      return undefined;
    },
    linkSettledSiblings: async (_c: unknown, event: SepayTransferEvent, settledInboxId: string, requestId: string) => {
      if (event.referenceCode === '') return 0;
      let linked = 0;
      for (const [natural, row] of store.inbox.entries()) {
        const other = store.inboxEvents.get(natural);
        if (store.inboxIds.get(natural) === settledInboxId || other === undefined || (row.state !== 'RECEIVED' && row.state !== 'NEEDS_ADMIN')) continue;
        if (other.gateway.toLowerCase() === event.gateway.toLowerCase() && other.accountNumber === event.accountNumber && other.referenceCode === event.referenceCode && other.transferAmountVnd === event.transferAmountVnd) {
          store.inbox.set(natural, { state: 'LINKED', reason: 'ALREADY_RECORDED', topupRequestId: requestId });
          linked += 1;
        }
      }
      return linked;
    },
  };
  const settlement = new SepaySettlementService(
    inbox as never,
    {
      findReceivingAccount: async () => (store.accountExists ? { systemAccountId: ACCOUNT_ID, canReceive: store.accountCanReceive } : undefined),
      findRequestByCode: async (_c: unknown, code: string) => (code === CODE ? { requestId: REQUEST_ID, walletId: WALLET_ID, driverId: DRIVER_ID } : undefined),
      bankRecordExists: async (_c: unknown, _bank: string, _account: string, canonical: string) => store.bankRecords.has(canonical),
      requestIdOfBankRecord: async (_c: unknown, _bank: string, _account: string, canonical: string) => store.bankRecords.get(canonical) ?? undefined,
    } as never,
    { lockById: async () => ({ driverId: DRIVER_ID, status: store.driverStatus }) } as never,
    {
      lockWalletOf: async () => true,
      creditTopup: async (_c: unknown, input: { settledBy: unknown; canonicalTransactionId: string; actualAmountVnd: bigint; requestId: string }) => {
        store.creditCalls.push(input);
        if (store.creditError !== undefined) throw store.creditError;
        if (store.bankRecords.has(input.canonicalTransactionId)) throw new AppError('BANK_TRANSACTION_ALREADY_RECORDED');
        store.bankRecords.set(input.canonicalTransactionId, input.requestId);
        store.topups += 1;
        return { topupId: 't', sequenceNo: 1, balanceAfterVnd: input.actualAmountVnd };
      },
    } as never,
    {
      lockById: async () => ({ requestId: REQUEST_ID, walletId: WALLET_ID, driverId: DRIVER_ID, state: store.requestState, version: store.requestVersion, amountRequestedVnd: store.requestAmount }),
      resolve: async (_c: unknown, _id: string, expected: number, state: string, settler: unknown) => {
        if (store.requestState !== 'PENDING' || store.requestVersion !== expected) return undefined;
        store.requestState = state as 'CONFIRMED';
        store.requestVersion += 1;
        store.resolvedBy.push(settler);
        return { state, version: store.requestVersion };
      },
    } as never,
    { append: async () => { store.auditRows += 1; } } as never,
    { append: async (_c: unknown, event: OutboxEventInput) => { store.outboxRows += 1; store.outboxEvents.push(event); } } as never,
    { findRequestByCode: async () => undefined, topupExists: async () => false, requestIdOfTopup: async () => undefined } as never,
  );
  const service = new SepayWebhookService(
    {
      withTransaction: async (work: (c: TransactionContext) => Promise<unknown>) => {
        transactions.count += 1;
        const snapshot = {
          inbox: new Map(store.inbox),
          inboxEvents: new Map(store.inboxEvents),
          inboxIds: new Map(store.inboxIds),
          inboxBankKeys: new Map(store.inboxBankKeys),
          bankRecords: new Map(store.bankRecords),
          topups: store.topups,
          requestState: store.requestState,
          requestVersion: store.requestVersion,
          resolvedBy: [...store.resolvedBy],
          auditRows: store.auditRows,
          outboxRows: store.outboxRows,
          outboxEvents: [...store.outboxEvents],
        };
        try {
          return await work(context);
        } catch (error) {
          Object.assign(store, snapshot);
          throw error;
        }
      },
    } as never,
    settlement,
  );
  return { service, transactions, settlement };
}
