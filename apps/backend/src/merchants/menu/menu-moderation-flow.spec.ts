import { describe, expect, it } from '@jest/globals';
import { MenuModerationFlow } from './menu-moderation-flow';
import { foldTerm, ModerationTerms } from './menu-moderation-policy';
import { ItemPatch, MenuItemRow } from './menu-repository';
import { NewRevision, RevisionRow } from './menu-moderation-repository';

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const SHOP = '22222222-2222-4222-8222-222222222222';
const term = (value: string) => ({ term: value, folded: foldTerm(value) });

function item(overrides: Partial<MenuItemRow> = {}): MenuItemRow {
  return {
    itemId: '33333333-3333-4333-8333-333333333333',
    shopId: SHOP,
    categoryId: CATEGORY,
    name: 'Ốc hương',
    priceVnd: 100000,
    imageId: null,
    description: null,
    status: 'VISIBLE',
    version: 1,
    moderationState: 'APPROVED',
    moderationReason: null,
    contentApproved: true,
    ...overrides,
  };
}

function revision(overrides: Partial<RevisionRow> = {}): RevisionRow {
  return {
    revisionId: '44444444-4444-4444-8444-444444444444',
    itemId: item().itemId,
    revisionNo: 1,
    name: 'Ốc mới',
    description: null,
    imageId: null,
    priceVnd: 100000,
    intendedVisible: true,
    reviewState: 'PENDING_REVIEW',
    suspectReason: 'x',
    reviewerType: null,
    rejectReason: null,
    createdAtMs: 0,
    ...overrides,
  };
}

function build(options: { enabled?: boolean; terms?: ModerationTerms; rejected?: boolean; pending?: RevisionRow; visibleCount?: number; limit?: number } = {}) {
  const log = { patches: [] as ItemPatch[], inserted: [] as { state: unknown }[], revisions: [] as NewRevision[], legacyUpdates: 0, statusSets: [] as string[], superseded: 0, intents: [] as boolean[], decided: [] as unknown[] };
  const settings = { isEnabledIn: async () => options.enabled ?? true };
  const menu = {
    countVisibleItems: async () => options.visibleCount ?? 0,
    insertItem: async (_c: unknown, itemId: string, shopId: string, fields: { name: string }, state?: Record<string, unknown>) => {
      log.inserted.push({ state });
      return item({ itemId, shopId, name: fields.name, ...(state ?? {}) } as Partial<MenuItemRow>);
    },
    patchItem: async (_c: unknown, current: MenuItemRow, patch: ItemPatch) => {
      log.patches.push(patch);
      return { ...current, ...patch, version: current.version + 1 } as MenuItemRow;
    },
    updateItemFields: async (_c: unknown, current: MenuItemRow) => {
      log.legacyUpdates += 1;
      return { ...current, version: current.version + 1 };
    },
    setItemStatus: async (_c: unknown, current: MenuItemRow, status: string) => {
      log.statusSets.push(status);
      return { ...current, status } as MenuItemRow;
    },
  };
  const moderation = {
    loadTerms: async () => options.terms ?? { banned: [term('cần sa')], watch: [term('rượu')] },
    shopHasRejection: async () => options.rejected ?? false,
    pendingRevision: async () => options.pending,
    supersedePending: async () => {
      log.superseded += 1;
    },
    setPendingIntent: async (_c: unknown, _id: string, value: boolean) => {
      log.intents.push(value);
    },
    insertRevision: async (_c: unknown, r: NewRevision) => {
      log.revisions.push(r);
    },
    decide: async (_c: unknown, id: string, decision: unknown) => {
      log.decided.push({ id, decision });
    },
  };
  const entitlements = { policy: async () => ({ visible_limit: options.limit ?? 10 }), expanded: async () => false };
  const flow = new MenuModerationFlow(settings as never, menu as never, moderation as never, entitlements as never);
  return { flow, log };
}

