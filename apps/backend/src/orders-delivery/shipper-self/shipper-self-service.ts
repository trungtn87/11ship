import { WalletReadRepository } from '../../finance/wallet/wallet-read-repository';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { ClientSessionAuthority } from '../../accounts/client-auth/client-session-authority';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { DriverBankRepository } from '../driver/driver-bank-repository';
import { DriverEventRepository } from '../driver/driver-event-repository';
import { DriverPatch, DriverRepository, DriverRow, NOW } from '../driver/driver-repository';
import { holderMatchesName, SHIPPER_BANKS } from '../driver/shipper-banks';
import { ShipperWalletParametersReader } from '../driver/shipper-wallet-parameters';
import { VerificationService } from '../../accounts/auth/verification-service';
import { digestToken } from '../../accounts/auth/tokens';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AcceptingInput, BankFields, BankOtpVerifyInput, BankUpdateInput, ClosureRequestInput, ProfileUpdateInput, VersionOnlyInput } from './shipper-self-validation';
import { ShipperViewBuilder } from '../driver/shipper-view';
import { ShipperLocationReader, shouldShareLocation } from '../delivery/shipper-location';
import { LOCATION_LIVE_SECONDS } from '../delivery/delivery-constants';
import { ShipperSettlementReader } from '../../finance/shipper-settlement/shipper-settlement-reader';

const SCOPE_TYPE = 'user';
const RESOURCE = 'driver';
const EVENT_STATE_CHANGED = 'driver.state_changed.v1';

type Command = 'profile' | 'bank' | 'submit' | 'accepting' | 'closure_request' | 'closure_cancel';
const OPERATION: Readonly<Record<Command, string>> = {
  profile: 'driver.profile.update.v1',
  bank: 'driver.bank.update.v1',
  submit: 'driver.profile.submit.v1',
  accepting: 'driver.accepting.set.v1',
  closure_request: 'driver.closure.request.v1',
  closure_cancel: 'driver.closure.cancel.v1',
};

/** What a command did, for the history, the audit row and the outbox event. */
interface Applied {
  readonly driver: DriverRow;
  /** Short name of the change, e.g. `submitted`. Also the suffix of the history event type. */
  readonly change: string;
  readonly detail?: Readonly<Record<string, string | number | boolean | null>>;
}

/**
 * The Shipper's own M03 commands (profile, bank account, submit for review, accepting switch, closure request). The caller is the
 * authenticated principal only. Each command is ONE transaction opened by the idempotency executor: record -> user row -> CURRENT
 * session row -> driver row FOR UPDATE -> (bank row) -> writes -> history -> audit -> outbox -> the executor's record. The state
 * is decided from the locked rows (never from the client or the UI); a wrong expected_version is VERSION_CONFLICT; a state that does
 * not allow the action is DRIVER_STATE_CONFLICT, so a double submit or two racing commands cannot both succeed.
 */
