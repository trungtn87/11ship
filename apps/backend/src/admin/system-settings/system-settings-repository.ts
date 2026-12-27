import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import {
  SYSTEM_SETTING_DEFAULTS,
  PHONE_VERIFICATION_KEYS,
  SystemSettingKey,
} from './system-settings-constants';

export interface SettingState {
  readonly key: SystemSettingKey;
  readonly value: boolean;
  readonly version: number;
  readonly updatedAtMs: number | null;
  readonly updatedBy: string | null;
}

export interface SettingChange {
  readonly changeId: string;
  readonly key: SystemSettingKey;
  readonly oldValue: boolean;
  readonly newValue: boolean;
  readonly changedBy: string;
  readonly changedAtMs: number;
}

interface RawSetting {
  setting_key: SystemSettingKey;
  bool_value: boolean;
  version: string;
  updated_ms: string;
  updated_by: string;
}

@Injectable()
export class SystemSettingsRepository {
  async readAll(context: TransactionContext, keys: readonly SystemSettingKey[] = PHONE_VERIFICATION_KEYS): Promise<SettingState[]> {
    const result = await context.query<RawSetting>(
      `SELECT setting_key, bool_value, version::text AS version, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms, updated_by::text AS updated_by
         FROM app.system_settings WHERE setting_key = ANY($1::text[])`,
      [[...keys]],
    );
    return withDefaults(result.rows, keys);
  }

  async lockGroup(context: TransactionContext, group: string): Promise<void> {
    await context.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`system_settings.${group}`]);
  }

  async readSharedState(context: TransactionContext, key: SystemSettingKey): Promise<SettingState> {
    const result = await context.query<RawSetting>(
      `SELECT setting_key, bool_value, version::text AS version, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms, updated_by::text AS updated_by
         FROM app.system_settings WHERE setting_key = $1 FOR SHARE`,
      [key],
    );
    return withDefaults(result.rows, [key])[0] as SettingState;
  }

  async lockAll(context: TransactionContext, keys: readonly SystemSettingKey[] = PHONE_VERIFICATION_KEYS): Promise<SettingState[]> {
    const result = await context.query<RawSetting>(
      `SELECT setting_key, bool_value, version::text AS version, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms, updated_by::text AS updated_by
         FROM app.system_settings WHERE setting_key = ANY($1::text[]) ORDER BY setting_key FOR UPDATE`,
      [[...keys]],
    );
    return withDefaults(result.rows, keys);
  }

  async readOne(context: TransactionContext, key: SystemSettingKey): Promise<boolean> {
    const result = await context.query<{ bool_value: boolean }>('SELECT bool_value FROM app.system_settings WHERE setting_key = $1', [key]);
    return result.rows[0]?.bool_value ?? SYSTEM_SETTING_DEFAULTS[key];
  }

  async write(context: TransactionContext, input: { key: SystemSettingKey; value: boolean; actorUserId: string }): Promise<void> {
    await context.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ($1, $2, 1, $3::uuid, date_trunc('milliseconds', clock_timestamp()))
       ON CONFLICT (setting_key) DO UPDATE
         SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1,
             updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [input.key, input.value, input.actorUserId],
    );
  }

  async appendChange(
    context: TransactionContext,
    input: { changeId: string; key: SystemSettingKey; oldValue: boolean; newValue: boolean; actorUserId: string; requestId: string | undefined },
  ): Promise<void> {
    await context.query(
      `INSERT INTO app.system_setting_changes (change_id, setting_key, old_value, new_value, changed_by, changed_at, request_id)
       VALUES ($1::uuid, $2, $3, $4, $5::uuid, date_trunc('milliseconds', clock_timestamp()), $6::uuid)`,
      [input.changeId, input.key, input.oldValue, input.newValue, input.actorUserId, input.requestId ?? null],
    );
  }

  async recentChanges(context: TransactionContext, limit: number, keys: readonly SystemSettingKey[] = PHONE_VERIFICATION_KEYS): Promise<SettingChange[]> {
    const result = await context.query<{
      change_id: string;
      setting_key: SystemSettingKey;
      old_value: boolean;
      new_value: boolean;
      changed_by: string;
      changed_ms: string;
    }>(
      `SELECT change_id::text AS change_id, setting_key, old_value, new_value, changed_by::text AS changed_by,
              (extract(epoch FROM changed_at) * 1000)::bigint::text AS changed_ms
         FROM app.system_setting_changes WHERE setting_key = ANY($2::text[]) ORDER BY changed_at DESC, change_id LIMIT $1::int`,
      [limit, [...keys]],
    );
    return result.rows.map((row) => ({
      changeId: row.change_id,
      key: row.setting_key,
      oldValue: row.old_value,
      newValue: row.new_value,
      changedBy: row.changed_by,
      changedAtMs: Number(row.changed_ms),
    }));
  }
}

function withDefaults(rows: readonly RawSetting[], keys: readonly SystemSettingKey[]): SettingState[] {
  return keys.map((key): SettingState => {
    const row = rows.find((item) => item.setting_key === key);
    return row === undefined
      ? { key, value: SYSTEM_SETTING_DEFAULTS[key], version: 0, updatedAtMs: null, updatedBy: null }
      : { key, value: row.bool_value, version: Number(row.version), updatedAtMs: Number(row.updated_ms), updatedBy: row.updated_by };
  });
}
