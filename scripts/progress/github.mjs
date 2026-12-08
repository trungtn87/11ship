
import {
  MAIN_LOOKBACK,
  PROGRESS_BOT,
  LEGACY_PROGRESS_COMMIT_MESSAGE,
  PROGRESS_COMMIT_MESSAGE,
  PROGRESS_FILE,
  REVIEW_CONTEXT,
  REVIEW_STATUS_CREATOR,
} from './constants.mjs';

const API_VERSION = '2022-11-28';

export class GitHubError extends Error {
  constructor(status, path, detail) {
    super(`GitHub API ${status} for ${path}${detail ? `: ${detail}` : ''}`);
    this.status = status;
  }
}

export function makeClient({ token, apiBase = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
  if (!token) throw new Error('GITHUB_TOKEN (or GH_TOKEN) is required to read GitHub state');
  return async function get(path, { method = 'GET', body } = {}) {
    const res = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': '11ship-progress-generator',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      let detail = '';
      try {
        detail = String((await res.json()).message ?? '').slice(0, 160);
      } catch {
      }
      throw new GitHubError(res.status, path.split('?')[0], detail);
    }
    return res.json();
  };
}

async function paginate(get, path, { perPage = 100, maxPages = 10, pick = (x) => x } = {}) {
  const items = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const batch = pick(await get(`${path}${sep}per_page=${perPage}&page=${page}`));
    items.push(...batch);
    if (batch.length < perPage) break;
  }
  return items;
}

export async function reviewStatusFor(get, repo, sha) {
  let reportedSha = null;
  for (let page = 1; page <= 5; page += 1) {
    const res = await get(`/repos/${repo}/commits/${sha}/status?per_page=100&page=${page}`);
    reportedSha = reportedSha ?? res.sha ?? null;
    const batch = res.statuses ?? [];
    const found = batch.filter((s) => s.context === REVIEW_CONTEXT && s.creator?.login === REVIEW_STATUS_CREATOR).sort((a, b) => b.id - a.id)[0];
    if (found) return { sha: reportedSha, context: found.context, state: found.state };
    if (batch.length < 100) break;
  }
  return null;
}

const slimCheck = (c) => ({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion ?? null });

async function checkRuns(get, repo, sha) {
  const runs = await paginate(get, `/repos/${repo}/commits/${sha}/check-runs`, { pick: (r) => r.check_runs ?? [] });
  return runs.map(slimCheck).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export async function collectSnapshot({ repo, mainBranch, requiredChecks, pinnedNumbers = [], token, apiBase, fetchImpl }) {
  const get = makeClient({ token, apiBase, fetchImpl });
  const pinned = new Set(pinnedNumbers);

  const rawPulls = await paginate(get, `/repos/${repo}/pulls?state=all&sort=created&direction=asc`);
  const pulls = [];
  for (const p of rawPulls) {
    const labels = (p.labels ?? []).map((l) => l.name).sort();
    const open = p.state === 'open';
    const wantChecks = open || pinned.has(p.number) || labels.some((l) => l.startsWith('module:'));
    const pr = {
      number: p.number,
      title: p.title ?? '',
      state: p.state,
      draft: Boolean(p.draft),
      merged_at: p.merged_at ?? null,
      head_sha: p.head?.sha ?? null,
      head_ref: p.head?.ref ?? null,
      labels,
      checks: wantChecks && p.head?.sha ? await checkRuns(get, repo, p.head.sha) : [],
    };
    if (open && p.head?.sha && labels.some((l) => l.startsWith('review:'))) {
      pr.review_status = await reviewStatusFor(get, repo, p.head.sha);
    }
    pulls.push(pr);
  }
  pulls.sort((a, b) => a.number - b.number);

  const main = await collectMain(get, { repo, mainBranch });
  return { repo, pulls, main };
}

export async function isTrustedProgressCommit(get, repo, c) {
  const meta = c.commit ?? {};
  const message = String(meta.message ?? '').trim();
  if (message !== PROGRESS_COMMIT_MESSAGE && message !== LEGACY_PROGRESS_COMMIT_MESSAGE) return false;
  for (const who of [meta.author, meta.committer]) {
    if (!who || who.name !== PROGRESS_BOT.name || who.email !== PROGRESS_BOT.email) return false;
  }
  for (const login of [c.author?.login, c.committer?.login]) {
    if (login != null && login !== PROGRESS_BOT.login) return false;
  }
  if ((c.parents ?? []).length !== 1) return false;
  const detail = await get(`/repos/${repo}/commits/${c.sha}`);
  const files = detail.files ?? [];
  return files.length === 1 && files[0].filename === PROGRESS_FILE && (detail.parents ?? []).length === 1;
}

export async function collectMain(get, { repo, mainBranch, lookback = MAIN_LOOKBACK }) {
  const commits = await get(`/repos/${repo}/commits?sha=${encodeURIComponent(mainBranch)}&per_page=${lookback}`);
  const headSha = commits[0]?.sha ?? null;
  const skipped = [];
  let ciSha = null;
  for (let i = 0; i < commits.length; i += 1) {
    const c = commits[i];
    if (i > 0 && c.sha !== (commits[i - 1].parents ?? [])[0]?.sha) break;
    if (!(await isTrustedProgressCommit(get, repo, c))) {
      ciSha = c.sha;
      break;
    }
    skipped.push(c.sha);
  }
  const checks = ciSha ? await checkRuns(get, repo, ciSha) : [];
  return { head_sha: headSha, ci_sha: ciSha, skipped_progress_shas: skipped, checks };
}
