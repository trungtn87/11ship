import type { Pool } from 'pg';

const UUID_WHOLE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const ISO_TIME_WHOLE = '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}(:[0-9]{2})?)?$';
const UUID_RE = new RegExp(UUID_WHOLE);
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export const TECHNICAL_COLUMNS = {
  sms_jobs: ['job_id', 'verification_id', 'activation_challenge_id', 'attempt_id', 'claimed_by', 'claimed_at', 'lease_expires_at', 'created_at', 'expires_at', 'finished_at', 'delivered_at', 'payload_iv', 'payload_tag', 'payload_ciphertext', 'crypto_key_id'],
  audit_logs: ['audit_id', 'occurred_at', 'request_id', 'resource_version'],
  outbox_events: ['event_id', 'occurred_at', 'available_at', 'locked_at', 'published_at', 'lock_token', 'resource_version', 'event_schema_version', 'attempt_count'],
} as const;

export const TECHNICAL_ID_COLUMNS = {
  sms_jobs: [],
  audit_logs: ['actor_id', 'resource_id'],
  outbox_events: ['resource_id'],
} as const;

export const TECHNICAL_JSON_KEYS = ['session_id', 'user_id', 'proof_id', 'command_id', 'verification_id', 'job_id', 'driver_id', 'shop_id', 'delivery_id', 'order_id', 'assignment_id', 'request_id'] as const;

export interface ScanRules {
  readonly columns: readonly string[];
  readonly idColumns?: readonly string[];
  readonly jsonKeys?: readonly string[];
}

export async function rowsContainClearOtp(pool: Pool, source: string, sourceParams: readonly unknown[], rules: ScanRules, otp: string): Promise<boolean> {
  const result = await pool.query<{ hit: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM (${source}) t,
              LATERAL jsonb_each(to_jsonb(t) - $2::text[]) c(col, val),
              LATERAL (
                SELECT CASE WHEN jsonb_typeof(c.val) = 'object'
                            THEN (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                                    FROM jsonb_each(c.val) e
                                   WHERE NOT (e.key = ANY($4::text[]) AND jsonb_typeof(e.value) = 'string' AND ((e.value #>> '{}') ~ '${UUID_WHOLE}' OR (e.value #>> '{}') ~ '${ISO_TIME_WHOLE}')))
                            ELSE c.val END AS v
              ) j,
              LATERAL (
                SELECT CASE WHEN jsonb_typeof(j.v) IN ('object', 'array') THEN NULL ELSE j.v #>> '{}' END AS x
                UNION ALL
                SELECT leaf #>> '{}'
                  FROM jsonb_path_query(CASE WHEN jsonb_typeof(j.v) IN ('object', 'array') THEN j.v ELSE '[]'::jsonb END, 'strict $.**') leaf
                 WHERE jsonb_typeof(leaf) NOT IN ('object', 'array')
                UNION ALL
                SELECT kv ->> 'key'
                  FROM jsonb_path_query(CASE WHEN jsonb_typeof(j.v) IN ('object', 'array') THEN j.v ELSE '[]'::jsonb END, 'lax $.** ? (@.type() == "object").keyvalue()') kv
              ) s
        WHERE s.x IS NOT NULL AND position($1::text IN s.x) > 0 AND NOT (c.col = ANY($3::text[]) AND s.x ~ '${UUID_WHOLE}')
     ) AS hit`,
    [otp, [...rules.columns], [...(rules.idColumns ?? [])], [...(rules.jsonKeys ?? [])], ...sourceParams],
  );
  return result.rows[0]?.hit === true;
}

export function tableContainsClearOtp(pool: Pool, table: keyof typeof TECHNICAL_COLUMNS, otp: string): Promise<boolean> {
  return rowsContainClearOtp(pool, `SELECT * FROM app.${table}`, [], { columns: TECHNICAL_COLUMNS[table], idColumns: TECHNICAL_ID_COLUMNS[table], jsonKeys: TECHNICAL_JSON_KEYS }, otp);
}

function valueContains(value: unknown, otp: string): boolean {
  if (typeof value === 'string') {
    return value.includes(otp);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).includes(otp);
  }
  if (Array.isArray(value)) {
    return value.some((item) => valueContains(item, otp));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(([key, item]) => key.includes(otp) || valueContains(item, otp));
  }
  return false;
}

export function logContainsClearOtp(lines: readonly string[], otp: string): boolean {
  return lines.some((line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return line.includes(otp);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return line.includes(otp);
    }
    return Object.entries(parsed as Record<string, unknown>).some(([key, value]) => {
      if (key === 'time' && typeof value === 'string' && ISO_TIME_RE.test(value)) {
        return false;
      }
      if (key === 'request_id' && typeof value === 'string' && UUID_RE.test(value)) {
        return false;
      }
      if ((key === 'status' || key === 'duration_ms' || key === 'port') && typeof value === 'number') {
        return false;
      }
      return key.includes(otp) || valueContains(value, otp);
    });
  });
}
