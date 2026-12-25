import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface ShortLinkTarget {
  readonly shopId: string;
  readonly active: boolean;
}

@Injectable()
export class ShopShortLinkRepository {
  async slugOf(context: TransactionContext, shopId: string): Promise<string | undefined> {
    const result = await context.query<{ slug: string }>('SELECT slug FROM app.shop_short_links WHERE shop_id = $1::uuid', [shopId]);
    return result.rows[0]?.slug;
  }

  async insert(context: TransactionContext, shopId: string, slug: string): Promise<boolean> {
    const result = await context.query('INSERT INTO app.shop_short_links (shop_id, slug) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING', [shopId, slug]);
    return (result.rowCount ?? 0) === 1;
  }

  async targetOf(context: TransactionContext, slug: string): Promise<ShortLinkTarget | undefined> {
    const result = await context.query<{ shop_id: string; status: string }>(
      `SELECT l.shop_id, s.status FROM app.shop_short_links l JOIN app.shops s ON s.shop_id = l.shop_id WHERE l.slug = $1`,
      [slug],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { shopId: row.shop_id, active: row.status === 'ACTIVE' };
  }
}