const fields = (overrides: Record<string, unknown> = {}) => ({ name: 'Ốc hương hấp', priceVnd: 120000, categoryId: CATEGORY, imageId: null, ...overrides }) as never;
const room = async (): Promise<void> => undefined;
const noRoom = async (): Promise<void> => {
  throw new Error('NO_ROOM');
};

describe('tạo món', () => {
  it('công tắc TẮT: hành vi cũ, không ghi lịch sử, không đọc từ cấm', async () => {
    const { flow, log } = build({ enabled: false });
    const result = await flow.create({} as never, SHOP, fields({ name: 'cần sa' }), false, room);
    expect(result.item.status).toBe('VISIBLE');
    expect(log.inserted).toEqual([{ state: undefined }]);
    expect(log.revisions).toEqual([]);
  });

  it('qua lọc: hiện ngay, lịch sử ghi APPROVED do hệ thống, không báo Discord', async () => {
    const { flow, log } = build();
    const result = await flow.create({} as never, SHOP, fields(), true, room);
    expect(result.item).toMatchObject({ status: 'VISIBLE', moderationState: 'APPROVED', contentApproved: true });
    expect(log.revisions[0]).toMatchObject({ reviewState: 'APPROVED', rejectReason: null, suspectReason: null });
    expect(result.notice).toBeUndefined();
  });

  it('trùng từ cấm: tự REJECTED kèm lý do, không hiện, không cần chỗ trống, không báo Discord', async () => {
    const { flow, log } = build();
    const result = await flow.create({} as never, SHOP, fields({ name: 'CAN SA' }), true, noRoom);
    expect(result.item).toMatchObject({ status: 'HIDDEN', moderationState: 'REJECTED', moderationReason: 'Chứa từ cấm: cần sa', contentApproved: false });
    expect(log.revisions[0]).toMatchObject({ reviewState: 'REJECTED', rejectReason: 'Chứa từ cấm: cần sa' });
    expect(result.notice).toBeUndefined();
  });

  it('nghi ngờ: PENDING_REVIEW, ẩn, có thông báo cho Discord', async () => {
    const { flow, log } = build();
    const result = await flow.create({} as never, SHOP, fields({ name: 'Rượu nếp' }), true, noRoom);
    expect(result.item).toMatchObject({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW' });
    expect(log.revisions[0]).toMatchObject({ reviewState: 'PENDING_REVIEW', suspectReason: 'Chứa từ cần xem: rượu' });
    expect(result.notice).toMatchObject({ itemName: 'Rượu nếp', reason: 'Chứa từ cần xem: rượu' });
  });

  it('quán từng có món bị từ chối thì món mới vào Chờ duyệt dù sạch từ', async () => {
    const { flow } = build({ rejected: true });
    expect((await flow.create({} as never, SHOP, fields(), true, room)).item.moderationState).toBe('PENDING_REVIEW');
  });

  it('hai danh sách từ rỗng: món sạch tự duyệt', async () => {
    const { flow } = build({ terms: { banned: [], watch: [] } });
    expect((await flow.create({} as never, SHOP, fields({ name: 'cần sa' }), true, room)).item.moderationState).toBe('APPROVED');
  });

  it('món tự duyệt mà hết chỗ hiển thị thì báo lỗi, không ghi gì', async () => {
    const { flow, log } = build();
    await expect(flow.create({} as never, SHOP, fields(), true, noRoom)).rejects.toThrow('NO_ROOM');
    expect(log.inserted).toEqual([]);
  });
});

describe('sửa món', () => {
  it('công tắc TẮT và món đã ổn định: đúng đường cũ', async () => {
    const { flow, log } = build({ enabled: false });
    await flow.update({} as never, SHOP, item(), fields(), false);
    expect(log.legacyUpdates).toBe(1);
    expect(log.patches).toEqual([]);
  });

  it('công tắc TẮT trên món đang chờ: nội dung mới sống, lịch sử chờ bị thay thế, không hiện tự động', async () => {
    const { flow, log } = build({ enabled: false });
    const result = await flow.update({} as never, SHOP, item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false }), fields(), false);
    expect(log.superseded).toBe(1);
    expect(result.item).toMatchObject({ status: 'HIDDEN', moderationState: 'APPROVED', contentApproved: true });
  });

  it('chỉ đổi giá hoặc danh mục: không cần duyệt, không lịch sử', async () => {
    const { flow, log } = build();
    const result = await flow.update({} as never, SHOP, item({ name: 'Ốc hương hấp' }), fields({ priceVnd: 5 }), true);
    expect(log.patches).toEqual([{ priceVnd: 5, categoryId: CATEGORY }]);
    expect(log.revisions).toEqual([]);
    expect(result.item.status).toBe('VISIBLE');
  });

  it('món đang hiện đổi tên bị nghi ngờ: giữ bản đang hiện, bản mới chờ duyệt', async () => {
    const { flow, log } = build();
    const result = await flow.update({} as never, SHOP, item(), fields({ name: 'Rượu ốc' }), true);
    expect(log.patches[0]).toEqual({ priceVnd: 120000, categoryId: CATEGORY, moderationState: 'PENDING_REVIEW', moderationReason: 'Chứa từ cần xem: rượu' });
    expect(result.item).toMatchObject({ name: 'Ốc hương', status: 'VISIBLE', moderationState: 'PENDING_REVIEW' });
    expect(log.revisions[0]).toMatchObject({ name: 'Rượu ốc', reviewState: 'PENDING_REVIEW' });
    expect(log.superseded).toBe(1);
    expect(result.notice).toBeDefined();
  });

  it('món đang hiện đổi tên sạch: áp dụng ngay và ghi lịch sử APPROVED', async () => {
    const { flow, log } = build();
    const result = await flow.update({} as never, SHOP, item(), fields({ name: 'Ốc nướng' }), true);
    expect(result.item).toMatchObject({ name: 'Ốc nướng', moderationState: 'APPROVED' });
    expect(log.revisions[0]).toMatchObject({ reviewState: 'APPROVED' });
  });

  it('món đang hiện đổi tên trùng từ cấm: bị từ chối, bản cũ vẫn hiện', async () => {
    const { flow } = build();
    const result = await flow.update({} as never, SHOP, item(), fields({ name: 'cần sa' }), true);
    expect(result.item).toMatchObject({ name: 'Ốc hương', status: 'VISIBLE', moderationState: 'REJECTED' });
  });

  it('sửa tiếp chỉ giá khi đã có bản chờ: không tạo bản duyệt mới', async () => {
    const { flow, log } = build({ pending: revision({ name: 'Rượu ốc', description: null, imageId: null }) });
    await flow.update({} as never, SHOP, item(), fields({ name: 'Rượu ốc', priceVnd: 7 }), true);
    expect(log.revisions).toEqual([]);
    expect(log.patches).toEqual([{ priceVnd: 7, categoryId: CATEGORY }]);
  });

  it('món chưa từng duyệt được sửa sạch: duyệt tự động và hiện nếu có chỗ', async () => {
    const { flow } = build({ pending: revision({ intendedVisible: true }) });
    const result = await flow.update({} as never, SHOP, item({ status: 'HIDDEN', moderationState: 'REJECTED', contentApproved: false }), fields({ name: 'Ốc sạch' }), true);
    expect(result.item).toMatchObject({ status: 'VISIBLE', moderationState: 'APPROVED', contentApproved: true });
  });

  it('món chưa từng duyệt được sửa sạch nhưng hết chỗ: duyệt xong vẫn ẩn', async () => {
    const { flow } = build({ visibleCount: 10 });
    const result = await flow.update({} as never, SHOP, item({ status: 'HIDDEN', moderationState: 'REJECTED', contentApproved: false }), fields({ name: 'Ốc sạch' }), true);
    expect(result.item).toMatchObject({ status: 'HIDDEN', moderationState: 'APPROVED' });
  });
});

