import { MarketFulfillment } from '../../orders-delivery/market/market-fulfillment';
import { requireMarketStorage } from '../../platform/database/market-storage';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, EinvoiceNotReadyError } from '../../platform/common/app-errors';
import { EinvoiceCheckReport, EinvoiceConnectionCheck } from '../../integrations/einvoice/einvoice-connection-check';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  EINVOICE_ENABLED,
  EINVOICE_KEYS,
  EINVOICE_SETTING_ACTION,
  EINVOICE_SETTINGS_GROUP,
  MENU_MODERATION_ENABLED,
  MENU_MODERATION_KEYS,
  MENU_MODERATION_SETTING_ACTION,
  MENU_MODERATION_SETTINGS_GROUP,
  OTP_PASSWORD_RESET_ENABLED,
  OTP_REGISTRATION_ENABLED,
  PHONE_VERIFICATION_KEYS,
  PHONE_VERIFICATION_SETTINGS_GROUP,
  MARKET_ENABLED,
  MARKET_MODERATION_ENABLED,
  MARKET_KEYS,
  MARKET_SETTING_ACTION,
  MARKET_SETTINGS_GROUP,
  RANKING_ENABLED,
  RANKING_KEYS,
  RANKING_SETTING_ACTION,
  RANKING_SETTINGS_GROUP,
  REMEMBER_PHONE_ENABLED,
  REMEMBER_PHONE_KEYS,
  REMEMBER_PHONE_SETTING_ACTION,
  REMEMBER_PHONE_SETTINGS_GROUP,
  SYSTEM_SETTING_AUDIT_ACTION,
  SYSTEM_SETTING_HISTORY_LIMIT,
  SYSTEM_SETTING_OPERATION_ID,
  SYSTEM_SETTING_RESOURCE,
  SystemSettingKey,
  ZALO_ORDERING_ENABLED,
  ZALO_ORDERING_KEYS,
  ZALO_ORDERING_SETTING_ACTION,
  ZALO_ORDERING_SETTINGS_GROUP,
} from './system-settings-constants';
import { SettingState, SystemSettingsRepository } from './system-settings-repository';
import { EinvoiceSettingBody, MenuModerationSettingBody, PhoneVerificationBody, parseMarketReview, MarketSettingBody, RankingSettingBody, RememberPhoneSettingBody, ZaloOrderingSettingBody } from './system-settings-validation';

const iso = (ms: number): string => new Date(ms).toISOString();

interface SettingsChange {
  readonly group: string;
  readonly operationId: string;
  readonly action: string;
  readonly keys: readonly SystemSettingKey[];
  readonly expectedVersion: number;
  readonly wanted: Readonly<Partial<Record<SystemSettingKey, boolean>>>;
  readonly reason: string | null;
  readonly payload: (context: TransactionContext) => Promise<JsonObject>;
  readonly gateWhenTurningOn?: { readonly key: SystemSettingKey; readonly check: () => Promise<void> };
}

