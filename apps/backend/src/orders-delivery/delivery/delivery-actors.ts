import { Injectable } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../../accounts/auth/auth-constants';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionActor, SessionAuthorizationParticipant } from '../../accounts/auth/session-authorization-participant';
import { UserRepository } from '../../accounts/auth/user-repository';
import { ClientActor, ClientSessionAuthority } from '../../accounts/client-auth/client-session-authority';
import { AppError } from '../../platform/common/app-errors';
import { DriverRepository, DriverRow } from '../driver/driver-repository';
import { ShopRepository, ShopRow } from '../../merchants/shop/shop-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface ShopCaller {
  readonly actor: SessionActor;
  readonly shop: ShopRow;
}

export interface ShipperCaller {
  readonly actor: ClientActor;
  readonly driver: DriverRow;
}

@Injectable()
export class DeliveryActors {
  constructor(
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly shops: ShopRepository,
    private readonly drivers: DriverRepository,
  ) {}

  async assertNewWorkAllowed(context: TransactionContext, userId: string): Promise<void> {
    await this.sessionAuth.assertNewWorkAllowed(context, userId);
  }

  async customer(context: TransactionContext, principal: AuthPrincipal, mode: 'update' | 'share'): Promise<ClientActor> {
    const actor = await this.authority.lock(context, principal, mode);
    if (actor.app !== 'FOOD' || !(await this.users.hasRole(context, actor.userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return actor;
  }

  async shopWriter(context: TransactionContext, principal: AuthPrincipal): Promise<ShopCaller> {
    const actor = { userId: principal.userId, sessionId: principal.sessionId };
    await this.sessionAuth.lockAuthorizedShopActor(context, actor);
    const shop = await this.shops.lockOwnedShop(context, actor.userId);
    if (shop === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    return { actor, shop };
  }

  async shopReader(context: TransactionContext, principal: AuthPrincipal): Promise<ShopCaller> {
    const actor = { userId: principal.userId, sessionId: principal.sessionId };
    await this.sessionAuth.lockAuthorizedShopActorShared(context, actor);
    const shop = await this.shops.findOwnedShop(context, actor.userId);
    if (shop === undefined) {
      throw new AppError('SHOP_NOT_FOUND');
    }
    return { actor, shop };
  }

  async shipperWriter(context: TransactionContext, principal: AuthPrincipal, options: { readonly acceptNew: boolean }): Promise<ShipperCaller> {
    const actor = await this.authority.lock(context, principal, 'update');
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.lockByUserId(context, actor.userId);
    return { actor, driver: this.#usable(driver, options.acceptNew) };
  }

  async shipperReader(context: TransactionContext, principal: AuthPrincipal): Promise<ShipperCaller> {
    const actor = await this.authority.lock(context, principal, 'share');
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.findByUserId(context, actor.userId);
    return { actor, driver: this.#usable(driver, false) };
  }

  async shipperHolderReader(context: TransactionContext, principal: AuthPrincipal): Promise<ShipperCaller> {
    const actor = await this.authority.lock(context, principal, 'share');
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.findByUserId(context, actor.userId);
    return { actor, driver: driver?.status === 'SUSPENDED' ? driver : this.#usable(driver, false) };
  }

  async shipperHolderWriter(context: TransactionContext, principal: AuthPrincipal): Promise<ShipperCaller> {
    const actor = await this.authority.lock(context, principal, 'update');
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.lockByUserId(context, actor.userId);
    return { actor, driver: driver?.status === 'SUSPENDED' ? driver : this.#usable(driver, false) };
  }

  async #assertShipDriver(context: TransactionContext, actor: ClientActor): Promise<void> {
    if (actor.app !== 'SHIP' || actor.storedActiveRole !== 'DRIVER' || !(await this.users.hasRole(context, actor.userId, 'DRIVER'))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
  }

  #usable(driver: DriverRow | undefined, acceptNew: boolean): DriverRow {
    if (driver === undefined) {
      throw new AppError('DRIVER_NOT_FOUND');
    }
    if (driver.status === 'ACTIVE' || (!acceptNew && driver.status === 'CLOSING')) {
      return driver;
    }
    if (driver.status === 'PENDING') {
      throw new AppError('DRIVER_PENDING_APPROVAL');
    }
    throw new AppError('ROLE_NOT_AVAILABLE');
  }

  async shipperOwnFeedback(context: TransactionContext, principal: AuthPrincipal, mode: 'update' | 'share'): Promise<ShipperCaller> {
    const actor = await this.authority.lock(context, principal, mode);
    await this.#assertShipDriver(context, actor);
    const driver = mode === 'update' ? await this.drivers.lockByUserId(context, actor.userId) : await this.drivers.findByUserId(context, actor.userId);
    if (driver?.status === 'SUSPENDED') {
      return { actor, driver };
    }
    return { actor, driver: this.#usable(driver, false) };
  }
}
