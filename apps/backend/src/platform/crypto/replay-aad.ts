import { canonicalJson, validateJson } from '../shared/json/safe-json';
import {
  JsonPolicy,
  LOGICAL_REQUEST_POLICY,
  MAX_JSON_DEPTH,
  REPLAY_GUARD_POLICY,
} from '../shared/json/json-policy';
import { CryptoError } from './crypto-error';

export const REPLAY_FORMAT_VERSION = 1;
const FINGERPRINT_HEX = /^[0-9a-f]{64}$/;

const AAD_POLICY: JsonPolicy = Object.freeze({
  ...LOGICAL_REQUEST_POLICY,
  name: 'replay-aad',
  maxDepth: MAX_JSON_DEPTH + 1,
});

export interface ReplayAadFields {
  readonly replayFormatVersion: number;
  readonly recordId: string;
  readonly scopeType: string;
  readonly scopeId: string;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly replayGuard: unknown;
  readonly responseStatus: number;
  readonly replayExpiresAtEpochMs: number;
}

export function buildReplayAad(cryptoKeyId: string, fields: ReplayAadFields): Buffer {
  const strings = [
    fields.recordId,
    fields.scopeType,
    fields.scopeId,
    fields.operationId,
    fields.idempotencyKey,
    fields.requestFingerprint,
    cryptoKeyId,
  ];
  if (
    fields.replayFormatVersion !== REPLAY_FORMAT_VERSION ||
    !strings.every((value) => typeof value === 'string') ||
    !FINGERPRINT_HEX.test(fields.requestFingerprint) ||
    !Number.isInteger(fields.responseStatus) ||
    fields.responseStatus < 200 ||
    fields.responseStatus > 299 ||
    !Number.isSafeInteger(fields.replayExpiresAtEpochMs) ||
    fields.replayExpiresAtEpochMs < 0
  ) {
    throw new CryptoError('invalid_input');
  }

  validateJson(fields.replayGuard, REPLAY_GUARD_POLICY);

  return Buffer.from(
    canonicalJson(
      [
      REPLAY_FORMAT_VERSION,
      fields.recordId,
      fields.scopeType,
      fields.scopeId,
      fields.operationId,
      fields.idempotencyKey,
      fields.requestFingerprint,
      cryptoKeyId,
      fields.replayGuard,
      fields.responseStatus,
      String(fields.replayExpiresAtEpochMs),
      ],
      AAD_POLICY,
    ),
    'utf8',
  );
}
