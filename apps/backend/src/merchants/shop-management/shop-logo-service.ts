import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { ShopSetupGate } from '../shop-setup/shop-setup-gate';
import { ShopAvailabilityReader } from '../shop/shop-availability-reader';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

@Injectable()
export class ShopLogoService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly reader: ShopAvailabilityReader,
    private readonly gate: ShopSetupGate,
  ) {}

  async read(shopId: string) {
    if (!isCanonicalUuid(shopId)) throw new AppError('SHOP_NOT_FOUND');
    const logo = await this.transactions.withTransaction(async (context) => {
      const snapshot = await this.reader.snapshotOfShop(context, shopId);
      if (snapshot?.logo == null) return undefined;
      return (await this.gate.evaluate(context, snapshot)).publicVisible ? snapshot.logo : undefined;
    });
    if (logo === undefined) throw new AppError('SHOP_NOT_FOUND');
    return logo;
  }
}
