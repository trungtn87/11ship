import { randomUUID } from 'node:crypto';
import { AppError, TechnicalError } from '../common/app-errors';
import { CryptoError } from '../crypto/crypto-error';
import { fingerprintsEqual, KeyVersion } from '../crypto/key-version';
import { Keyring } from '../crypto/keyring';
import { REPLAY_FORMAT_VERSION } from '../crypto/replay-aad';
import { LOGICAL_REQUEST_POLICY, REPLAY_GUARD_POLICY, REPLAY_PAYLOAD_POLICY } from '../shared/json/json-policy';
import { JsonValue, validateJson } from '../shared/json/safe-json';
import { idempotencyLockKey, LockKey } from '../shared/lock-key';
import { TransactionContext } from '../transaction/transaction-context';
import { TransactionManager } from '../transaction/transaction-manager';
import {
  assertIdempotencyConfig,
  IdempotencyConfig,
  IdempotencyTtl,
  isValidTtl,
} from './idempotency-config';
import { parseIdempotencyKey } from './idempotency-key';
import { IdempotencyRecord, IdempotencyTuple } from './idempotency-record';
import {
  deleteRecord,
  freshClockMs,
  insertRecord,
  selectRecordForUpdate,
} from './idempotency-repository';

export type JsonObject = { [key: string]: JsonValue };

export type ReplayAuthorizationHook = (
  context: TransactionContext,
  replayGuard: JsonObject,
) => Promise<true>;

export type ReplayPolicy =
  | { readonly kind: 'non-sensitive' }
  | { readonly kind: 'sensitive'; readonly authorize: ReplayAuthorizationHook };

export interface IdempotentRequest {
  readonly scopeType: string;
  readonly scopeId: string;
  readonly operationId: string;
  readonly idempotencyKey: string | readonly string[] | undefined;
  readonly logicalRequest: unknown;
  readonly replay: ReplayPolicy;
  readonly ttl?: IdempotencyTtl;
}

export interface IdempotentResult {
  readonly status: number;
  readonly replayGuard: JsonObject;
  readonly payload: JsonValue;
}

export interface IdempotentOutcome {
  readonly status: number;
  readonly payload: JsonValue;
  readonly replayed: boolean;
  readonly persisted: boolean;
}

export type TransactionRunner = Pick<TransactionManager, 'withTransaction'>;

export interface IdempotencyExecutorOptions {
  readonly lockKey?: (tuple: IdempotencyTuple) => LockKey;
}

class NotPersistedResult extends Error {
  readonly outcome: IdempotentOutcome;

  constructor(outcome: IdempotentOutcome) {
    super('Non-2xx result is not persisted');
    this.name = 'NotPersistedResult';
    this.outcome = outcome;
  }
}

interface PreparedRequest {
  readonly tuple: IdempotencyTuple;
  readonly ttl: IdempotencyTtl;
}

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const MAX_SCOPE_TYPE_LENGTH = 64;
const MAX_SCOPE_ID_LENGTH = 128;
const MAX_OPERATION_ID_LENGTH = 128;

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max) {
    throw new TypeError('invalid idempotency identity');
  }
  return value;
}

