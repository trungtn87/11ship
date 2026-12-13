
export const PROGRESS_FILE = 'docs/PROGRESS.md';

export const PROGRESS_COMMIT_MESSAGE = 'chore(progress): update docs/PROGRESS.md';

export const LEGACY_PROGRESS_COMMIT_MESSAGE = 'chore(progress): update docs/PROGRESS.md [skip ci]';

export const PROGRESS_BOT = Object.freeze({
  name: 'github-actions[bot]',
  email: '41898282+github-actions[bot]@users.noreply.github.com',
  login: 'github-actions[bot]',
});

export const REVIEW_LABELS = Object.freeze(['review:in-progress', 'review:changes-requested', 'review:pass']);

export const REVIEW_CONTEXT = '11ship/chatgpt-review';

export const REVIEW_STATUS_CREATOR = PROGRESS_BOT.login;

export const REVIEW_LABEL_STATE = Object.freeze({
  'review:in-progress': 'pending',
  'review:changes-requested': 'failure',
  'review:pass': 'success',
});

export const REVIEW_STATUS_DESCRIPTION = Object.freeze({
  pending: 'ChatGPT review in progress',
  failure: 'ChatGPT requested changes',
  success: 'ChatGPT review passed',
  error: 'No single review label on this head',
});

export const FIXED_ROLES = Object.freeze({ owner_role: 'CLAUDE', design_role: 'CHATGPT', review_role: 'CHATGPT' });

export const MAIN_LOOKBACK = 15;
