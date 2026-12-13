import { TechnicalError } from '../common/app-errors';
import {
  ACTOR_TYPE_MAX_LENGTH,
  ACTOR_TYPE_PATTERN,
  CODE_MAX_LENGTH,
  CODE_PATTERN,
  DOTTED_NAME_MAX_LENGTH,
  DOTTED_NAME_PATTERN,
  isCanonicalUuid,
  isResourceVersion,
  matches,
  RESOURCE_TYPE_MAX_LENGTH,
  RESOURCE_TYPE_PATTERN,
  SAFE_ID_MAX_LENGTH,
  SAFE_ID_PATTERN,
} from '../shared/identifiers';
import { AUDIT_METADATA_POLICY } from '../shared/json/json-policy';
import { isJsonObjectShape, JsonObject } from '../shared/json/json-object';
import { validateJson } from '../shared/json/safe-json';

export type AuditOutcome = 'SUCCESS' | 'DENIED' | 'FAILURE';

export const AUDIT_OUTCOMES: readonly AuditOutcome[] = Object.freeze(['SUCCESS', 'DENIED', 'FAILURE']);

export interface AuditEntry {
  readonly requestId: string;
  readonly actorType: string;
  readonly actorId?: string | null;
  readonly action: string;
  readonly resourceType?: string | null;
  readonly resourceId?: string | null;
  readonly resourceVersion?: number | null;
  readonly outcome: AuditOutcome;
  readonly reasonCode?: string | null;
  readonly metadata?: JsonObject;
}

export interface StandaloneAuditEntry extends Omit<AuditEntry, 'outcome' | 'reasonCode'> {
  readonly outcome: 'DENIED' | 'FAILURE';
  readonly reasonCode: string;
}

export type AuditEntryField =
  | 'entry'
  | 'unknown_field'
  | 'request_id'
  | 'actor_type'
  | 'actor_id'
  | 'action'
  | 'resource_type'
  | 'resource_id'
  | 'resource_version'
  | 'resource_shape'
  | 'outcome'
  | 'reason_code'
  | 'metadata';

export class AuditEntryError extends TechnicalError {
  readonly field: AuditEntryField;

  constructor(field: AuditEntryField) {
    super('internal', `Invalid audit entry (${field})`);
    this.name = 'AuditEntryError';
    this.field = field;
  }
}

export interface PreparedAuditEntry {
  readonly requestId: string;
  readonly actorType: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly resourceType: string | null;
  readonly resourceId: string | null;
  readonly resourceVersion: number | null;
  readonly outcome: AuditOutcome;
  readonly reasonCode: string | null;
  readonly metadataJson: string;
}

const ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  'requestId',
  'actorType',
  'actorId',
  'action',
  'resourceType',
  'resourceId',
  'resourceVersion',
  'outcome',
  'reasonCode',
  'metadata',
]);

function absent(value: unknown): value is null | undefined {
  return value === undefined || value === null;
}

export function prepareAuditEntry(entry: AuditEntry): PreparedAuditEntry {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new AuditEntryError('entry');
  }
  for (const key of Object.keys(entry)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw new AuditEntryError('unknown_field');
    }
  }

  if (!isCanonicalUuid(entry.requestId)) {
    throw new AuditEntryError('request_id');
  }
  if (!matches(entry.actorType, ACTOR_TYPE_PATTERN, ACTOR_TYPE_MAX_LENGTH)) {
    throw new AuditEntryError('actor_type');
  }
  if (!absent(entry.actorId) && !matches(entry.actorId, SAFE_ID_PATTERN, SAFE_ID_MAX_LENGTH)) {
    throw new AuditEntryError('actor_id');
  }
  if (!matches(entry.action, DOTTED_NAME_PATTERN, DOTTED_NAME_MAX_LENGTH)) {
    throw new AuditEntryError('action');
  }

  if (!absent(entry.resourceType) && !matches(entry.resourceType, RESOURCE_TYPE_PATTERN, RESOURCE_TYPE_MAX_LENGTH)) {
    throw new AuditEntryError('resource_type');
  }
  if (!absent(entry.resourceId) && !matches(entry.resourceId, SAFE_ID_PATTERN, SAFE_ID_MAX_LENGTH)) {
    throw new AuditEntryError('resource_id');
  }
  if (!absent(entry.resourceVersion) && !isResourceVersion(entry.resourceVersion)) {
    throw new AuditEntryError('resource_version');
  }
  if (
    (absent(entry.resourceType) && (!absent(entry.resourceId) || !absent(entry.resourceVersion))) ||
    (!absent(entry.resourceVersion) && absent(entry.resourceId))
  ) {
    throw new AuditEntryError('resource_shape');
  }

  if (!AUDIT_OUTCOMES.includes(entry.outcome)) {
    throw new AuditEntryError('outcome');
  }
  if (!absent(entry.reasonCode) && !matches(entry.reasonCode, CODE_PATTERN, CODE_MAX_LENGTH)) {
    throw new AuditEntryError('reason_code');
  }
  if (entry.outcome !== 'SUCCESS' && absent(entry.reasonCode)) {
    throw new AuditEntryError('reason_code');
  }

  const metadata = entry.metadata === undefined ? {} : entry.metadata;
  if (!isJsonObjectShape(metadata)) {
    throw new AuditEntryError('metadata');
  }
  const { canonical } = validateJson(metadata, AUDIT_METADATA_POLICY);

  return {
    requestId: entry.requestId,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    resourceType: entry.resourceType ?? null,
    resourceId: entry.resourceId ?? null,
    resourceVersion: entry.resourceVersion ?? null,
    outcome: entry.outcome,
    reasonCode: entry.reasonCode ?? null,
    metadataJson: canonical,
  };
}
