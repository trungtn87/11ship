import { AppError } from '../../platform/common/app-errors';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { EinvoiceAdminFilter, EinvoiceSourceKind } from '../../integrations/einvoice/einvoice-admin-reader';
import { EinvoiceJobState } from '../../integrations/einvoice/einvoice-repository';
import { decodeCursor, TOPUP_LIST_DEFAULT_LIMIT, TOPUP_LIST_MAX_LIMIT } from '../../finance/wallet-topup/topup-request-validation';

const STATES: Readonly<Record<string, readonly EinvoiceJobState[]>> = {
  PENDING: ['PENDING'],
  SENDING: ['SENDING', 'SUBMITTED'],
  ISSUED: ['ISSUED'],
  FAILED: ['FAILED'],
  MANUAL: ['MANUAL'],
  RECORDED: ['RECORDED'],
};
const KINDS: Readonly<Record<string, EinvoiceSourceKind>> = { shipper: 'SHIPPER_TOPUP', shop: 'SHOP_TOPUP' };
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = ['status', 'kind', 'from', 'to', 'q', 'limit', 'cursor'];

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function dayStartMs(value: string): number {
  const ms = Date.parse(`${value}T00:00:00+07:00`);
  return DAY.test(value) && Number.isFinite(ms) && new Date(ms + 7 * 3_600_000).toISOString().startsWith(value) ? ms : invalid();
}

export function parseAdminEinvoiceListQuery(query: unknown): EinvoiceAdminFilter {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    return invalid();
  }
  const source = query as Record<string, unknown>;
  if (!Object.keys(source).every((key) => KEYS.includes(key))) {
    return invalid();
  }
  const text = (key: string): string | undefined => {
    const value = source[key];
    return value === undefined ? undefined : typeof value === 'string' ? value : invalid();
  };
  const status = text('status');
  const kind = text('kind');
  const from = text('from');
  const to = text('to');
  const q = text('q');
  const limitText = text('limit');
  const cursor = text('cursor');
  if ((status !== undefined && status !== 'ATTENTION' && !Object.hasOwn(STATES, status)) || (kind !== undefined && !Object.hasOwn(KINDS, kind))) {
    return invalid();
  }
  const fromMs = from === undefined ? undefined : dayStartMs(from);
  const toMs = to === undefined ? undefined : dayStartMs(to) + DAY_MS;
  if (fromMs !== undefined && toMs !== undefined && fromMs >= toMs) {
    return invalid();
  }
  if (limitText !== undefined && (!/^[0-9]{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > TOPUP_LIST_MAX_LIMIT)) {
    return invalid();
  }
  let after: EinvoiceAdminFilter['after'];
  if (cursor !== undefined) {
    try {
      after = decodeCursor(cursor);
      if (Number.isNaN(new Date(after.createdAtMs).getTime())) {
        return invalid();
      }
    } catch {
      return invalid();
    }
  }
  const byId = q !== undefined && isCanonicalUuid(q);
  if (q !== undefined && !byId && !/^[0-9]{1,32}$/.test(q)) {
    return invalid();
  }
  return {
    states: status === undefined || status === 'ATTENTION' ? undefined : STATES[status],
    attention: status === 'ATTENTION',
    sourceKind: kind === undefined ? undefined : KINDS[kind],
    fromMs,
    toMs,
    topupId: byId ? q : undefined,
    invoiceNumber: q !== undefined && !byId ? q : undefined,
    after,
    limit: limitText === undefined ? TOPUP_LIST_DEFAULT_LIMIT : Number(limitText),
  };
}
