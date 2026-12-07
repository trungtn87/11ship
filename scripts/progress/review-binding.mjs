
import { REVIEW_CONTEXT, REVIEW_LABELS, REVIEW_LABEL_STATE, REVIEW_STATUS_DESCRIPTION } from './constants.mjs';

export function expectedReviewStatus(labels = []) {
  const set = new Set(labels);
  const present = REVIEW_LABELS.filter((l) => set.has(l));
  if (present.length === 1) {
    const state = REVIEW_LABEL_STATE[present[0]];
    return { label: present[0], state, description: REVIEW_STATUS_DESCRIPTION[state], reason: null };
  }
  return {
    label: null,
    state: 'error',
    description: REVIEW_STATUS_DESCRIPTION.error,
    reason: present.length === 0 ? 'none' : 'ambiguous',
  };
}

export function reviewBinding(pr) {
  const expected = expectedReviewStatus(pr.labels);
  if (!expected.label) {
    return { label: null, valid: false, reason: expected.reason === 'none' ? 'no review label' : 'more than one review label' };
  }
  const base = { label: expected.label, valid: false };
  const status = pr.review_status;
  if (!status || typeof status !== 'object') return { ...base, reason: 'no trusted review status' };
  if (typeof pr.head_sha !== 'string' || !pr.head_sha) return { ...base, reason: 'head SHA unknown' };
  if (status.context !== REVIEW_CONTEXT) return { ...base, reason: 'review status has the wrong context' };
  if (status.sha !== pr.head_sha) return { ...base, reason: 'review status is for another SHA' };
  if (status.state !== expected.state) return { ...base, reason: 'review status state does not match the label' };
  return { ...base, valid: true, reason: null };
}
