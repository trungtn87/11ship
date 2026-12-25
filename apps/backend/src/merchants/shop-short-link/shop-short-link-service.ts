import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthorizationParticipant } from '../../accounts/auth/session-authorization-participant';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ShopRepository } from '../shop/shop-repository';
import { SHOP_MANAGEMENT_RESOURCE_TYPE } from '../shop-management/shop-management-constants';
import { ShopShortLinkRepository } from '../shop/shop-short-link-repository';
import { SLUG_PATTERN, slugCandidates } from './shop-short-link-slug';

export type ShortLinkResolution = { readonly kind: 'redirect'; readonly shopId: string } | { readonly kind: 'missing' };

@Injectable()
export class ShopShortLinkService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly shops: ShopRepository,
    private readonly links: ShopShortLinkRepository,
    private readonly audit: AuditWriter,
    private readonly sessionAuth: SessionAuthorizationParticipant,
  ) {}

  async slugForOwner(principal: AuthPrincipal, requestId: string): Promise<string> {
    return this.transactions.withTransaction(async (context) => {
      await this.sessionAuth.lockAuthorizedShopActor(context, { userId: principal.userId, sessionId: principal.sessionId });
      const shop = await this.shops.lockOwnedShop(context, principal.userId);
      if (shop === undefined) {
        throw new AppError('SHOP_NOT_FOUND');
      }
      const existing = await this.links.slugOf(context, shop.shopId);
      if (existing !== undefined) {
        return existing;
      }
      for (const candidate of slugCandidates(shop.name)) {
        if (await this.links.insert(context, shop.shopId, candidate)) {
          await this.audit.append(context, {
            requestId,
            actorType: 'USER',
            actorId: principal.userId,
            action: 'shop.zalo_short_link.create.v1',
            resourceType: SHOP_MANAGEMENT_RESOURCE_TYPE,
            resourceId: shop.shopId,
            resourceVersion: shop.version,
            outcome: 'SUCCESS',
            metadata: { slug: candidate },
          });
          return candidate;
        }
      }
      throw new TechnicalError('internal', 'Could not allocate a shop short link');
    });
  }

  async resolve(slug: string): Promise<ShortLinkResolution> {
    if (slug.length > 60 || !SLUG_PATTERN.test(slug)) {
      return { kind: 'missing' };
    }
    const target = await this.transactions.withTransaction((context) => this.links.targetOf(context, slug));
    return target !== undefined && target.active ? { kind: 'redirect', shopId: target.shopId } : { kind: 'missing' };
  }
}
