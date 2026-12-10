import { AdminRole } from '../core/api.js';
import { BusinessApi, BusinessApiError } from '../core/business-api.js';
import { AdminAuthController } from '../core/controller.js';
import { formatDateTime, h } from './dom.js';
import { databaseStamp, ExecutiveReport, finance, GitHubData, marketing, missing, operations, overview, projects, unavailable } from './executive-reports.js';
import { icon } from './icons.js';
import { ShellLayout } from './shell-layout.js';

const sections = [
  ['', 'Tổng quan', 'home', 'Báo cáo điều hành'],
  ['van-hanh', 'Vận hành', 'truck', 'Báo cáo vận hành'],
  ['tai-chinh', 'Tài chính', 'wallet', 'Báo cáo tài chính'],
  ['marketing', 'Marketing', 'activity', 'Hiệu quả marketing'],
  ['du-an', 'Dự án', 'doc', 'Tiến độ dự án'],
] as const;
const ranges = [['today', 'Hôm nay'], ['7d', '7 ngày gần nhất'], ['month', 'Tháng này']] as const;

function failure(source: string, reason: unknown) {
  return source + ' · ' + (reason instanceof BusinessApiError && reason.status === 403 ? unavailable : missing + ' (chưa tải được nguồn)');
}

export class ExecutiveDashboard {
  private readonly api: BusinessApi;
  private generation = 0;
  private layout?: ShellLayout;
  private readonly current = sections.find(([path]) => path === location.pathname.split('/')[2]) ?? sections[0];
  private range = new URLSearchParams(location.search).get('range') ?? '7d';
  private readonly report = h('div', { class: 'exec-report' });
  private readonly status = h('p', { class: 'exec-source', role: 'status' });
  constructor(auth: AdminAuthController) {
    this.api = new BusinessApi(auth);
    if (!ranges.some(([key]) => key === this.range)) this.range = '7d';
  }

  mount({ layout, role }: { layout: ShellLayout; role: AdminRole }) {
    this.layout = layout;
    this.drawNav(role);
    const header = h('header', { class: 'exec-header' }, h('h1', {}, this.current[3]));
    const controls = h('div', { class: 'exec-controls' });
    if (!['marketing','du-an'].includes(this.current[0])) {
      const picker = h('select', { 'aria-label': 'Kỳ báo cáo' }, ...ranges.map(([value,label]) => h('option', { value }, label)));
      picker.value = this.range;
      picker.onchange = () => {
        this.range = picker.value;
        const url = new URL(location.href);
        url.searchParams.set('range', this.range);
        history.replaceState(null, '', url);
        this.drawNav(role);
        this.report.replaceChildren();
        this.resume();
      };
      controls.append(picker);
    }
    const refresh = h('button', { type: 'button', class: 'btn btn-secondary' }, icon('refresh', 16), 'Làm mới');
    refresh.onclick = () => this.resume();
    if (this.current[0] !== 'marketing') controls.append(refresh);
    header.append(controls);
    layout.content.replaceChildren(header, this.status, this.report);
    document.title = this.current[3] + ' · 11Ship';
    this.resume();
  }

  private drawNav(role: AdminRole) {
    const query = this.range === '7d' ? '' : '?range=' + this.range;
    this.layout?.renderExecutive(role, this.current[1], sections.map(([path, label, symbol]) => {
      const active = path === this.current[0];
      return h('a', { href: '/dieu-hanh/' + path + query, title: label, 'aria-label': label,
        class: 'side-link' + (active ? ' side-active' : ''), 'aria-current': active ? 'page' : undefined },
        icon(symbol), h('span', { class: 'side-label' }, label));
    }));
  }

  resume() { if (this.layout) void this.load(); }
  clearSensitiveView() {
    this.generation++;
    this.report.replaceChildren();
    this.status.textContent = '';
    this.api.clear();
  }
  unmount() { this.layout = undefined; this.clearSensitiveView(); }

  private async load() {
    const seq = ++this.generation;
    const path = this.current[0];
    this.status.textContent = 'Đang tải báo cáo…';
    this.report.setAttribute('aria-busy', 'true');
    const needsDb = path === '' || path === 'van-hanh' || path === 'tai-chinh';
    const needsGit = path === '' || path === 'du-an';
    const [db, gh] = await Promise.allSettled([
      needsDb ? this.api.call<ExecutiveReport>('/v1/admin/business/project/reports?range=' + this.range) : Promise.resolve(undefined),
      needsGit ? this.api.call<GitHubData>('/v1/admin/business/project/github') : Promise.resolve(undefined),
    ]);
    if (seq !== this.generation || !this.layout) return;
    const r = db.status === 'fulfilled' ? db.value : undefined;
    const github = gh.status === 'fulfilled' ? gh.value : undefined;
    const notices: string[] = [];
    if (needsDb) notices.push(r ? databaseStamp(r) : failure('PostgreSQL', db.status === 'rejected' && db.reason));
    if (needsGit) notices.push(github?.snapshot ?
      'GitHub · ' + (github.stale ? 'bản gần nhất ' : 'cập nhật ') + formatDateTime(github.snapshot.updated_at) :
      failure('GitHub', gh.status === 'rejected' && gh.reason));
    this.status.textContent = notices.join('  |  ');
    const snap = github?.snapshot;
    const content = path === 'du-an' ? projects(snap) : path === 'marketing' ? marketing() :
      path === 'tai-chinh' ? finance(r) : path === 'van-hanh' ? operations(r) : overview(r, snap);
    this.report.replaceChildren(...content);
    this.report.setAttribute('aria-busy', 'false');
  }
}
