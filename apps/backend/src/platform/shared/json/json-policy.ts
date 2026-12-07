
export const MAX_JSON_DEPTH = 8;
export const MAX_JSON_NODES = 65_536;

export type JsonPolicyKind = 'safe-metadata' | 'replay-payload' | 'logical-request';

export interface JsonPolicy {
  readonly name: string;
  readonly kind: JsonPolicyKind;
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly rejectSecretKeys: boolean;
}

function policy(name: string, kind: JsonPolicyKind, maxBytes: number): JsonPolicy {
  return Object.freeze({
    name,
    kind,
    maxBytes,
    maxDepth: MAX_JSON_DEPTH,
    maxNodes: MAX_JSON_NODES,
    rejectSecretKeys: kind === 'safe-metadata',
  });
}

export const AUDIT_METADATA_POLICY = policy('audit-metadata', 'safe-metadata', 8 * 1024);
export const REPLAY_GUARD_POLICY = policy('replay-guard', 'safe-metadata', 4 * 1024);
export const OUTBOX_PAYLOAD_POLICY = policy('outbox-payload', 'safe-metadata', 64 * 1024);
export const REPLAY_PAYLOAD_POLICY = policy('replay-payload', 'replay-payload', 64 * 1024);
export const LOGICAL_REQUEST_POLICY = policy('logical-request', 'logical-request', 64 * 1024);

export function withMaxBytes(base: JsonPolicy, maxBytes: number): JsonPolicy {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > base.maxBytes) {
    throw new RangeError('maxBytes must be an integer between 1 and the policy hard cap');
  }
  return Object.freeze({ ...base, maxBytes });
}
