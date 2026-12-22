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

export interface PendingListRow extends RevisionRow {
  readonly shopId: string;
  readonly itemVersion: number;
  readonly appliedCategoryId: string;
  readonly appliedCategoryName: string;
  readonly proposedCategoryName: string | null;
  readonly live: LiveContent | null;
}

export interface LiveContent {
  readonly name: string;
  readonly description: string | null;
  readonly imageId: string | null;
  readonly priceVnd: number;
  readonly categoryId: string;
  readonly categoryName: string;
}

export interface TermRow {
  readonly termId: string;
  readonly kind: MenuTermKind;
  readonly term: string;
  readonly createdAtMs: number;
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

  async latestRevision(context: TransactionContext, itemId: string): Promise<RevisionRow | undefined> {
    const result = await context.query<RawRevision>(
      `SELECT ${REVISION_COLUMNS} FROM app.menu_item_revisions WHERE item_id = $1::uuid ORDER BY revision_no DESC LIMIT 1`,
      [itemId],
    );
    return result.rows[0] === undefined ? undefined : toRevision(result.rows[0]);
  }

  async decisionVersion(context: TransactionContext, action: string, itemId: string, revisionId: string): Promise<number | undefined> {
    const result = await context.query<{ version: string | null }>(
      `SELECT resource_version::text AS version FROM app.audit_logs WHERE resource_id = $1 AND action = $2 AND metadata->>'revision_id' = $3`,
      [itemId, action, revisionId],
    );
    const version = result.rows[0]?.version;
    return version === undefined || version === null ? undefined : toSafeInteger(version);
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

  async repricePending(context: TransactionContext, itemId: string, change: { priceVnd: number | null; categoryId: string | null }): Promise<void> {
    await context.query(
      `UPDATE app.menu_item_revisions SET price_vnd = COALESCE($2::integer, price_vnd), category_id = COALESCE($3::uuid, category_id) WHERE item_id = $1::uuid AND review_state = 'PENDING_REVIEW'`,
      [itemId, change.priceVnd, change.categoryId],
    );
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

  async decide(
    context: TransactionContext,
    revisionId: string,
    decision: { state: 'APPROVED' | 'REJECTED'; reviewerId: string; rejectReason: string | null },
  ): Promise<void> {
    const result = await context.query(
      `UPDATE app.menu_item_revisions
          SET review_state = $2, reviewer_type = 'ADMIN', reviewer_id = $3::uuid, reviewed_at = ${CLOCK}, reject_reason = $4::text
        WHERE revision_id = $1::uuid AND review_state = 'PENDING_REVIEW'`,
      [revisionId, decision.state, decision.reviewerId, decision.rejectReason],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Revision was not decided');
    }
  }

  async listPending(context: TransactionContext, limit: number, offset: number): Promise<PendingListRow[]> {
    const result = await context.query<RawRevision & { shop_id: string; item_version: string; applied_category_id: string; applied_category_name: string; proposed_category_name: string | null; content_approved: boolean; live_name: string; live_description: string | null; live_image_id: string | null; live_price_vnd: number; live_category_id: string; live_category_name: string }>(
      `SELECT r.revision_id, r.item_id, r.revision_no, r.name, r.description, r.image_id, r.price_vnd, r.category_id, r.intended_visible, r.review_state, r.suspect_reason, r.reviewer_type, r.reject_reason,
              floor(extract(epoch FROM r.created_at) * 1000)::bigint::text AS created_ms, i.shop_id, i.version::text AS item_version,
              applied.category_id AS applied_category_id, applied.name AS applied_category_name, proposed.name AS proposed_category_name,
              i.content_approved, i.name AS live_name, i.description AS live_description, i.image_id AS live_image_id, i.price_vnd AS live_price_vnd, i.category_id AS live_category_id, held.name AS live_category_name
         FROM app.menu_item_revisions r
         JOIN app.menu_items i ON i.item_id = r.item_id
         LEFT JOIN app.menu_categories proposed ON proposed.category_id = r.category_id
         JOIN app.menu_categories held ON held.category_id = i.category_id
         JOIN app.menu_categories applied ON applied.category_id = CASE WHEN i.content_approved AND proposed.status = 'ACTIVE' THEN proposed.category_id ELSE i.category_id END
        WHERE r.review_state = 'PENDING_REVIEW' AND i.status <> 'DELETED'
        ORDER BY r.created_at, r.revision_id LIMIT $1::integer OFFSET $2::integer`,
      [limit, offset],
    );
    return result.rows.map((row) => ({
      ...toRevision(row),
      shopId: row.shop_id,
      itemVersion: toSafeInteger(row.item_version),
      appliedCategoryId: row.applied_category_id,
      appliedCategoryName: row.applied_category_name,
      proposedCategoryName: row.proposed_category_name,
      live: row.content_approved
        ? { name: row.live_name, description: row.live_description, imageId: row.live_image_id, priceVnd: row.live_price_vnd, categoryId: row.live_category_id, categoryName: row.live_category_name }
        : null,
    }));
  }

  async countPending(context: TransactionContext): Promise<number> {
    const result = await context.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.menu_item_revisions r JOIN app.menu_items i ON i.item_id = r.item_id WHERE r.review_state = 'PENDING_REVIEW' AND i.status <> 'DELETED'`,
    );
    return toSafeInteger(result.rows[0]?.n);
  }

  async listTerms(context: TransactionContext): Promise<TermRow[]> {
    const result = await context.query<{ term_id: string; kind: MenuTermKind; term: string; created_ms: string }>(
      `SELECT term_id, kind, term, floor(extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms FROM app.menu_moderation_terms ORDER BY kind, created_at, term_id`,
    );
    return result.rows.map((row) => ({ termId: row.term_id, kind: row.kind, term: row.term, createdAtMs: toSafeInteger(row.created_ms) }));
  }

  async insertTerm(context: TransactionContext, term: { termId: string; kind: MenuTermKind; term: string; folded: string; createdBy: string }): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.menu_moderation_terms (term_id, kind, term, folded_term, created_by, created_at)
       VALUES ($1::uuid, $2, $3, $4, $5::uuid, ${CLOCK}) ON CONFLICT (kind, folded_term) DO NOTHING`,
      [term.termId, term.kind, term.term, term.folded, term.createdBy],
    );
    return result.rowCount === 1;
  }

  async deleteTerm(context: TransactionContext, termId: string): Promise<boolean> {
    const result = await context.query(`DELETE FROM app.menu_moderation_terms WHERE term_id = $1::uuid`, [termId]);
    return result.rowCount === 1;
  }
}