@Injectable()
export class SystemSettingsService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly settings: SystemSettingsRepository,
    private readonly market: MarketFulfillment,
    private readonly audit: AuditWriter,
    private readonly einvoice: EinvoiceConnectionCheck,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async readPhoneVerification(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
      const nowMs = await freshClockMs(context);
      this.actor.assertLive(locked, nowMs);
      const states = await this.settings.readAll(context);
      const history = await this.settings.recentChanges(context, SYSTEM_SETTING_HISTORY_LIMIT);
      return view(states, history);
    });
  }

  updatePhoneVerification(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: PhoneVerificationBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: PHONE_VERIFICATION_SETTINGS_GROUP,
      operationId: SYSTEM_SETTING_OPERATION_ID,
      action: SYSTEM_SETTING_AUDIT_ACTION,
      keys: PHONE_VERIFICATION_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: {
        [OTP_REGISTRATION_ENABLED]: body.otpRegistrationEnabled,
        [OTP_PASSWORD_RESET_ENABLED]: body.otpPasswordResetEnabled,
      },
      reason: body.reason,
      payload: async (context) => view(await this.settings.readAll(context), await this.settings.recentChanges(context, SYSTEM_SETTING_HISTORY_LIMIT)),
    });
  }

  async marketImage(sessionToken: string | undefined, id: string) {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await this.#lockSystem(context, known);
      await requireMarketStorage(context);
      const result = await context.query<{ image: Buffer }>(
        `SELECT image FROM app.market_listings WHERE id=$1 AND state NOT IN ('blocked','erased')
          AND (state='pending' OR EXISTS (SELECT 1 FROM app.market_marks WHERE listing_id=$1 AND report='review'))`, [id]);
      if (!result.rows[0]) throw new AppError('MARKET_UNAVAILABLE');
      return result.rows[0].image;
    });
  }

  async marketReports(sessionToken: string | undefined) {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await this.#lockSystem(context, known);
      await requireMarketStorage(context);
      const result = await context.query(
        `SELECT l.id,l.title,l.description,l.price,l.unit,l.seller_name,l.version,l.area,l.state, count(m.user_id)::int AS reports
         FROM app.market_catalog l LEFT JOIN app.market_marks m ON l.id=m.listing_id AND m.report='review'
         WHERE l.state NOT IN ('blocked','erased') AND (l.state='pending' OR m.user_id IS NOT NULL)
         GROUP BY l.id,l.title,l.description,l.price,l.unit,l.seller_name,l.version,l.area,l.state,l.created_at
         ORDER BY count(m.user_id) DESC,l.created_at,l.id LIMIT 50`,
      );
      return { items: result.rows };
    });
  }

  async reviewMarket(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: ReturnType<typeof parseMarketReview>,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    const action = 'admin.market_review.decide.v1';
    return this.executor.execute({
      scopeType: PROVISIONING_SCOPE_TYPE, scopeId: known.userId, operationId: action, idempotencyKey, logicalRequest: body,
      replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, known) },
    }, async (context) => {
      const locked = await this.#lockSystem(context, known);
      await requireMarketStorage(context);
      const result = await context.query(
        `UPDATE app.market_listings SET state=CASE WHEN $3 THEN 'blocked' WHEN state='pending' THEN 'active' ELSE state END, version=version+1
         WHERE id=$1 AND version=$2 AND state NOT IN ('blocked','erased') AND (state='pending' OR EXISTS (
           SELECT 1 FROM app.market_marks WHERE listing_id=$1 AND report='review'))`, [body.id, body.version, body.block]);
      if (!result.rowCount) throw new AppError('VERSION_CONFLICT');
      if (body.block) await this.market.block(context, body.id, requestId);
      await context.query("UPDATE app.market_marks SET report='reviewed' WHERE listing_id=$1 AND report='review'", [body.id]);
      await this.audit.append(context, {
        requestId, actorType: locked.checked.membership.adminRole, actorId: known.userId, action,
        resourceType: 'market_listing', resourceId: body.id, outcome: 'SUCCESS', metadata: { reason: body.reason, blocked: body.block },
      });
      return { status: 200, replayGuard: { actor_user_id: known.userId }, payload: { id: body.id, blocked: body.block } };
    });
  }

  updateMarket(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: MarketSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: MARKET_SETTINGS_GROUP,
      operationId: MARKET_SETTING_ACTION,
      action: MARKET_SETTING_ACTION,
      keys: MARKET_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [MARKET_ENABLED]: body.marketEnabled,
        ...(body.marketModerationEnabled === undefined ? {} : { [MARKET_MODERATION_ENABLED]: body.marketModerationEnabled }) },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, MARKET_KEYS);
        return { version: groupVersion(states), market_enabled: states[0]?.value ?? false, market_moderation_enabled: states[1]?.value ?? false };
      },
    });
  }

  updateRanking(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: RankingSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: RANKING_SETTINGS_GROUP,
      operationId: RANKING_SETTING_ACTION,
      action: RANKING_SETTING_ACTION,
      keys: RANKING_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [RANKING_ENABLED]: body.rankingEnabled },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, RANKING_KEYS);
        return { version: groupVersion(states), ranking_enabled: states[0]?.value ?? false };
      },
    });
  }

  updateMenuModeration(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: MenuModerationSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: MENU_MODERATION_SETTINGS_GROUP,
      operationId: MENU_MODERATION_SETTING_ACTION,
      action: MENU_MODERATION_SETTING_ACTION,
      keys: MENU_MODERATION_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [MENU_MODERATION_ENABLED]: body.menuModerationEnabled },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, MENU_MODERATION_KEYS);
        return { version: groupVersion(states), menu_moderation_enabled: states[0]?.value ?? false };
      },
    });
  }

  updateZaloOrdering(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: ZaloOrderingSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: ZALO_ORDERING_SETTINGS_GROUP,
      operationId: ZALO_ORDERING_SETTING_ACTION,
      action: ZALO_ORDERING_SETTING_ACTION,
      keys: ZALO_ORDERING_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [ZALO_ORDERING_ENABLED]: body.zaloOrderingEnabled },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, ZALO_ORDERING_KEYS);
        return { version: groupVersion(states), zalo_ordering_enabled: states[0]?.value ?? false };
      },
    });
  }

  updateEinvoice(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: EinvoiceSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: EINVOICE_SETTINGS_GROUP,
      operationId: EINVOICE_SETTING_ACTION,
      action: EINVOICE_SETTING_ACTION,
      keys: EINVOICE_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [EINVOICE_ENABLED]: body.einvoiceEnabled },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, EINVOICE_KEYS);
        return { version: groupVersion(states), einvoice_enabled: states[0]?.value ?? false };
      },
      gateWhenTurningOn: { key: EINVOICE_ENABLED, check: () => this.#requireEinvoiceReady() },
    });
  }

  async checkEinvoice(sessionToken: string | undefined, csrfHeader: unknown): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    await this.transactions.withTransaction((context) => this.#lockSystem(context, known));
    return reportView(await this.einvoice.check());
  }

  async #requireEinvoiceReady(): Promise<void> {
    const report = await this.einvoice.check();
    if (!report.ok) {
      throw new EinvoiceNotReadyError(report.reason ?? 'UNKNOWN');
    }
  }

  updateRememberPhone(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: RememberPhoneSettingBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    return this.#update(sessionToken, csrfHeader, idempotencyKey, meta, {
      group: REMEMBER_PHONE_SETTINGS_GROUP,
      operationId: REMEMBER_PHONE_SETTING_ACTION,
      action: REMEMBER_PHONE_SETTING_ACTION,
      keys: REMEMBER_PHONE_KEYS,
      expectedVersion: body.expectedVersion,
      wanted: { [REMEMBER_PHONE_ENABLED]: body.rememberPhoneEnabled },
      reason: body.reason,
      payload: async (context) => {
        const states = await this.settings.readAll(context, REMEMBER_PHONE_KEYS);
        return { version: groupVersion(states), remember_phone_enabled: states[0]?.value ?? false };
      },
    });
  }

  async #update(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
    change: SettingsChange,
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    const gate = change.gateWhenTurningOn;
    let gateRan = false;
    if (gate !== undefined && change.wanted[gate.key] === true) {
      const wasOn = await this.transactions.withTransaction(async (context) => {
        await this.#lockSystem(context, known);
        return (await this.settings.readAll(context, [gate.key]))[0]?.value === true;
      });
      if (!wasOn) {
        await gate.check();
        gateRan = true;
      }
    }
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId: change.operationId,
        idempotencyKey,
        logicalRequest: { expected_version: change.expectedVersion, ...change.wanted, reason: change.reason },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, known) },
      },
      async (context) => {
        const locked = await this.#lockSystem(context, known);
        await this.settings.lockGroup(context, change.group);
        const states = await this.settings.lockAll(context, change.keys);
        if (groupVersion(states) !== change.expectedVersion) {
          throw new AppError('SYSTEM_SETTING_VERSION_CONFLICT');
        }
        if (gate !== undefined && !gateRan && change.wanted[gate.key] === true && states.some((state) => state.key === gate.key && !state.value)) {
          throw new AppError('SYSTEM_SETTING_VERSION_CONFLICT');
        }
        const changed: JsonObject[] = [];
        for (const state of states) {
          const next = change.wanted[state.key];
          if (next === undefined || state.value === next) {
            continue;
          }
          if ((state.key === MARKET_ENABLED || state.key === MARKET_MODERATION_ENABLED) && next) await requireMarketStorage(context);
          await this.settings.write(context, { key: state.key, value: next, actorUserId: known.userId });
          await this.settings.appendChange(context, {
            changeId: randomUUID(),
            key: state.key,
            oldValue: state.value,
            newValue: next,
            actorUserId: known.userId,
            requestId: isCanonicalUuid(meta.requestId) ? meta.requestId : undefined,
          });
          await this.audit.append(context, {
            requestId: meta.requestId,
            actorType: locked.checked.membership.adminRole,
            actorId: known.userId,
            action: change.action,
            resourceType: SYSTEM_SETTING_RESOURCE,
            resourceId: null,
            outcome: 'SUCCESS',
            metadata: { setting_key: state.key, old_value: state.value, new_value: next, ...(change.reason === null ? {} : { reason: change.reason }) },
          });
          changed.push({ setting_key: state.key, old_value: state.value, new_value: next });
        }
        return {
          status: 200,
          replayGuard: { actor_user_id: known.userId },
          payload: { ...(await change.payload(context)), changed },
        };
      },
    );
  }

  async #lockSystem(context: TransactionContext, known: SessionLookup): Promise<LockedActor> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const nowMs = await freshClockMs(context);
    this.actor.assertLive(locked, nowMs);
    return locked;
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, known: SessionLookup): Promise<true> {
    if (guard.actor_user_id !== known.userId) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    await this.#lockSystem(context, known);
    return true;
  }
}

