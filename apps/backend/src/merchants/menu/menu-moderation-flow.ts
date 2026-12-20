import { Injectable } from '@nestjs/common';
import { MENU_MODERATION_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopEntitlements } from '../shop-entitlements/shop-entitlements';
import { ItemInsertState, ItemPatch, MenuItemRow, MenuRepository } from './menu-repository';
import { evaluateSubmission, ModerationVerdict } from './menu-moderation-policy';
import { MenuModerationRepository, NewRevision, RevisionRow } from './menu-moderation-repository';
import { MenuItemFields } from './menu-validation';
import { randomUUID } from 'node:crypto';

export interface ReviewNotice {
  readonly revisionId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly reason: string;
}

export interface FlowResult {
  readonly item: MenuItemRow;
  readonly notice?: ReviewNotice;
}

interface Content {
  readonly name: string;
  readonly description: string | null;
  readonly imageId: string | null;
  readonly priceVnd: number;
  readonly categoryId: string;
}

function insertStateOf(verdict: ModerationVerdict): ItemInsertState {
  if (verdict.outcome === 'AUTO_APPROVE') {
    return { status: 'VISIBLE', moderationState: 'APPROVED', moderationReason: null, contentApproved: true };
  }
  return {
    status: 'HIDDEN',
    moderationState: verdict.outcome === 'REJECT' ? 'REJECTED' : 'PENDING_REVIEW',
    moderationReason: verdict.reason,
    contentApproved: false,
  };
}

function judgedPatch(verdict: ModerationVerdict): ItemPatch {
  if (verdict.outcome === 'AUTO_APPROVE') {
    return { moderationState: 'APPROVED', moderationReason: null, contentApproved: true };
  }
  return { moderationState: verdict.outcome === 'REJECT' ? 'REJECTED' : 'PENDING_REVIEW', moderationReason: verdict.reason };
}

@Injectable()
export class MenuModerationFlow {
  constructor(
    private readonly settings: SystemSettingsReader,
    private readonly menu: MenuRepository,
    private readonly moderation: MenuModerationRepository,
    private readonly entitlements: ShopEntitlements,
  ) {}

  enabled(context: TransactionContext): Promise<boolean> {
    return this.settings.isEnabledIn(context, MENU_MODERATION_ENABLED);
  }

  async hasVisibleRoom(context: TransactionContext, shopId: string): Promise<boolean> {
    const policy = await this.entitlements.policy(context, true);
    return (await this.entitlements.expanded(context, shopId)) || (await this.menu.countVisibleItems(context, shopId)) < policy.visible_limit;
  }

  async create(context: TransactionContext, shopId: string, fields: MenuItemFields, enabled: boolean, requireRoom: () => Promise<void>): Promise<FlowResult> {
    const itemId = randomUUID();
    if (!enabled) {
      await requireRoom();
      return { item: await this.menu.insertItem(context, itemId, shopId, fields) };
    }
    const verdict = await this.#judge(context, shopId, fields.name, fields.description ?? null);
    if (verdict.outcome === 'AUTO_APPROVE') {
      await requireRoom();
    }
    const item = await this.menu.insertItem(context, itemId, shopId, fields, insertStateOf(verdict));
    const notice = await this.#record(context, item, { name: fields.name, description: fields.description ?? null, imageId: fields.imageId, priceVnd: fields.priceVnd, categoryId: fields.categoryId }, verdict, true);
    return notice === undefined ? { item } : { item, notice };
  }

