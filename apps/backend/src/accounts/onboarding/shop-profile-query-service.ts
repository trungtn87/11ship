import { ShopBanner, ShopLogo } from '../../merchants/shop/shop-logo';
import { Injectable } from '@nestjs/common';
import { SessionActor, SessionAuthorizationParticipant } from '../auth/session-authorization-participant';
import { ShopRepository, ShopRow } from '../../merchants/shop/shop-repository';
import { ShopStatus } from '../../merchants/shop/shop-types';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

export interface ShopProfileView {
  readonly logo?: ShopLogo;
  readonly banner?: ShopBanner;
  readonly shop_id: string;
  readonly name: string;
  readonly contact_phone: string;
  readonly zalo: string | null;
  readonly facebook: string | null;
  readonly address_text: string;
  readonly pickup_lat: number | null;
  readonly pickup_lng: number | null;
  readonly service_area_id: string | null;
  readonly status: ShopStatus;
  readonly accepting_orders: boolean;
  readonly version: number;
}

function toView(shop: ShopRow): ShopProfileView {
  return {
    shop_id: shop.shopId,
    ...(shop.logo == null ? {} : { logo: shop.logo }),
    ...(shop.banner == null ? {} : { banner: shop.banner }),
    name: shop.name,
    contact_phone: shop.contactPhoneNormalized,
    zalo: shop.zalo,
    facebook: shop.facebook,
    address_text: shop.addressText,
    pickup_lat: shop.pickupLat,
    pickup_lng: shop.pickupLng,
    service_area_id: shop.serviceAreaId,
    status: shop.status,
    accepting_orders: shop.acceptingOrders,
    version: shop.version,
  };
}

@Injectable()
export class ShopProfileQueryService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly shops: ShopRepository,
    private readonly sessionAuth: SessionAuthorizationParticipant,
  ) {}

  async ownedProfile(actor: SessionActor): Promise<ShopProfileView | null> {
    const shop = await this.transactions.withTransaction(async (context) => {
      await this.sessionAuth.lockAuthorizedActorShared(context, actor);
      return this.shops.findOwnedShop(context, actor.userId);
    });
    return shop === undefined ? null : toView(shop);
  }
}
