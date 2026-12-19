import { foldVietnamese } from '../../platform/shared/fold-vietnamese';

export interface ModerationTerm {
  readonly term: string;
  readonly folded: string;
}

export interface ModerationTerms {
  readonly banned: readonly ModerationTerm[];
  readonly watch: readonly ModerationTerm[];
}

export type ModerationVerdict =
  | { readonly outcome: 'AUTO_APPROVE' }
  | { readonly outcome: 'REJECT'; readonly reason: string }
  | { readonly outcome: 'NEEDS_REVIEW'; readonly reason: string };

export function foldTerm(value: string): string {
  return foldVietnamese(value);
}

export function evaluateSubmission(
  content: { readonly name: string; readonly description: string | null },
  terms: ModerationTerms,
  shopHasRejection: boolean,
): ModerationVerdict {
  const text = foldVietnamese(`${content.name} ${content.description ?? ''}`);
  const banned = terms.banned.find((entry) => entry.folded !== '' && text.includes(entry.folded));
  if (banned !== undefined) {
    return { outcome: 'REJECT', reason: `Chứa từ cấm: ${banned.term}` };
  }
  const watched = terms.watch.find((entry) => entry.folded !== '' && text.includes(entry.folded));
  if (watched !== undefined) {
    return { outcome: 'NEEDS_REVIEW', reason: `Chứa từ cần xem: ${watched.term}` };
  }
  if (shopHasRejection) {
    return { outcome: 'NEEDS_REVIEW', reason: 'Quán có món từng bị từ chối' };
  }
  return { outcome: 'AUTO_APPROVE' };
}
