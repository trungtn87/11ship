import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { OWNER_MEMBER_ROLE, OwnerShopEligibility, ShopStatus } from './shop-types';

@Injectable()
export class ShopEligibilityReader {
  async ownerShopEligibility(context: TransactionContext, userId: string): Promise<OwnerShopEligibility> {
    const result = await context.query<{ status: ShopStatus }>(
      `SELECT s.status
         FROM app.shop_members m
         JOIN app.shops s ON s.shop_id = m.shop_id
        WHERE m.user_id = $1::uuid AND m.member_role = $2`,
      [userId, OWNER_MEMBER_ROLE],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return { onboarding: 'NOT_STARTED', selectable: false };
    }
    if (row.status === 'INCOMPLETE') {
      return { onboarding: 'INCOMPLETE', selectable: false };
    }
    return { onboarding: 'COMPLETED', selectable: row.status === 'ACTIVE' };
  }

  async memberShopIds(context: TransactionContext, userId: string): Promise<string[]> {
    const result = await context.query<{ shop_id: string }>('SELECT shop_id FROM app.shop_members WHERE user_id = $1::uuid ORDER BY shop_id', [userId]);
    return result.rows.map((row) => row.shop_id);
  }

  async ownedShopIds(context: TransactionContext, userId: string): Promise<string[]> {
    const result = await context.query<{ shop_id: string }>('SELECT shop_id FROM app.shop_members WHERE user_id = $1::uuid AND member_role = $2 ORDER BY shop_id', [userId, OWNER_MEMBER_ROLE]);
    return result.rows.map((row) => row.shop_id);
  }

  async hasReachableOwner(context: TransactionContext, shopId: string): Promise<boolean> {
    const result = await context.query(
      `SELECT 1
         FROM app.shop_members m
         JOIN app.users u ON u.user_id = m.user_id
        WHERE m.shop_id = $1::uuid AND m.member_role = $2 AND u.anonymized_at IS NULL
          AND NOT (u.status = 'DISABLED' AND u.lock_reason = 'DELETE_REQUEST')`,
      [shopId, OWNER_MEMBER_ROLE],
    );
    return result.rows.length > 0;
  }

  async hasAnyMembership(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.shop_members WHERE user_id = $1::uuid LIMIT 1', [userId]);
    return result.rows.length > 0;
  }
}