@Injectable()
export class ShipperSelfService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly drivers: DriverRepository,
    private readonly banks: DriverBankRepository,
    private readonly events: DriverEventRepository,
    private readonly views: ShipperViewBuilder,
    private readonly limits: ShipperWalletParametersReader,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly walletReads: WalletReadRepository,
    private readonly locations: ShipperLocationReader,
    private readonly settlement: ShipperSettlementReader,
    private readonly verification: VerificationService,
  ) {}

  /**
   * The owner's view plus how the switch and the position stand together. `accepting_deliveries` stays the Shipper's INTENT (only the Shipper, a
   * suspension or a closure change it). `presence` says what is true now: the intent is only effective while the latest position is fresh and valid (the
   * threshold M06 uses at offers and at accepting, LOCATION_LIVE_SECONDS: two missed 60-second reports), and the position must be shared while the Shipper
   * wants orders or still has work to finish. Nothing is stored for it, so a stale position pauses taking orders and a fresh one resumes it, but never
   * turns a switch that is off back on.
   */
  async #view(context: TransactionContext, driver: DriverRow): Promise<JsonObject> {
    const view = await this.views.build(context, driver);
    const location = await this.locations.current(context, driver.driverId);
    const locationReady = location !== undefined && location.fresh && location.valid;
    const activeWork = await this.settlement.hasActiveWork(context, driver.driverId);
    const canAccept = (view.readiness as { can_accept?: unknown }).can_accept === true;
    const intent = driver.acceptingDeliveries;
    const pausedReason = !intent || locationReady ? null : location === undefined ? 'LOCATION_MISSING' : 'LOCATION_STALE';
    return {
      ...view,
      presence: {
        intent_online: intent,
        location_ready: locationReady,
        location_fresh_seconds: LOCATION_LIVE_SECONDS,
        can_receive_orders: intent && canAccept && locationReady,
        paused_reason: pausedReason,
        has_active_work: activeWork,
        should_share_location: shouldShareLocation(driver),
      },
    };
  }

  /** GET /v1/driver/me. Reading grants nothing; a user without a Shipper profile reads null. */
  async read(principal: AuthPrincipal): Promise<JsonObject | null> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const driver = await this.drivers.findByUserId(context, actor.userId);
      return driver === undefined ? null : this.#view(context, driver);
    });
  }

  banksList(): JsonObject {
    return { banks: SHIPPER_BANKS.map((bank) => ({ code: bank.code, name: bank.name })) };
  }

  /** The minimum top-up / withdrawal per request, to show as a hint where M04 asks the Shipper for an amount. Not a setting page. */
  async walletLimits(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      await this.authority.lock(context, principal, 'share');
      const limits = await this.limits.limits(context);
      return { topup_min_vnd: limits.topupMinVnd, withdraw_min_vnd: limits.withdrawMinVnd };
    });
  }

  updateProfile(principal: AuthPrincipal, input: ProfileUpdateInput, key: string | readonly string[] | undefined, requestId: string) {
    return this.#command(principal, 'profile', { expected_version: input.expectedVersion, full_name: input.fullName, plate_number: input.plateNumber }, key, requestId, input.expectedVersion, async (context, driver) => {
      if (driver.status === 'CLOSING' || driver.status === 'CLOSED') {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
      const nameChanged = input.fullName !== driver.fullName;
      const plateChanged = input.plateNumber !== driver.plateNumber;
      if (nameChanged && !(driver.status === 'ACTIVE' || (driver.status === 'PENDING' && (driver.reviewState === 'DRAFT' || driver.reviewState === 'REJECTED')))) {
        // An ACTIVE Shipper can correct a mistyped name (the verified bank account is reset below; a withdrawal already made keeps its own snapshot).
        // The name is not edited while suspended, under review, closing or closed.
        throw new AppError('DRIVER_PROFILE_LOCKED');
      }
      if (!nameChanged && !plateChanged) {
        return undefined;
      }
      const updated = await this.#write(context, driver, { ...(nameChanged ? { fullName: input.fullName } : {}), ...(plateChanged ? { plateNumber: input.plateNumber } : {}) });
      if (nameChanged && (await this.banks.find(context, driver.driverId)) !== undefined) {
        // The name the account was checked against is gone: the account must be checked again.
        await this.banks.resetToUnverified(context, driver.driverId);
      }
      return { driver: updated, change: 'profile_updated', detail: { name_changed: nameChanged, plate_changed: plateChanged } };
    });
  }

  /** POST /v1/driver/me/bank/otp: the code goes to the phone of the signed-in account only, bound to the bank content sent here. */
  async requestBankOtp(principal: AuthPrincipal, input: BankFields, clientIp: string): Promise<JsonObject> {
    await this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const driver = await this.drivers.findByUserId(context, actor.userId);
      if (driver === undefined) {
        throw new AppError('DRIVER_NOT_FOUND');
      }
      if (driver.status === 'CLOSED') {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
    });
    const sent = await this.verification.requestBankOtp(
      principal.phoneNormalized,
      clientIp,
      this.verification.bankBindingDigest(input.bank.code, input.accountNumber, input.accountHolder),
    );
    return {
      verification_id: sent.verification_id,
      expires_in_seconds: sent.expires_in_seconds,
      resend_after_seconds: sent.resend_after_seconds,
      ...(sent.delivery_status === undefined ? {} : { delivery_status: sent.delivery_status }),
    };
  }

  /** POST /v1/driver/me/bank/otp/verify: checks the code of this phone's bank challenge and returns the one-time proof PUT /me/bank spends. */
  async verifyBankOtp(principal: AuthPrincipal, input: BankOtpVerifyInput, requestId: string): Promise<JsonObject> {
    const proof = await this.verification.verifyBankOtp(principal.phoneNormalized, input.verificationId, input.otp, requestId);
    return { verification_token: proof.verification_token, purpose: proof.purpose, expires_in_seconds: proof.expires_in_seconds };
  }

  saveBank(principal: AuthPrincipal, input: BankUpdateInput, key: string | readonly string[] | undefined, requestId: string) {
    const bindingDigest = this.verification.bankBindingDigest(input.bank.code, input.accountNumber, input.accountHolder);
    return this.#command(
      principal,
      'bank',
      {
        expected_version: input.expectedVersion,
        bank_code: input.bank.code,
        account_number: input.accountNumber,
        account_holder: input.accountHolder,
        // The proof is logged only as its digest, never as the token.
        verification_digest: digestToken(input.verificationToken),
      },
      key,
      requestId,
      input.expectedVersion,
      async (context, driver) => {
        if (driver.status === 'CLOSED') {
          throw new AppError('DRIVER_STATE_CONFLICT');
        }
        if ((await this.walletReads.openWithdrawalCountOfDriver(context, driver.driverId)) > 0) throw new AppError('DRIVER_WALLET_NOT_SETTLED');
        // The code is spent here, in this transaction: this phone, a fresh and unused proof, and exactly this bank content. Anything else
        // (missing, wrong, reused, expired, or content changed after the code) stops the save and nothing is written.
        await this.verification.spendBankProof(context, input.verificationToken, principal.phoneNormalized, bindingDigest);
        const current = await this.banks.find(context, driver.driverId);
        // The holder decides only whether the code proves the account: a holder equal to the profile name is VERIFIED now. Any other holder is
        // saved as UNVERIFIED and waits for an Administrator; that is not an error, and it cannot withdraw until verified.
        const autoVerified = holderMatchesName(driver.fullName, input.accountHolder);
        const sameDetails =
          current !== undefined &&
          current.bankCode === input.bank.code &&
          current.accountNumber === input.accountNumber &&
          current.accountHolder === input.accountHolder;
        // Same details already VERIFIED (a replay or a repeat): nothing changes, verified_at stays. Same details not verified and not
        // matching the name: still waiting for an Administrator. Same details not verified but matching the name: the fresh code verifies them now.
        if (sameDetails && (current.verificationState === 'VERIFIED' || !autoVerified)) {
          return undefined;
        }
        if (!sameDetails) {
          await this.banks.upsertUnverified(context, driver.driverId, {
            bankCode: input.bank.code,
            bankName: input.bank.name,
            accountNumber: input.accountNumber,
            accountHolder: input.accountHolder,
          });
        }
        if (autoVerified) {
          await this.banks.markVerified(context, driver.driverId, principal.userId);
        }
        // A new or changed account is not verified, so the Shipper stops taking new orders until it is (orders already taken stay).
        const stopAccepting = false;
        const updated = await this.#write(context, driver, stopAccepting ? { acceptingDeliveries: false } : {});
        return {
          driver: updated,
          change: 'bank_changed',
          detail: { bank_code: input.bank.code, was_verified: current?.verificationState === 'VERIFIED', auto_verified: autoVerified, accepting_stopped: stopAccepting },
        };
      },
    );
  }

  submit(principal: AuthPrincipal, input: VersionOnlyInput, key: string | readonly string[] | undefined, requestId: string) {
    return this.#command(principal, 'submit', { expected_version: input.expectedVersion }, key, requestId, input.expectedVersion, async (context, driver) => {
      if (driver.status !== 'PENDING' || (driver.reviewState !== 'DRAFT' && driver.reviewState !== 'REJECTED')) {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
      // A bank account must be on file; whose name it carries is for the Administrator to decide (no name check here).
      const bank = await this.banks.find(context, driver.driverId);
      if (bank === undefined) {
        throw new AppError('DRIVER_PROFILE_INCOMPLETE');
      }
      const resubmission = driver.reviewState === 'REJECTED';
      const updated = await this.#write(context, driver, { reviewState: 'SUBMITTED', submittedAt: NOW, rejectionReason: null });
      return { driver: updated, change: 'submitted', detail: { resubmission } };
    });
  }

  setAccepting(principal: AuthPrincipal, input: AcceptingInput, key: string | readonly string[] | undefined, requestId: string) {
    return this.#command(principal, 'accepting', { expected_version: input.expectedVersion, accepting: input.accepting }, key, requestId, input.expectedVersion, async (context, driver) => {
      if (driver.acceptingDeliveries === input.accepting) {
        return undefined;
      }
      if (input.accepting) {
        // Every condition is decided here, under the locks, whatever the app showed.
        if (driver.status !== 'ACTIVE') {
          throw new AppError('DRIVER_NOT_ACTIVE');
        }
        const bank = await this.banks.find(context, driver.driverId);
        if (!(await this.views.readiness(context, driver, bank)).walletReady) {
          throw new AppError('DRIVER_WALLET_NOT_READY');
        }
        // Switching on shares the position first: the app sends a fresh one and only then asks. A switch that could take orders without a current
        // position would be exactly the state this command exists to prevent.
        const location = await this.locations.current(context, driver.driverId);
        if (location === undefined || !location.fresh || !location.valid) {
          throw new AppError('DRIVER_LOCATION_NOT_READY');
        }
      }
      // Switching off stops NEW orders at once and needs nothing else: it never refuses because of work in progress, and orders already taken are not
      // cancelled or moved (closing the ACCOUNT is the separate closure request).
      const updated = await this.#write(context, driver, { acceptingDeliveries: input.accepting });
      return { driver: updated, change: input.accepting ? 'accepting_on' : 'accepting_off' };
    });
  }

  requestClosure(principal: AuthPrincipal, input: ClosureRequestInput, key: string | readonly string[] | undefined, requestId: string) {
    return this.#command(principal, 'closure_request', { expected_version: input.expectedVersion, note: input.note }, key, requestId, input.expectedVersion, async (context, driver) => {
      // A SUSPENDED Shipper may close and take the balance back WITHOUT being unlocked (Owner lock 2026-10-28). The suspension reason and time stay as they
      // are (drivers_suspension_reason_ck allows them while status_before_closing = 'SUSPENDED') and the status returns with them on cancel or rejection.
      if (driver.status !== 'ACTIVE' && driver.status !== 'SUSPENDED') {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
      // New orders stop at once; orders in progress are finished (nothing is cancelled); the wallet is untouched.
      const updated = await this.#write(context, driver, {
        status: 'CLOSING',
        acceptingDeliveries: false,
        statusBeforeClosing: driver.status,
        closureRequestedAt: NOW,
        closureNote: input.note,
      });
      return { driver: updated, change: 'closure_requested', detail: { accepting_stopped: driver.acceptingDeliveries, from_status: driver.status } };
    });
  }

  cancelClosure(principal: AuthPrincipal, input: VersionOnlyInput, key: string | readonly string[] | undefined, requestId: string) {
    return this.#command(principal, 'closure_cancel', { expected_version: input.expectedVersion }, key, requestId, input.expectedVersion, async (context, driver) => {
      if (driver.status !== 'CLOSING' || driver.statusBeforeClosing === null) {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
      if ((await this.walletReads.openWithdrawalCountOfDriver(context, driver.driverId)) > 0) throw new AppError('DRIVER_WALLET_NOT_SETTLED');
      // Back to the status it came from with the switch off (a SUSPENDED Shipper is still SUSPENDED, same reason and time): receiving is turned on on purpose.
      const updated = await this.#write(context, driver, { status: driver.statusBeforeClosing, statusBeforeClosing: null, closureRequestedAt: null, closureNote: null });
      return { driver: updated, change: 'closure_cancelled' };
    });
  }

  async #write(context: TransactionContext, driver: DriverRow, patch: DriverPatch): Promise<DriverRow> {
    const updated = await this.drivers.update(context, driver.driverId, driver.version, patch);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }
    return updated;
  }

  /** The common shell of a command: executor, locks, version check, the change, then history + audit + outbox + the view. */
  async #command(
    principal: AuthPrincipal,
    command: Command,
    logicalRequest: JsonObject,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    expectedVersion: number,
    apply: (context: TransactionContext, driver: DriverRow) => Promise<Applied | undefined>,
  ): Promise<JsonObject> {
    const outcome = await this.executor.execute(
      {
        scopeType: SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: OPERATION[command],
        idempotencyKey,
        logicalRequest,
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
              throw new TechnicalError('internal', 'Invalid replay guard');
            }
            await this.authority.lock(context, principal, 'update');
            return true;
          },
        },
      },
      async (context) => {
        const actor = await this.authority.lock(context, principal, 'update');
        const driver = await this.drivers.lockByUserId(context, actor.userId);
        if (driver === undefined) {
          throw new AppError('DRIVER_NOT_FOUND');
        }
        if (driver.version !== expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        const applied = await apply(context, driver);
        if (applied === undefined) {
          // Nothing to change (the same data, the switch already in that position): the same answer, no new version, no history.
          return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.#view(context, driver) };
        }
        const after = applied.driver;
        await this.events.append(context, {
          driverId: after.driverId,
          eventType: `driver.${applied.change}`,
          fromStatus: driver.status,
          toStatus: after.status,
          fromReviewState: driver.reviewState,
          toReviewState: after.reviewState,
          actorType: 'DRIVER',
          actorId: actor.userId,
          ...(applied.detail === undefined ? {} : { detail: applied.detail }),
        });
        await this.audit.append(context, {
          requestId,
          actorType: 'USER',
          actorId: actor.userId,
          action: OPERATION[command],
          resourceType: RESOURCE,
          resourceId: after.driverId,
          resourceVersion: after.version,
          outcome: 'SUCCESS',
          metadata: { change: applied.change, from_status: driver.status, to_status: after.status, from_review_state: driver.reviewState, to_review_state: after.reviewState, ...applied.detail },
        });
        await this.outbox.append(context, {
          eventType: EVENT_STATE_CHANGED,
          eventSchemaVersion: 1,
          resourceType: RESOURCE,
          resourceId: after.driverId,
          resourceVersion: after.version,
          payload: { driver_id: after.driverId, change: applied.change, status: after.status, review_state: after.reviewState, accepting_deliveries: after.acceptingDeliveries, version: after.version },
        });
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.#view(context, after) };
      },
    );
    return outcome.payload as JsonObject;
  }
}

