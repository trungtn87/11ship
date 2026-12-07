import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { WALLET_FEE_PARAMETER_KEYS, WalletFeeParameter as WalletParameter, WalletFeeParameterChange as WalletParameterChange, WalletFeeParameterKey as WalletParameterKey, WalletFeeParametersRepository as ShipperWalletParametersRepository } from '../../finance/wallet/wallet-fee-parameters-repository';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { assertParameterAccess, ParameterAccess } from '../system-settings/system-parameter-access';
import { WalletFeeParametersBody as WalletParametersBody } from './admin-shipper-validation';

const OPERATION = 'admin.wallet_fee_parameters.update.v1';
const RESOURCE = 'wallet_fee_parameter';
const HISTORY_LIMIT = 30;
const iso = (ms: number): string => new Date(ms).toISOString();
const groupVersion = (rows: readonly WalletParameter[]): number => rows.reduce((sum, row) => sum + row.version, 0);

/**
 * Cài đặt → Tham số hệ thống → Phí và khuyến mãi ví (Owner decision 2026-12-06): the monthly promotion of the Shipper and of the shop, the platform fee per
 * completed order of a shop (all default 0) and the minimum shop top-up. SYSTEM changes them, any ADMIN reads them (the rule of every system parameter). The values
 * are read from the database on every use: a change applies to the next order or the next month grant and never rewrites what already happened. One transaction:
 * actor locks -> all rows FOR UPDATE -> version check -> writes -> change log -> audit -> outbox. The screen carries one version for the group (the sum of the row
 * versions), so a second session that saved in between is a conflict, never a silent overwrite.
 */
@Injectable()
export class WalletFeeParametersService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly parameters: ShipperWalletParametersRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async read(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#lockActor(context, known, 'read');
      return view(await this.parameters.readAll(context), await this.parameters.recentChanges(context, HISTORY_LIMIT));
    });
  }

  async update(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    body: WalletParametersBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId: OPERATION,
        idempotencyKey,
        logicalRequest: { expected_version: body.expectedVersion, ...body.values, reason: body.reason },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            if (guard.actor_user_id !== known.userId) {
              throw new AppError('ADMIN_SESSION_INVALID');
            }
            await this.#lockActor(context, known, 'write');
            return true;
          },
        },
      },
      async (context) => {
        const locked = await this.#lockActor(context, known, 'write');
        const rows = await this.parameters.lockAll(context);
        if (groupVersion(rows) !== body.expectedVersion) {
          throw new AppError('WALLET_FEE_PARAMETER_VERSION_CONFLICT');
        }
        const wanted: Readonly<Partial<Record<WalletParameterKey, number>>> = body.values;
        const changed: JsonObject[] = [];
        for (const row of rows) {
          // A key the client did not send keeps its current value (the six-key contract of the screen written before the shop withdrawal minimum).
          const next = wanted[row.key] ?? row.valueVnd;
          if (row.valueVnd === next) {
            continue;
          }
          await this.parameters.write(context, row.key, next, known.userId);
          await this.parameters.appendChange(context, {
            changeId: randomUUID(),
            key: row.key,
            oldValue: row.valueVnd,
            newValue: next,
            actorUserId: known.userId,
            requestId: isCanonicalUuid(meta.requestId) ? meta.requestId : undefined,
          });
          await this.audit.append(context, {
            requestId: meta.requestId,
            actorType: locked.checked.membership.adminRole,
            actorId: known.userId,
            action: OPERATION,
            resourceType: RESOURCE,
            resourceId: null,
            outcome: 'SUCCESS',
            metadata: { param_key: row.key, old_value: row.valueVnd, new_value: next, ...(body.reason === null ? {} : { reason: body.reason }) },
          });
          await this.outbox.append(context, {
            eventType: 'wallet.fee_parameter.changed.v1',
            eventSchemaVersion: 1,
            resourceType: RESOURCE,
            resourceId: row.key,
            resourceVersion: row.version + 1,
            payload: { param_key: row.key, old_value: row.valueVnd, new_value: next },
          });
          changed.push({ param_key: row.key, old_value: row.valueVnd, new_value: next });
        }
        const after = await this.parameters.readAll(context);
        const history = await this.parameters.recentChanges(context, HISTORY_LIMIT);
        return { status: 200, replayGuard: { actor_user_id: known.userId }, payload: { ...view(after, history), changed } };
      },
    );
  }

  /** The administration actor under the module's locks, the database clock read after them, then the parameter access rule. */
  async #lockActor(context: TransactionContext, known: SessionLookup, access: ParameterAccess): Promise<LockedActor> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const nowMs = await freshClockMs(context);
    assertParameterAccess(this.actor, locked, nowMs, access);
    return locked;
  }
}

function view(rows: readonly WalletParameter[], history: readonly WalletParameterChange[]): JsonObject {
  const updated = rows.map((row) => row.updatedAtMs);
  const values: JsonObject = {};
  for (const key of WALLET_FEE_PARAMETER_KEYS) {
    values[key] = rows.find((row) => row.key === key)?.valueVnd ?? null;
  }
  return {
    version: groupVersion(rows),
    ...values,
    updated_at: updated.length === 0 ? null : iso(Math.max(...updated)),
    history: history.map((change) => ({ change_id: change.changeId, param_key: change.key, old_value: change.oldValue, new_value: change.newValue, changed_by: change.changedBy, changed_at: iso(change.changedAtMs) })),
  };
}
