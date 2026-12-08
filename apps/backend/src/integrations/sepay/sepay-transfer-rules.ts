import { SEPAY_TRANSFER_PREFIX } from './sepay-config';
import { SepayTransferEvent } from './sepay-event';

export type TransferDecision =
  | { readonly kind: 'IGNORED'; readonly reason: 'OUTBOUND_TRANSFER' }
  | { readonly kind: 'NEEDS_ADMIN'; readonly reason: string }
  | { readonly kind: 'CANDIDATE'; readonly transferCode: string; readonly canonicalTransactionId: string };

export const TRANSFER_CODE_PATTERN = new RegExp(`^${SEPAY_TRANSFER_PREFIX}[0-9A-F]{10}$`);
const BANK_CONTENT_PREFIX = /^\s*(?:[A-Za-z]{2,16} [0-9]{6,20} )?/;
const REFERENCE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export function decideTransfer(event: SepayTransferEvent): TransferDecision {
  if (event.transferType === 'out') {
    return { kind: 'IGNORED', reason: 'OUTBOUND_TRANSFER' };
  }
  if (event.code === null || event.code === '') {
    return { kind: 'NEEDS_ADMIN', reason: 'NO_CODE' };
  }
  if (!TRANSFER_CODE_PATTERN.test(event.code)) {
    return { kind: 'NEEDS_ADMIN', reason: 'CODE_FORMAT' };
  }
  if (!event.content.slice(BANK_CONTENT_PREFIX.exec(event.content)![0].length).startsWith(event.code)) {
    return { kind: 'NEEDS_ADMIN', reason: 'CODE_NOT_AT_START' };
  }
  if (event.referenceCode === '') {
    return { kind: 'NEEDS_ADMIN', reason: 'NO_REFERENCE' };
  }
  if (!REFERENCE_PATTERN.test(event.referenceCode)) {
    return { kind: 'NEEDS_ADMIN', reason: 'REFERENCE_FORMAT' };
  }
  return {
    kind: 'CANDIDATE',
    transferCode: event.code,
    canonicalTransactionId: event.referenceCode,
  };
}