describe('bật lại món đã ẩn', () => {
  it('nội dung đã duyệt: bật như cũ', async () => {
    const { flow, log } = build();
    await flow.show({} as never, SHOP, item({ status: 'HIDDEN' }), true, room);
    expect(log.statusSets).toEqual(['VISIBLE']);
  });

  it('nội dung chưa từng duyệt và bị từ chối: nộp lại để duyệt, không hiện', async () => {
    const { flow, log } = build({ rejected: true });
    const result = await flow.show({} as never, SHOP, item({ status: 'HIDDEN', moderationState: 'REJECTED', contentApproved: false }), true, noRoom);
    expect(result.item).toMatchObject({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW' });
    expect(log.revisions).toHaveLength(1);
  });

  it('đang chờ duyệt: bật lại không tạo bản mới và không báo Discord lần nữa', async () => {
    const { flow, log } = build();
    const current = item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false });
    const result = await flow.show({} as never, SHOP, current, true, noRoom);
    expect(result.item).toBe(current);
    expect(result.notice).toBeUndefined();
    expect(log.revisions).toEqual([]);
    expect(log.intents).toEqual([true]);
  });

  it('công tắc TẮT: món chưa duyệt hiện như hiện nay', async () => {
    const { flow } = build({ enabled: false });
    const result = await flow.show({} as never, SHOP, item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false }), false, room);
    expect(result.item).toMatchObject({ status: 'VISIBLE', moderationState: 'APPROVED' });
  });
});