function reportView(report: EinvoiceCheckReport): JsonObject {
  return {
    ok: report.ok,
    reason: report.reason,
    environment: report.environment,
    account_active: report.accountActive,
    tax_authority_approved_date: report.taxApprovedDate,
    invoice_series: report.invoiceSeries,
    quota_remaining: report.quotaRemaining,
  };
}

function groupVersion(states: readonly SettingState[]): number {
  return states.reduce((sum, state) => sum + state.version, 0);
}

function view(states: readonly SettingState[], history: readonly { key: SystemSettingKey; oldValue: boolean; newValue: boolean; changedBy: string; changedAtMs: number; changeId: string }[]): JsonObject {
  const byKey = new Map(states.map((state) => [state.key, state]));
  const updated = states.map((state) => state.updatedAtMs).filter((ms): ms is number => ms !== null);
  return {
    version: groupVersion(states),
    otp_registration_enabled: byKey.get(OTP_REGISTRATION_ENABLED)?.value ?? true,
    otp_password_reset_enabled: byKey.get(OTP_PASSWORD_RESET_ENABLED)?.value ?? true,
    updated_at: updated.length === 0 ? null : iso(Math.max(...updated)),
    history: history.map((change) => ({
      change_id: change.changeId,
      setting_key: change.key,
      old_value: change.oldValue,
      new_value: change.newValue,
      changed_by: change.changedBy,
      changed_at: iso(change.changedAtMs),
    })),
  };
}
