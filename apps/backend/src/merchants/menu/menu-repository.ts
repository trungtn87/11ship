import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { toSafeInteger } from '../shop/shop-db';
import { MenuImageContentType, MenuItemStatus, MenuModerationState } from './menu-constants';
import { MenuItemFields } from './menu-validation';

export interface MenuCategoryRow {
  readonly categoryId: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'INACTIVE';
}

export interface MenuItemRow {
  readonly itemId: string;
  readonly shopId: string;
  readonly categoryId: string;
  readonly name: string;
  readonly priceVnd: number;
  readonly imageId: string | null;
  readonly description?: string | null;
  readonly status: MenuItemStatus;
  readonly version: number;
  readonly moderationState: MenuModerationState;
  readonly moderationReason: string | null;
  readonly contentApproved: boolean;
}

export interface ItemPatch {
  readonly name?: string;
  readonly imageId?: string | null;
  readonly description?: string | null;
  readonly priceVnd?: number;
  readonly categoryId?: string;
  readonly status?: Exclude<MenuItemStatus, 'DELETED'>;
  readonly moderationState?: MenuModerationState;
  readonly moderationReason?: string | null;
  readonly contentApproved?: boolean;
}

export interface ItemInsertState {
  readonly status: 'VISIBLE' | 'HIDDEN';
  readonly moderationState: MenuModerationState;
  readonly moderationReason: string | null;
  readonly contentApproved: boolean;
}

const APPROVED_VISIBLE: ItemInsertState = { status: 'VISIBLE', moderationState: 'APPROVED', moderationReason: null, contentApproved: true };

interface RawItem {
  item_id: string;
  shop_id: string;
  category_id: string;
  name: string;
  price_vnd: number;
  description?: string | null;
  image_id: string | null;
  status: MenuItemStatus;
  version: string;
  moderation_state: MenuModerationState;
  moderation_reason: string | null;
  content_approved: boolean;
}

const ITEM_COLUMNS = 'item_id, shop_id, category_id, name, price_vnd, image_id, description, status, version, moderation_state, moderation_reason, content_approved';

function toItem(row: RawItem): MenuItemRow {
  return {
    itemId: row.item_id,
    shopId: row.shop_id,
    categoryId: row.category_id,
    name: row.name,
    priceVnd: row.price_vnd,
    imageId: row.image_id,
    description: row.description ?? null,
    status: row.status,
    version: toSafeInteger(row.version),
    moderationState: row.moderation_state,
    moderationReason: row.moderation_reason,
    contentApproved: row.content_approved,
  };
}

export interface PublicMenuItem {
  readonly itemId: string;
  readonly name: string;
  readonly priceVnd: number;
  readonly imageId: string | null;
  readonly description?: string | null;
  readonly categoryId: string;
}

@Injectable()
export class MenuRepository {
  async countVisibleItems(context:TransactionContext,shopId:string):Promise<number> {
    return Number((await context.query<{n:string}>(`SELECT count(*)::text AS n FROM app.menu_items WHERE shop_id=$1 AND status='VISIBLE'`,[shopId])).rows[0]!.n);
  }

  async listCategories(context: TransactionContext): Promise<MenuCategoryRow[]> {
    const result = await context.query<{ category_id: string; name: string; status: 'ACTIVE' | 'INACTIVE' }>(
      `SELECT category_id, name, status FROM app.menu_categories ORDER BY sort_order, app.fold_vi(name) COLLATE "C", name COLLATE "C", category_id`,
    );
    return result.rows.map((row) => ({ categoryId: row.category_id, name: row.name, status: row.status }));
  }

  async listItems(context: TransactionContext, shopId: string): Promise<MenuItemRow[]> {
    const result = await context.query<RawItem>(
      `SELECT ${ITEM_COLUMNS}
         FROM app.menu_items
        WHERE shop_id = $1::uuid AND status <> 'DELETED'
        ORDER BY created_at, item_id`,
      [shopId],
    );
    return result.rows.map(toItem);
  }

