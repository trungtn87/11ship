import { Injectable } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { AuthPrincipal } from '../auth/auth-principal';
import { UserRepository } from '../auth/user-repository';
import { ClientSessionAuthority } from '../client-auth/client-session-authority';
import { AppError } from '../../platform/common/app-errors';
import { ServiceAreaRepository } from '../../merchants/shop/service-area-repository';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

export interface ServiceAreaChoice {
  readonly service_area_id: string;
  readonly name: string;
}

@Injectable()
export class ShopServiceAreaQueryService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly serviceAreas: ServiceAreaRepository,
  ) {}

  async activeChoices(principal: AuthPrincipal): Promise<ServiceAreaChoice[]> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      if (!(await this.users.hasRole(context, actor.userId, CUSTOMER_ROLE))) {
        throw new AppError('ROLE_NOT_AVAILABLE');
      }
      const rows = await this.serviceAreas.listActive(context);
      return rows.map((row) => ({ service_area_id: row.serviceAreaId, name: row.name }));
    });
  }
}
