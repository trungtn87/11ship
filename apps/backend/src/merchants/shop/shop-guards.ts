import { TechnicalError, AppError } from '../../platform/common/app-errors';
import { ShopRow } from './shop-repository';

export function requireActiveShop(shop: ShopRow): void {
  switch (shop.status) {
    case 'ACTIVE':
      return;
    case 'DISABLED':
      throw new AppError('SHOP_DISABLED');
    case 'INCOMPLETE':
      throw new AppError('SHOP_PROFILE_INCOMPLETE');
    default:
      throw new TechnicalError('internal', 'Unexpected shop status');
  }
}
