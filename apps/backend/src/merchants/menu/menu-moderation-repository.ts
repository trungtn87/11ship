import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { toSafeInteger } from '../shop/shop-db';
import { MenuModerationState, MenuTermKind } from './menu-constants';
import { ModerationTerm, ModerationTerms } from './menu-moderation-policy';

export type RevisionState = MenuModerationState | 'SUPERSEDED';

export interface RevisionRow {
  readonly revisionId: string;
  readonly itemId: string;
  readonly revisionNo: number;
  readonly name: string;
  readonly description: string | null;
  readonly imageId: string | null;
  readonly priceVnd: number;
  readonly categoryId: string | null;
  readonly intendedVisible: boolean;
  readonly reviewState: RevisionState;
  readonly suspectReason: string | null;
  readonly reviewerType: 'SYSTEM' | 'ADMIN' | null;
  readonly rejectReason: string | null;
  readonly createdAtMs: number;
}

export interface NewRevision {
  readonly revisionId: string;
  readonly itemId: string;
  readonly name: string;
  readonly description: string | null;
  readonly imageId: string | null;
  readonly priceVnd: number;
  readonly categoryId: string | null;
  readonly intendedVisible: boolean;
  readonly reviewState: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
  readonly suspectReason: string | null;
  readonly rejectReason: string | null;
}

export interface RawRevision {
  revision_id: string;
  item_id: string;
  revision_no: number;
  name: string;
  description: string | null;
  image_id: string | null;
  price_vnd: number;
  category_id: string | null;
  intended_visible: boolean;
  review_state: RevisionState;
  suspect_reason: string | null;
  reviewer_type: 'SYSTEM' | 'ADMIN' | null;
  reject_reason: string | null;
  created_ms: string;
}

export const REVISION_COLUMNS = `revision_id, item_id, revision_no, name, description, image_id, price_vnd, category_id, intended_visible, review_state, suspect_reason, reviewer_type, reject_reason, floor(extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms`;
const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

export function toRevision(row: RawRevision): RevisionRow {
  return {
    revisionId: row.revision_id,
    itemId: row.item_id,
    revisionNo: row.revision_no,
    name: row.name,
    description: row.description,
    imageId: row.image_id,
    priceVnd: row.price_vnd,
    categoryId: row.category_id,
    intendedVisible: row.intended_visible,
    reviewState: row.review_state,
    suspectReason: row.suspect_reason,
    reviewerType: row.reviewer_type,
    rejectReason: row.reject_reason,
    createdAtMs: toSafeInteger(row.created_ms),
  };
}

@Injectable()
export class MenuModerationRepository {
  async loadTerms(context: TransactionContext): Promise<ModerationTerms> {
    const result = await context.query<{ kind: MenuTermKind; term: string; folded_term: string }>(
      `SELECT kind, term, folded_term FROM app.menu_moderation_terms ORDER BY created_at, term_id`,
    );
    const of = (kind: MenuTermKind): ModerationTerm[] =>
      result.rows.filter((row) => row.kind === kind).map((row) => ({ term: row.term, folded: row.folded_term }));
    return { banned: of('BANNED'), watch: of('WATCH') };
  }

  async shopHasRejection(context: TransactionContext, shopId: string): Promise<boolean> {
    const result = await context.query(
      `SELECT 1 FROM app.menu_item_revisions r JOIN app.menu_items i ON i.item_id = r.item_id
        WHERE i.shop_id = $1::uuid AND r.review_state = 'REJECTED' LIMIT 1`,
      [shopId],
    );
    return result.rowCount === 1;
  }

  async pendingRevision(context: TransactionContext, itemId: string): Promise<RevisionRow | undefined> {
    const result = await context.query<RawRevision>(
      `SELECT ${REVISION_COLUMNS} FROM app.menu_item_revisions WHERE item_id = $1::uuid AND review_state = 'PENDING_REVIEW'`,
      [itemId],
    );
    return result.rows[0] === undefined ? undefined : toRevision(result.rows[0]);
  }

  async supersedePending(context: TransactionContext, itemId: string): Promise<void> {
    await context.query(
      `UPDATE app.menu_item_revisions SET review_state = 'SUPERSEDED' WHERE item_id = $1::uuid AND review_state = 'PENDING_REVIEW'`,
      [itemId],
    );
  }

  async setPendingIntent(context: TransactionContext, itemId: string, intendedVisible: boolean): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.menu_item_revisions SET intended_visible = $2::boolean WHERE item_id = $1::uuid AND review_state = 'PENDING_REVIEW' AND intended_visible <> $2::boolean`,
      [itemId, intendedVisible],
    );
    return result.rowCount === 1;
  }

  async insertRevision(context: TransactionContext, revision: NewRevision): Promise<void> {
    const decided = revision.reviewState !== 'PENDING_REVIEW';
    const result = await context.query(
      `INSERT INTO app.menu_item_revisions (revision_id, item_id, revision_no, name, description, image_id, price_vnd, category_id, intended_visible, review_state, suspect_reason, reviewer_type, reviewed_at, reject_reason, created_at)
       SELECT $1::uuid, $2::uuid, COALESCE((SELECT max(revision_no) FROM app.menu_item_revisions WHERE item_id = $2::uuid), 0) + 1,
              $3, $4::text, $5::uuid, $6::integer, $12::uuid, $7::boolean, $8, $9::text, CASE WHEN $10::boolean THEN 'SYSTEM' END, CASE WHEN $10::boolean THEN ${CLOCK} END, $11::text, ${CLOCK}`,
      [revision.revisionId, revision.itemId, revision.name, revision.description, revision.imageId, revision.priceVnd, revision.intendedVisible, revision.reviewState, revision.suspectReason, decided, revision.rejectReason, revision.categoryId],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Revision was not written');
    }
  }
}
