import { Injectable } from '@nestjs/common';
import { PERMISSION_REPORT_READ } from '../../finance/finance-access/finance-access-constants';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminRightsReader } from '../admin-m12/admin-rights';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';

interface SearchResponse {
  total_count: number;
  incomplete_results: boolean;
  items: {
    number: number;
    title: string;
    assignees: { login: string }[];
    milestone: { title: string; due_on: string | null } | null;
  }[];
}

const repoApi = 'https://api.github.com/repos/trungtn87/11ship';

function request(url: URL | string) {
  return fetch(url, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': '11Ship-project-overview' },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
}

async function searchOpen(kind: 'issue' | 'pr', filter = '') {
  const url = new URL('https://api.github.com/search/issues');
  url.search = new URLSearchParams({
    q: 'repo:trungtn87/11ship is:open is:' + kind + filter,
    sort: 'updated', order: 'desc', per_page: '4',
  }).toString();
  const response = await request(url);
  if (!response.ok) throw new Error('GitHub search unavailable');
  const result = await response.json() as SearchResponse;
  if (result.incomplete_results !== false || !Number.isSafeInteger(result.total_count)) throw new Error('GitHub search incomplete');
  return {
    count: result.total_count,
    items: result.items.map(item => ({
      number: item.number, title: item.title, owners: item.assignees.map(person => person.login),
      milestone: item.milestone?.title ?? null, due: item.milestone?.due_on ?? null,
    })),
  };
}

async function openMilestones() {
  const response = await request(repoApi + '/milestones?state=open&sort=due_on&direction=asc&per_page=100');
  if (!response.ok) throw new Error('Milestones unavailable');
  const items = await response.json() as { number: number; title: string; due_on: string | null }[];
  return { complete: !(response.headers.get('link') ?? '').includes('rel="next"'),
    items: items.map(m => ({ number: m.number, title: m.title, due: m.due_on })) };
}

async function blockedIssues() {
  const label = await request(repoApi + '/labels/blocked');
  if (!label.ok) return null;
  return searchOpen('issue', ' label:"blocked"');
}

async function loadSnapshot() {
  const [issues, pulls, milestones, blocked, owner] = await Promise.all([
    searchOpen('issue'), searchOpen('pr'), openMilestones().catch(() => null),
    blockedIssues().catch(() => null), searchOpen('issue', ' label:"agent:owner"').catch(() => null),
  ]);
  return { updated_at: new Date().toISOString(), issues, pulls, milestones, blocked, owner };
}

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>;

@Injectable()
export class ProjectGitHub {
  private snapshot: Snapshot | null = null;
  private nextFetch = 0;
  private pending?: Promise<void>;
  private stale = false;

  constructor(
    private readonly tx: TransactionManager,
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
  ) {}

  async read(token: string | undefined) {
    const known = await this.actor.precheck(token, { required: false });
    await this.tx.withTransaction(async context => {
      (await this.rights.read(context, known)).require(PERMISSION_REPORT_READ);
    });
    if (!this.pending && Date.now() >= this.nextFetch) {
      this.pending = loadSnapshot().then(snapshot => {
        this.snapshot = snapshot;
        this.stale = false;
        this.nextFetch = Date.now() + 600_000;
      }).catch(() => {
        this.stale = true;
        this.nextFetch = Date.now() + 120_000;
      }).finally(() => { this.pending = undefined; });
    }
    await this.pending;
    return { snapshot: this.snapshot, stale: this.stale };
  }
}
