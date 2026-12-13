
import { GitHubError, makeClient } from './github.mjs';
import { REVIEW_CONTEXT, REVIEW_LABELS } from './constants.mjs';
import { expectedReviewStatus } from './review-binding.mjs';

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const PR_NUMBER_RE = /^[1-9]\d{0,8}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

const SYNC_ATTEMPTS = 3;

function checkRepoAndNumber(repo, prNumber) {
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) throw new Error('repository must look like "owner/name"');
  if (!PR_NUMBER_RE.test(String(prNumber))) throw new Error('PR number must be a positive integer');
}

export async function syncReviewStatus({ repo, prNumber, eventHeadSha, token, apiBase, fetchImpl }) {
  checkRepoAndNumber(repo, prNumber);
  if (eventHeadSha != null && eventHeadSha !== '' && !SHA_RE.test(String(eventHeadSha))) throw new Error('event head SHA must be 40 lowercase hex characters');
  const call = makeClient({ token, apiBase, fetchImpl });

  const read = async () => {
    const pull = await call(`/repos/${repo}/pulls/${prNumber}`);
    const sha = pull.head?.sha;
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new Error(`PR #${prNumber} has no usable head SHA`);
    return { open: pull.state === 'open', sha, expected: expectedReviewStatus((pull.labels ?? []).map((l) => l.name)) };
  };

  let current = await read();
  if (!current.open) return { written: false, skipped: 'PR is not open', sha: current.sha };
  if (eventHeadSha && eventHeadSha !== current.sha) {
    return { written: false, skipped: 'head changed since the label event', sha: current.sha };
  }

  const { sha } = current;
  for (let attempt = 1; attempt <= SYNC_ATTEMPTS; attempt += 1) {
    const { expected } = current;
    await call(`/repos/${repo}/statuses/${sha}`, {
      method: 'POST',
      body: { state: expected.state, context: REVIEW_CONTEXT, description: expected.description },
    });
    const result = { written: true, sha, state: expected.state, label: expected.label };
    const after = await read();
    if (after.sha !== sha || !after.open) return result;
    if (after.expected.state === expected.state) return result;
    current = after;
  }
  throw new Error(`review status for PR #${prNumber} did not settle after ${SYNC_ATTEMPTS} attempts`);
}

export async function resetReviewLabels({ repo, prNumber, token, apiBase, fetchImpl }) {
  checkRepoAndNumber(repo, prNumber);
  const call = makeClient({ token, apiBase, fetchImpl });
  const base = `/repos/${repo}/issues/${prNumber}`;

  const current = await call(`${base}/labels?per_page=100`);
  const present = new Set(current.map((l) => l.name));
  const removed = [];
  for (const label of REVIEW_LABELS) {
    if (!present.has(label)) continue;
    try {
      await call(`${base}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 404)) throw error;
    }
    removed.push(label);
  }
  return { removed };
}