  async update(context: TransactionContext, shopId: string, current: MenuItemRow, fields: MenuItemFields, enabled: boolean): Promise<FlowResult> {
    const settled = current.moderationState === 'APPROVED' && current.contentApproved;
    if (!enabled) {
      if (settled) {
        return { item: await this.menu.updateItemFields(context, current, fields) };
      }
      await this.moderation.supersedePending(context, current.itemId);
      const item = await this.menu.patchItem(context, current, { ...fieldsPatch(fields), moderationState: 'APPROVED', moderationReason: null, contentApproved: true });
      return { item };
    }
    const description = fields.description === undefined ? (current.description ?? null) : fields.description;
    const priceAndCategory: ItemPatch = { priceVnd: fields.priceVnd, categoryId: fields.categoryId };
    if (fields.name === current.name && fields.imageId === current.imageId && description === (current.description ?? null)) {
      return { item: await this.#reprice(context, current, fields) };
    }
    const pending = await this.moderation.pendingRevision(context, current.itemId);
    if (pending !== undefined && sameContent(pending, fields, description)) {
      const unchanged = pending.priceVnd === fields.priceVnd && pending.categoryId === fields.categoryId;
      return { item: unchanged ? current : await this.#reprice(context, current, fields) };
    }
    const content: Content = { name: fields.name, description, imageId: fields.imageId, priceVnd: fields.priceVnd, categoryId: fields.categoryId };
    const verdict = await this.#judge(context, shopId, content.name, description);
    await this.moderation.supersedePending(context, current.itemId);
    const intended = current.contentApproved ? current.status === 'VISIBLE' : (pending?.intendedVisible ?? true);
    const contentPatch: ItemPatch = { ...priceAndCategory, name: content.name, description, imageId: content.imageId };
    let patch: ItemPatch = { ...(current.contentApproved && verdict.outcome !== 'AUTO_APPROVE' ? {} : contentPatch), ...judgedPatch(verdict) };
    if (verdict.outcome === 'AUTO_APPROVE' && !current.contentApproved && intended && (await this.hasVisibleRoom(context, shopId))) {
      patch = { ...patch, status: 'VISIBLE' };
    }
    const item = await this.menu.patchItem(context, current, patch);
    const notice = await this.#record(context, item, content, verdict, intended);
    return notice === undefined ? { item } : { item, notice };
  }

  async show(context: TransactionContext, shopId: string, current: MenuItemRow, enabled: boolean, requireRoom: () => Promise<void>): Promise<FlowResult> {
    if (current.contentApproved) {
      if (current.status !== 'VISIBLE') {
        await requireRoom();
      }
      await this.moderation.setPendingIntent(context, current.itemId, true);
      return { item: await this.menu.setItemStatus(context, current, 'VISIBLE') };
    }
    if (!enabled) {
      await requireRoom();
      await this.moderation.supersedePending(context, current.itemId);
      return { item: await this.menu.patchItem(context, current, { status: 'VISIBLE', moderationState: 'APPROVED', moderationReason: null, contentApproved: true }) };
    }
    if (current.moderationState === 'PENDING_REVIEW') {
      const changed = await this.moderation.setPendingIntent(context, current.itemId, true);
      return { item: changed ? await this.menu.touchItem(context, current) : current };
    }
    const description = current.description ?? null;
    const verdict = await this.#judge(context, shopId, current.name, description);
    if (verdict.outcome === 'AUTO_APPROVE') {
      await requireRoom();
    }
    const patch: ItemPatch = verdict.outcome === 'AUTO_APPROVE' ? { ...judgedPatch(verdict), status: 'VISIBLE' } : judgedPatch(verdict);
    const item = await this.menu.patchItem(context, current, patch);
    const notice = await this.#record(context, item, { name: current.name, description, imageId: current.imageId, priceVnd: current.priceVnd, categoryId: current.categoryId }, verdict, true);
    return notice === undefined ? { item } : { item, notice };
  }

  async hide(context: TransactionContext, current: MenuItemRow): Promise<MenuItemRow> {
    await this.moderation.setPendingIntent(context, current.itemId, false);
    return this.menu.setItemStatus(context, current, 'HIDDEN');
  }

  async approve(context: TransactionContext, item: MenuItemRow, revision: RevisionRow, adminId: string): Promise<MenuItemRow> {
    const visible = !item.contentApproved && revision.intendedVisible;
    if (visible && !(await this.hasVisibleRoom(context, item.shopId))) {
      throw new AppError('MENU_VISIBLE_LIMIT_REACHED');
    }
    await this.moderation.decide(context, revision.revisionId, { state: 'APPROVED', reviewerId: adminId, rejectReason: null });
    if (item.contentApproved) {
      const category = revision.categoryId === null ? undefined : await this.menu.lockCategoryShared(context, revision.categoryId);
      const categoryPatch: ItemPatch = category !== undefined && category.status === 'ACTIVE' && revision.categoryId !== null ? { categoryId: revision.categoryId } : {};
      return this.menu.patchItem(context, item, {
        name: revision.name,
        imageId: revision.imageId,
        description: revision.description,
        priceVnd: revision.priceVnd,
        ...categoryPatch,
        moderationState: 'APPROVED',
        moderationReason: null,
      });
    }
    return this.menu.patchItem(context, item, { moderationState: 'APPROVED', moderationReason: null, contentApproved: true, ...(visible ? { status: 'VISIBLE' as const } : {}) });
  }

  async reject(context: TransactionContext, item: MenuItemRow, revision: RevisionRow, adminId: string, reason: string): Promise<MenuItemRow> {
    await this.moderation.decide(context, revision.revisionId, { state: 'REJECTED', reviewerId: adminId, rejectReason: reason });
    return this.menu.patchItem(context, item, { moderationState: 'REJECTED', moderationReason: reason });
  }

  async #reprice(context: TransactionContext, current: MenuItemRow, fields: MenuItemFields): Promise<MenuItemRow> {
    await this.moderation.repricePending(context, current.itemId, {
      priceVnd: fields.priceVnd === current.priceVnd ? null : fields.priceVnd,
      categoryId: fields.categoryId === current.categoryId ? null : fields.categoryId,
    });
    return this.menu.patchItem(context, current, { priceVnd: fields.priceVnd, categoryId: fields.categoryId });
  }

  async #judge(context: TransactionContext, shopId: string, name: string, description: string | null): Promise<ModerationVerdict> {
    const [terms, rejected] = await Promise.all([this.moderation.loadTerms(context), this.moderation.shopHasRejection(context, shopId)]);
    return evaluateSubmission({ name, description }, terms, rejected);
  }