  async listPublicItems(context: TransactionContext, shopId: string): Promise<PublicMenuItem[]> {
    const result = await context.query<{
      item_id: string;
      name: string;
      price_vnd: number;
      description?: string | null;
      image_id: string | null;
      category_id: string;
    }>(
      `SELECT i.item_id, i.name, i.price_vnd, i.image_id, i.description, i.category_id
         FROM app.menu_items i
         JOIN app.menu_categories c ON c.category_id = i.category_id
        WHERE i.shop_id = $1::uuid AND i.status = 'VISIBLE'
        ORDER BY c.sort_order, app.fold_vi(c.name) COLLATE "C", c.name COLLATE "C", c.category_id, i.created_at, i.item_id`,
      [shopId],
    );
    return result.rows.map((row) => ({
      itemId: row.item_id,
      name: row.name,
      priceVnd: row.price_vnd,
      imageId: row.image_id,
      description: row.description ?? null,
      categoryId: row.category_id,
    }));
  }

  async lockCategoryShared(context: TransactionContext, categoryId: string): Promise<MenuCategoryRow | undefined> {
    const result = await context.query<{ category_id: string; name: string; status: 'ACTIVE' | 'INACTIVE' }>(
      `SELECT category_id, name, status FROM app.menu_categories WHERE category_id = $1::uuid FOR SHARE`,
      [categoryId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { categoryId: row.category_id, name: row.name, status: row.status };
  }

  async lockOwnImageShared(context: TransactionContext, imageId: string, shopId: string): Promise<boolean> {
    const result = await context.query(
      `SELECT image_id FROM app.menu_images WHERE image_id = $1::uuid AND shop_id = $2::uuid FOR SHARE`,
      [imageId, shopId],
    );
    return result.rowCount === 1;
  }

  async countLiveItems(context: TransactionContext, shopId: string): Promise<number> {
    const result = await context.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.menu_items WHERE shop_id = $1::uuid AND status <> 'DELETED'`,
      [shopId],
    );
    return toSafeInteger(result.rows[0]?.n);
  }

  async purgeOrphanImages(context: TransactionContext, limit: number, retentionSeconds: number): Promise<{ count: number; bytes: number }> {
    const result = await context.query<{ n: string; bytes: string | null }>(
      `WITH doomed AS (
         SELECT i.image_id FROM app.menu_images i
          WHERE i.created_at < clock_timestamp() - make_interval(secs => $2::double precision)
            AND NOT EXISTS (SELECT 1 FROM app.menu_items m WHERE m.image_id = i.image_id)
            AND NOT EXISTS (SELECT 1 FROM app.menu_item_revisions r WHERE r.image_id = i.image_id AND r.review_state = 'PENDING_REVIEW')
          ORDER BY i.created_at LIMIT $1::int FOR UPDATE OF i SKIP LOCKED
       ), gone AS (
         DELETE FROM app.menu_images g USING doomed d WHERE g.image_id = d.image_id RETURNING g.byte_size
       )
       SELECT count(*)::text AS n, sum(byte_size)::text AS bytes FROM gone`,
      [limit, retentionSeconds],
    );
    return { count: toSafeInteger(result.rows[0]?.n), bytes: toSafeInteger(result.rows[0]?.bytes ?? '0') };
  }

  async countImages(context: TransactionContext, shopId: string): Promise<number> {
    const result = await context.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.menu_images WHERE shop_id = $1::uuid`,
      [shopId],
    );
    return toSafeInteger(result.rows[0]?.n);
  }

  async lockItem(context: TransactionContext, shopId: string, itemId: string): Promise<MenuItemRow | undefined> {
    const result = await context.query<RawItem>(
      `SELECT ${ITEM_COLUMNS} FROM app.menu_items WHERE item_id = $1::uuid AND shop_id = $2::uuid FOR UPDATE`,
      [itemId, shopId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toItem(row);
  }

  async lockItemsShared(context: TransactionContext, shopId: string, itemIds: readonly string[]): Promise<MenuItemRow[]> {
    const result = await context.query<RawItem>(
      `SELECT ${ITEM_COLUMNS} FROM app.menu_items WHERE shop_id = $1::uuid AND item_id = ANY($2::uuid[]) ORDER BY item_id FOR SHARE`,
      [shopId, [...itemIds]],
    );
    return result.rows.map(toItem);
  }

  async insertItem(context: TransactionContext, itemId: string, shopId: string, fields: MenuItemFields, state: ItemInsertState = APPROVED_VISIBLE): Promise<MenuItemRow> {
    const result = await context.query<RawItem>(
      `INSERT INTO app.menu_items (item_id, shop_id, category_id, name, price_vnd, image_id, description, status, version, created_at, updated_at, moderation_state, moderation_reason, content_approved)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4, $5::integer, $6::uuid, $7::text, $8, 1, clock.t, clock.t, $9, $10::text, $11::boolean
         FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS t) AS clock
       RETURNING ${ITEM_COLUMNS}`,
      [itemId, shopId, fields.categoryId, fields.name, fields.priceVnd, fields.imageId, fields.description ?? null, state.status, state.moderationState, state.moderationReason, state.contentApproved],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new TechnicalError('internal', 'Dish was not written');
    }
    return toItem(row);
  }

  async updateItemFields(context: TransactionContext, current: MenuItemRow, fields: MenuItemFields): Promise<MenuItemRow> {
    return this.#update(
      context,
      current,
      `name = $3, price_vnd = $4::integer, category_id = $5::uuid, image_id = $6::uuid, description = $7::text`,
      [fields.name, fields.priceVnd, fields.categoryId, fields.imageId, fields.description === undefined ? current.description ?? null : fields.description],
      "status <> 'DELETED'",
    );
  }

  async patchItem(context: TransactionContext, current: MenuItemRow, patch: ItemPatch): Promise<MenuItemRow> {
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (column: string, cast: string, value: unknown): void => {
      values.push(value);
      sets.push(column + ' = $' + String(values.length + 2) + cast);
    };
    if (patch.name !== undefined) put('name', '', patch.name);
    if (patch.imageId !== undefined) put('image_id', '::uuid', patch.imageId);
    if (patch.description !== undefined) put('description', '::text', patch.description);
    if (patch.priceVnd !== undefined) put('price_vnd', '::integer', patch.priceVnd);
    if (patch.categoryId !== undefined) put('category_id', '::uuid', patch.categoryId);
    if (patch.status !== undefined) put('status', '', patch.status);
    if (patch.moderationState !== undefined) put('moderation_state', '', patch.moderationState);
    if (patch.moderationReason !== undefined) put('moderation_reason', '::text', patch.moderationReason);
    if (patch.contentApproved !== undefined) put('content_approved', '::boolean', patch.contentApproved);
    if (sets.length === 0) {
      return current;
    }
    return this.#update(context, current, sets.join(', '), values, "status <> 'DELETED'");
  }

  async touchItem(context: TransactionContext, current: MenuItemRow): Promise<MenuItemRow> {
    return this.#update(context, current, `status = status`, [], "status <> 'DELETED'");
  }

  async shopIdOfItem(context: TransactionContext, itemId: string): Promise<string | undefined> {
    const result = await context.query<{ shop_id: string }>(`SELECT shop_id FROM app.menu_items WHERE item_id = $1::uuid`, [itemId]);
    return result.rows[0]?.shop_id;
  }

  async lockItemById(context: TransactionContext, itemId: string): Promise<MenuItemRow | undefined> {
    const result = await context.query<RawItem>(`SELECT ${ITEM_COLUMNS} FROM app.menu_items WHERE item_id = $1::uuid FOR UPDATE`, [itemId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toItem(row);
  }

  async setItemStatus(context: TransactionContext, current: MenuItemRow, status: Exclude<MenuItemStatus, 'DELETED'>): Promise<MenuItemRow> {
    return this.#update(context, current, `status = $3`, [status], "status <> 'DELETED'");
  }

  async softDeleteItem(context: TransactionContext, current: MenuItemRow): Promise<MenuItemRow> {
    return this.#update(
      context,
      current,
      `status = 'DELETED', deleted_at = date_trunc('milliseconds', clock_timestamp())`,
      [],
      "status <> 'DELETED'",
    );
  }

  async #update(
    context: TransactionContext,
    current: MenuItemRow,
    assignments: string,
    values: readonly unknown[],
    extraWhere: string,
  ): Promise<MenuItemRow> {
    const result = await context.query<RawItem>(
      `UPDATE app.menu_items
          SET ${assignments},
              version = version + 1,
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE item_id = $1::uuid AND version = $2::bigint AND ${extraWhere}
        RETURNING ${ITEM_COLUMNS}`,
      [current.itemId, current.version, ...values],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new TechnicalError('internal', 'Dish was not updated');
    }
    return toItem(row);
  }

  async insertImage(
    context: TransactionContext,
    imageId: string,
    shopId: string,
    contentType: MenuImageContentType,
    bytes: Buffer,
  ): Promise<void> {
    const result = await context.query(
      `INSERT INTO app.menu_images (image_id, shop_id, content_type, byte_size, data, created_at)
       SELECT $1::uuid, $2::uuid, $3, $4::integer, $5::bytea, clock.t
         FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS t) AS clock`,
      [imageId, shopId, contentType, bytes.length, bytes],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Picture was not written');
    }
  }

  async findImage(
    context: TransactionContext,
    imageId: string,
  ): Promise<{ contentType: MenuImageContentType; data: Buffer } | undefined> {
    const result = await context.query<{ content_type: MenuImageContentType; data: Buffer }>(
      `SELECT content_type, data FROM app.menu_images WHERE image_id = $1::uuid`,
      [imageId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { contentType: row.content_type, data: row.data };
  }

  async shopIdsWithPublicItem(context: TransactionContext, shopIds: readonly string[], categoryId: string | null): Promise<Set<string>> {
    if (shopIds.length === 0) {
      return new Set();
    }
    const result = await context.query<{ shop_id: string }>(
      `SELECT DISTINCT shop_id
         FROM app.menu_items
        WHERE shop_id = ANY($1::uuid[]) AND status = 'VISIBLE' AND ($2::uuid IS NULL OR category_id = $2::uuid)`,
      [shopIds, categoryId],
    );
    return new Set(result.rows.map((row) => row.shop_id));
  }

  async clockNowMs(context: TransactionContext): Promise<number> {
    const result = await context.query<{ now_ms: string }>(`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS now_ms`);
    return toSafeInteger(result.rows[0]?.now_ms ?? '0');
  }

  async topSoldPublicItems(context: TransactionContext, shopIds: readonly string[], fromMs: number, toMs: number, limit: number): Promise<(PublicMenuItem & { shopId: string; soldToday: number })[]> {
    if (shopIds.length === 0) {
      return [];
    }
    const result = await context.query<{ item_id: string; name: string; price_vnd: number; image_id: string | null; category_id: string; shop_id: string; sold_count: string }>(
      `SELECT m.item_id, m.name, m.price_vnd, m.image_id, m.category_id, m.shop_id, sum(i.quantity)::text AS sold_count
         FROM app.orders o
         JOIN app.order_items i ON i.order_id = o.order_id
         JOIN app.menu_items m ON m.item_id = i.menu_item_id
        WHERE o.shop_id = ANY($1::uuid[]) AND m.shop_id = ANY($1::uuid[]) AND m.status = 'VISIBLE'
          AND i.removed_at IS NULL AND i.superseded_at IS NULL AND o.status = 'COMPLETED'
          AND o.ended_at >= to_timestamp($2::double precision / 1000) AND o.ended_at < to_timestamp($3::double precision / 1000)
        GROUP BY m.item_id
        ORDER BY sum(i.quantity) DESC, app.fold_vi(m.name) COLLATE "C", m.item_id
        LIMIT $4`,
      [[...shopIds], fromMs, toMs, limit],
    );
    return result.rows.map((row) => ({ itemId: row.item_id, name: row.name, priceVnd: row.price_vnd, imageId: row.image_id, categoryId: row.category_id, shopId: row.shop_id, soldToday: toSafeInteger(row.sold_count) }));
  }

  async searchPublicItems(
    context: TransactionContext,
    shopIds: readonly string[],
    categoryId: string | null,
    likePattern: string | null,
    limit: number,
    offset: number,
  ): Promise<(PublicMenuItem & { shopId: string })[]> {
    if (shopIds.length === 0) {
      return [];
    }
    const result = await context.query<{ item_id: string; name: string; price_vnd: number; image_id: string | null; category_id: string; shop_id: string }>(
      `SELECT item_id, name, price_vnd, image_id, category_id, shop_id
         FROM app.menu_items
        WHERE shop_id = ANY($1::uuid[]) AND status = 'VISIBLE'
          AND ($2::uuid IS NULL OR category_id = $2::uuid)
          AND ($3::text IS NULL OR app.fold_vi(name) LIKE $3::text ESCAPE '\\')
        ORDER BY array_position($1::uuid[], shop_id), app.fold_vi(name) COLLATE "C", item_id
        LIMIT $4::integer OFFSET $5::integer`,
      [shopIds, categoryId, likePattern, limit, offset],
    );
    return result.rows.map((row) => ({ itemId: row.item_id, name: row.name, priceVnd: row.price_vnd, imageId: row.image_id, categoryId: row.category_id, shopId: row.shop_id }));
  }
}