describe('Admin duyệt và từ chối', () => {
  it('duyệt bản sửa của món đang hiện: áp nội dung mới, giữ trạng thái hiện', async () => {
    const { flow, log } = build();
    const result = await flow.approve({} as never, item({ moderationState: 'PENDING_REVIEW' }), revision(), 'admin-1');
    expect(log.decided[0]).toMatchObject({ decision: { state: 'APPROVED', reviewerId: 'admin-1' } });
    expect(result).toMatchObject({ name: 'Ốc mới', status: 'VISIBLE', moderationState: 'APPROVED' });
  });

  it('duyệt món mới: hiện nếu chủ quán còn muốn hiện và còn chỗ', async () => {
    const { flow } = build();
    const pending = item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false });
    expect((await flow.approve({} as never, pending, revision(), 'a')).status).toBe('VISIBLE');
    expect((await flow.approve({} as never, pending, revision({ intendedVisible: false }), 'a')).status).toBe('HIDDEN');
  });

  it('duyệt món mới khi quán hết chỗ hiển thị: duyệt nhưng vẫn ẩn', async () => {
    const { flow } = build({ visibleCount: 10 });
    const pending = item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false });
    expect(await flow.approve({} as never, pending, revision(), 'a')).toMatchObject({ status: 'HIDDEN', moderationState: 'APPROVED', contentApproved: true });
  });

  it('từ chối ghi lý do và không đổi nội dung đang hiện', async () => {
    const { flow, log } = build();
    const result = await flow.reject({} as never, item({ moderationState: 'PENDING_REVIEW' }), revision(), 'admin-1', 'Ảnh phản cảm');
    expect(log.decided[0]).toMatchObject({ decision: { state: 'REJECTED', rejectReason: 'Ảnh phản cảm' } });
    expect(result).toMatchObject({ name: 'Ốc hương', status: 'VISIBLE', moderationState: 'REJECTED', moderationReason: 'Ảnh phản cảm' });
  });
});

describe('ẩn món', () => {
  it('món chưa duyệt: xoá ý định hiện của bản đang chờ', async () => {
    const { flow, log } = build();
    await flow.hide({} as never, item({ status: 'HIDDEN', moderationState: 'PENDING_REVIEW', contentApproved: false }));
    expect(log.intents).toEqual([false]);
  });

  it('món đã duyệt: không chạm lịch sử', async () => {
    const { flow, log } = build();
    await flow.hide({} as never, item());
    expect(log.intents).toEqual([]);
  });
});
