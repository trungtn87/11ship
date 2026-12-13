import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { UserRepository } from '../../accounts/auth/user-repository';
import { ClientActor, ClientSessionAuthority } from '../../accounts/client-auth/client-session-authority';
import { AppError } from '../../platform/common/app-errors';
import { DriverRepository, DriverRow } from '../../orders-delivery/driver/driver-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class DriverWalletAccess {
  constructor(
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly drivers: DriverRepository,
  ) {}

  async reader(context: TransactionContext, principal: AuthPrincipal): Promise<{ actor: ClientActor; driver: DriverRow }> {
    const actor = await this.authority.lock(context, principal, 'share', { allowLockedDriver: true });
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.findByUserId(context, actor.userId);
    if (driver === undefined) {
      throw new AppError('DRIVER_NOT_FOUND');
    }
    return { actor, driver };
  }

  async writer(context: TransactionContext, principal: AuthPrincipal): Promise<{ actor: ClientActor; driver: DriverRow }> {
    const actor = await this.authority.lock(context, principal, 'update', { allowLockedDriver: true });
    await this.#assertShipDriver(context, actor);
    const driver = await this.drivers.lockByUserId(context, actor.userId);
    if (driver === undefined) {
      throw new AppError('DRIVER_NOT_FOUND');
    }
    if (driver.status === 'CLOSED') {
      throw new AppError('DRIVER_STATE_CONFLICT');
    }
    return { actor, driver };
  }

  async withdrawalAllowed(context: TransactionContext, actor: ClientActor, driver: DriverRow): Promise<boolean> {
    return driver.status !== 'CLOSED' && (driver.status === 'CLOSING' || await this.users.hasDeletionWalletException(context, actor.userId));
  }

  async #assertShipDriver(context: TransactionContext, actor: ClientActor): Promise<void> {
    if (actor.app !== 'SHIP' || actor.storedActiveRole !== 'DRIVER') {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    if (!(await this.users.hasRole(context, actor.userId, 'DRIVER'))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
  }
}