  async #record(context: TransactionContext, item: MenuItemRow, content: Content, verdict: ModerationVerdict, intendedVisible: boolean): Promise<ReviewNotice | undefined> {
    const revision: NewRevision = {
      revisionId: randomUUID(),
      itemId: item.itemId,
      name: content.name,
      description: content.description,
      imageId: content.imageId,
      priceVnd: content.priceVnd,
      categoryId: content.categoryId,
      intendedVisible,
      reviewState: verdict.outcome === 'AUTO_APPROVE' ? 'APPROVED' : verdict.outcome === 'REJECT' ? 'REJECTED' : 'PENDING_REVIEW',
      suspectReason: verdict.outcome === 'NEEDS_REVIEW' ? verdict.reason : null,
      rejectReason: verdict.outcome === 'REJECT' ? verdict.reason : null,
    };
    await this.moderation.insertRevision(context, revision);
    return verdict.outcome === 'NEEDS_REVIEW' ? { revisionId: revision.revisionId, itemId: item.itemId, itemName: content.name, reason: verdict.reason } : undefined;
  }
}

function sameContent(revision: RevisionRow, fields: MenuItemFields, description: string | null): boolean {
  return revision.name === fields.name && revision.imageId === fields.imageId && revision.description === description;
}

function fieldsPatch(fields: MenuItemFields): ItemPatch {
  return {
    name: fields.name,
    priceVnd: fields.priceVnd,
    categoryId: fields.categoryId,
    imageId: fields.imageId,
    ...(fields.description === undefined ? {} : { description: fields.description }),
  };
}