function isLockNotAvailable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '55P03'
  );
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class IdempotencyExecutor {
  readonly #manager: TransactionRunner;
  readonly #keyring: Keyring;
  readonly #config: IdempotencyConfig;
  readonly #lockKey: (tuple: IdempotencyTuple) => LockKey;

  constructor(
    manager: TransactionRunner,
    keyring: Keyring,
    config: IdempotencyConfig,
    options: IdempotencyExecutorOptions = {},
  ) {
    assertIdempotencyConfig(config);
    this.#manager = manager;
    this.#keyring = keyring;
    this.#config = config;
    this.#lockKey =
      options.lockKey ??
      ((tuple) =>
        idempotencyLockKey(tuple.scopeType, tuple.scopeId, tuple.operationId, tuple.idempotencyKey));
  }

  async execute(
    request: IdempotentRequest,
    work: (context: TransactionContext) => Promise<IdempotentResult>,
  ): Promise<IdempotentOutcome> {
    const prepared = this.#prepare(request);
    try {
      return await this.#manager.withTransaction((context) =>
        this.#run(context, prepared, request, work),
      );
    } catch (error) {
      if (error instanceof NotPersistedResult) {
        return error.outcome;
      }
      throw error;
    }
  }

  #prepare(request: IdempotentRequest): PreparedRequest {
    const idempotencyKey = parseIdempotencyKey(request.idempotencyKey);
    const tuple: IdempotencyTuple = {
      scopeType: boundedText(request.scopeType, MAX_SCOPE_TYPE_LENGTH),
      scopeId: boundedText(request.scopeId, MAX_SCOPE_ID_LENGTH),
      operationId: boundedText(request.operationId, MAX_OPERATION_ID_LENGTH),
      idempotencyKey,
    };
    if (request.replay.kind === 'sensitive' && typeof request.replay.authorize !== 'function') {
      throw new TypeError('a sensitive replay requires an authorization hook');
    }
    const ttl = request.ttl ?? {
      replaySeconds: this.#config.replayTtlSeconds,
      dedupeSeconds: this.#config.dedupeTtlSeconds,
    };
    if (!isValidTtl(ttl.replaySeconds, ttl.dedupeSeconds)) {
      throw new RangeError('invalid idempotency TTL');
    }
    validateJson(request.logicalRequest, LOGICAL_REQUEST_POLICY);
    return { tuple, ttl };
  }

  async #run(
    context: TransactionContext,
    prepared: PreparedRequest,
    request: IdempotentRequest,
    work: (context: TransactionContext) => Promise<IdempotentResult>,
  ): Promise<IdempotentOutcome> {
    await this.#acquireAdvisoryLock(context, prepared.tuple);

    const existing = await selectRecordForUpdate(context, prepared.tuple);
    const nowMs = await freshClockMs(context);

    if (existing === undefined) {
      return this.#executeNew(context, prepared, request, work);
    }
    if (existing.dedupeExpiresAtMs <= nowMs) {
      await deleteRecord(context, existing.recordId);
      return this.#executeNew(context, prepared, request, work);
    }
    return this.#replay(context, request, existing, nowMs);
  }

  async #acquireAdvisoryLock(context: TransactionContext, tuple: IdempotencyTuple): Promise<void> {
    const [first, second] = this.#lockKey(tuple);
    for (const part of [first, second]) {
      if (!Number.isInteger(part) || part < INT32_MIN || part > INT32_MAX) {
        throw new TypeError('invalid advisory lock key');
      }
    }

    await context.query("SELECT set_config('lock_timeout', $1, true)", [
      `${this.#config.advisoryWaitMs}ms`,
    ]);
    try {
      await context.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [first, second]);
    } catch (error) {
      if (isLockNotAvailable(error)) {
        throw new AppError('IDEMPOTENCY_BUSY');
      }
      throw error;
    }
    await context.query("SELECT set_config('lock_timeout', $1, true)", [
      `${this.#config.businessLockTimeoutMs}ms`,
    ]);
  }

  async #replay(
    context: TransactionContext,
    request: IdempotentRequest,
    record: IdempotencyRecord,
    nowMs: number,
  ): Promise<IdempotentOutcome> {
    const version = this.#keyring.version(record.cryptoKeyId);
    if (version === undefined) {
      throw new AppError('IDEMPOTENCY_KEY_UNAVAILABLE');
    }

    const incoming = version.fingerprint(request.logicalRequest);
    if (!fingerprintsEqual(record.requestFingerprint, incoming)) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED');
    }

    if (record.replayExpiresAtMs <= nowMs) {
      throw new AppError('IDEMPOTENCY_REPLAY_EXPIRED');
    }

    if (
      record.replayFormatVersion !== REPLAY_FORMAT_VERSION ||
      record.replayCiphertext === null ||
      record.replayIv === null ||
      record.replayTag === null ||
      !isPlainObject(record.replayGuard)
    ) {
      throw new CryptoError('invalid_envelope');
    }

    if (request.replay.kind === 'sensitive') {
      const decision = await request.replay.authorize(context, record.replayGuard);
      if (decision !== true) {
        throw new TechnicalError('internal', 'Replay authorization did not allow the replay');
      }
    }

    const finalMs = await freshClockMs(context);
    if (record.replayExpiresAtMs <= finalMs) {
      throw new AppError('IDEMPOTENCY_REPLAY_EXPIRED');
    }

    const payload = this.#decrypt(version, record);
    return { status: record.responseStatus, payload, replayed: true, persisted: true };
  }

  #decrypt(version: KeyVersion, record: IdempotencyRecord): JsonValue {
    if (record.replayCiphertext === null || record.replayIv === null || record.replayTag === null) {
      throw new CryptoError('invalid_envelope');
    }
    return version.decryptReplay(
      {
        replayFormatVersion: record.replayFormatVersion,
        recordId: record.recordId,
        scopeType: record.scopeType,
        scopeId: record.scopeId,
        operationId: record.operationId,
        idempotencyKey: record.idempotencyKey,
        requestFingerprint: record.requestFingerprint,
        replayGuard: record.replayGuard,
        responseStatus: record.responseStatus,
        replayExpiresAtEpochMs: record.replayExpiresAtMs,
      },
      { iv: record.replayIv, tag: record.replayTag, ciphertext: record.replayCiphertext },
    );
  }

  async #executeNew(
    context: TransactionContext,
    prepared: PreparedRequest,
    request: IdempotentRequest,
    work: (context: TransactionContext) => Promise<IdempotentResult>,
  ): Promise<IdempotentOutcome> {
    const version = this.#keyring.active();
    const fingerprint = version.fingerprint(request.logicalRequest);

    const result = await work(context);

    if (!Number.isInteger(result.status)) {
      throw new TypeError('invalid callback status');
    }
    if (result.status < 200 || result.status > 299) {
      throw new NotPersistedResult({
        status: result.status,
        payload: result.payload,
        replayed: false,
        persisted: false,
      });
    }
    if (!isPlainObject(result.replayGuard)) {
      throw new TypeError('invalid replay guard');
    }

    const guard = validateJson(result.replayGuard, REPLAY_GUARD_POLICY);
    const payloadJson = validateJson(result.payload, REPLAY_PAYLOAD_POLICY).canonical;
    const payload = JSON.parse(payloadJson) as JsonValue;

    const createdAtMs = await freshClockMs(context);
    const replayExpiresAtMs = createdAtMs + prepared.ttl.replaySeconds * 1000;
    const dedupeExpiresAtMs = createdAtMs + prepared.ttl.dedupeSeconds * 1000;
    const recordId = randomUUID();

    const envelope = version.encryptReplay(
      {
        replayFormatVersion: REPLAY_FORMAT_VERSION,
        recordId,
        scopeType: prepared.tuple.scopeType,
        scopeId: prepared.tuple.scopeId,
        operationId: prepared.tuple.operationId,
        idempotencyKey: prepared.tuple.idempotencyKey,
        requestFingerprint: fingerprint,
        replayGuard: JSON.parse(guard.canonical) as JsonObject,
        responseStatus: result.status,
        replayExpiresAtEpochMs: replayExpiresAtMs,
      },
      payload,
    );

    await insertRecord(context, {
      ...prepared.tuple,
      recordId,
      requestFingerprint: fingerprint,
      cryptoKeyId: version.id,
      responseStatus: result.status,
      replayFormatVersion: REPLAY_FORMAT_VERSION,
      replayGuardJson: guard.canonical,
      replayCiphertext: envelope.ciphertext,
      replayIv: envelope.iv,
      replayTag: envelope.tag,
      createdAtMs,
      replayExpiresAtMs,
      dedupeExpiresAtMs,
    });

    return { status: result.status, payload, replayed: false, persisted: true };
  }
}
