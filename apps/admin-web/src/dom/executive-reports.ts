import { BusinessReports } from '../core/business-api.js';
import { formatDateTime, formatMoney, formatNumber, h, svg } from './dom.js';
import { marketingPlan, operatingModel, section } from './executive-plan.js';

export const missing = 'Thiếu dữ liệu';
export const unavailable = 'Chưa có quyền xem';
const number = (v?: number | null) => v == null ? missing : formatNumber(v);
const money = (v?: number | null) => v == null ? missing : formatMoney(v);
const day = (v: string) => v.slice(0, 10).split('-').reverse().join('/');
const repo = document.querySelector<HTMLLinkElement>('#project-repository')!.href;
const link = (path: string, label: string) => h('a', { href: repo + path, target: '_blank', rel: 'noopener noreferrer' }, label);
const note = (s: string) => h('p', { class: 'exec-note' }, s);
type WorkList = { count: number; items: { number: number; title: string; owners: string[]; milestone: string | null; due: string | null }[] };
type Milestones = { complete: boolean; items: { number: number; title: string; due: string | null }[] };
interface Snapshot { updated_at: string; issues: WorkList; pulls: WorkList; owner: WorkList | null; blocked: WorkList | null; milestones: Milestones | null }
export interface GitHubData { snapshot: Snapshot | null; stale: boolean }
interface Daily { day: string; completed: number; cancelled: number; active: number; other: number }
export interface ExecutiveReport extends BusinessReports { timeline?: Daily[] }

function metrics(items: [string, string][]) {
  return h('dl', { class: 'exec-metrics' }, ...items.map(([label, value]) =>
    h('div', { class: 'exec-metric' }, h('dt', {}, label), h('dd', { class: [missing, unavailable].includes(value) ? 'exec-empty' : '' }, value))));
}

function table(headings: string[], rows: (string | HTMLElement)[][]) {
  return h('div', { class: 'exec-table' }, h('table', {}, h('thead', {},
    h('tr', {}, ...headings.map(v => h('th', { scope: 'col' }, v)))),
    h('tbody', {}, ...rows.map(row => h('tr', {}, ...row.map(v => h('td', {}, v)))))));
}

function tradeCharts(data?: ExecutiveReport) {
  const rows = data?.timeline;
  const volume = section('Giao dịch theo ngày');
  const outcome = section('Kết quả xử lý');
  if (!rows?.length) {
    const status = rows === undefined && data ? 'Cần quyền xem cả Quán và Shipper.' : missing;
    volume.append(note(status)); outcome.append(note(status));
  } else {
    const totals = rows.map(r => r.completed + r.cancelled + r.active + r.other);
    const peak = Math.max(1, ...totals);
    const chart = svg('svg', { viewBox: '0 0 580 190', role: 'img', 'aria-label': 'Số giao dịch tạo theo ngày' });
    const slot = 560 / rows.length;
    rows.forEach((row, i) => {
      const height = 120 * totals[i] / peak;
      const x = 10 + slot * (i + 0.5);
      const rect = svg('rect', { x: String(x - slot * 0.33), y: String(146 - height), width: String(slot * 0.66), height: String(height), rx: '3' });
      const tip = svg('title', {}); tip.textContent = day(row.day) + ' · ' + totals[i]; rect.append(tip);
      chart.append(rect);
      if (rows.length <= 10 || i % Math.ceil(rows.length / 7) === 0) {
        for (const [y, value] of [[139 - height, String(totals[i])], [168, day(row.day).slice(0, 5)]] as const) {
          const t = svg('text', { x: String(x), y: String(y), 'text-anchor': 'middle' }); t.textContent = value; chart.append(t);
        }
      }
    });
    const total = totals.reduce((a, b) => a + b, 0);
    if (total === 0) {
      volume.append(note('Chưa có giao dịch nào được tạo trong kỳ này.'));
    } else {
      volume.append(chart);
    }
    volume.append(h('details', { class: 'exec-daily' }, h('summary', {}, 'Xem số liệu theo ngày'),
      table(['Ngày', 'Giao dịch'], rows.map((row, i) => [day(row.day), number(totals[i])]))));
    const list = h('dl', { class: 'exec-outcomes' });
    const ring = svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true', class: 'exec-ring' });
    ring.append(svg('circle', { cx:'60', cy:'60', r:'46', fill:'none', stroke:'#efede8', 'stroke-width':'12' }));
    let offset = 0;
    const colors = { completed: '#bf9100', cancelled: '#be493d', active: '#53596a', other: '#a3a5ae' };
    for (const [key, label] of [['completed','Hoàn tất'],['cancelled','Đã hủy'],['active','Đang xử lý'],['other','Từ chối, dừng hoặc chưa hoàn tất']] as const) {
      const value = rows.reduce((a, b) => a + b[key], 0);
      if (value && total) {
        const percent = value / total * 100;
        ring.append(svg('circle', { cx:'60', cy:'60', r:'46', fill:'none', stroke: colors[key], 'stroke-width':'12',
          pathLength:'100', 'stroke-dasharray': percent + ' ' + (100 - percent), 'stroke-dashoffset': String(-offset), transform:'rotate(-90 60 60)' }));
        offset += percent;
      }
      list.append(h('div', {}, h('dt', {}, label), h('dd', {}, number(value) + (total ? ' · ' + (100 * value / total).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + '%' : ''))));
    }
    const count = svg('text', { x: '60', y: '64', 'text-anchor': 'middle' }); count.textContent = number(total); ring.append(count);
    outcome.append(h('div', { class: 'exec-result' }, ring, list), note('Trạng thái hiện tại của giao dịch tạo trong kỳ. Lượt gọi lại tính theo yêu cầu ban đầu.'));
  }
  return h('div', { class: 'exec-columns' }, volume, outcome);
}

function work(title: string, list: WorkList | null | undefined, path = 'issues') {
  const box = section(title);
  if (!list) box.append(note(missing));
  else if (!list.count) box.append(note('0 mục đang mở.'));
  else box.append(table(['Công việc','Phụ trách','Mốc / hạn'], list.items.map(item => [
    link('/' + path + '/' + item.number, '#' + item.number + ' · ' + item.title),
    item.owners.join(', ') || missing, [item.milestone, item.due && day(item.due)].filter(Boolean).join(' · ') || missing])));
  return box;
}

export function overview(r?: ExecutiveReport, git?: Snapshot | null) {
  return [metrics([['Giao dịch tạo mới', number(r?.trade.transactions)], ['Giá trị tiền hàng', money(r?.trade.goods_vnd)],
    ['Khách mới từ chiến dịch', missing], ['PR đang mở', number(git?.pulls.count)]]), tradeCharts(r),
    work('Việc Owner cần xem · issue gắn nhãn agent:owner', git?.owner)];
}

export function operations(r?: ExecutiveReport) {
  const t = r?.trade;
  return [metrics([['Quán đã kích hoạt', number(t?.active_shops)], ['Shipper đang online', number(t?.online_shippers)],
    ['Khiếu nại trong kỳ', number(t?.quality.complaints)], ['Điểm đánh giá trung bình', number(t?.quality.average_stars)]]),
    tradeCharts(r), section('Quán có nhiều giao dịch', !t ? note(missing) : t.ranking.length ?
      table(['Quán','Giao dịch','Giá trị tiền hàng'], t.ranking.map(i => [i.name, number(i.orders), money(i.goods_vnd)])) : note(t.shops === null ? unavailable : 'Chưa có giao dịch trong kỳ.'))];
}

export function finance(r?: ExecutiveReport) {
  const data = r?.reports.money;
  const sum = (key: string) => {
    if (data?.status === 'FORBIDDEN') return unavailable;
    const v = data?.current?.summary.find(s => s.key === key)?.value;
    return money(typeof v === 'number' ? v : undefined);
  };
  const details = section('Sổ cái và đối soát');
  if (data?.current) details.append(note(data.current.basisLabel), table(['Chỉ số', 'Giá trị'], data.current.summary.map(s => [
    s.label, typeof s.value === 'number' ? (s.format.includes('vnd') ? money(s.value) : number(s.value)) : s.value ?? missing])));
  else details.append(note(data?.status === 'FORBIDDEN' ? unavailable : missing));
  return [metrics([['Giá trị tiền hàng', money(r?.trade.goods_vnd)], ['Phí nền tảng đã thu', sum('commission')],
    ['Số dư phí dịch vụ hiện tại', sum('balance')], ['Chênh lệch đối soát', sum('recon_diff')]]), details];
}

export function marketing() {
  return [metrics([['Ngân sách thử nghiệm', missing], ['Đã chi', missing], ['Khách mới', missing], ['Chi phí / khách mới', missing]]),
    section('Hiệu quả theo kênh', note('Thiếu dữ liệu chi phí chiến dịch và nguồn khách đặt đơn đầu tiên.'),
      table(['Kênh đề xuất', 'Chi phí', 'Khách mới', 'Chi phí / khách'], ['QR tại quán','Nhóm cộng đồng','Quảng cáo trả phí'].map(c => [c, missing, missing, missing]))),
    marketingPlan()];
}

export function projects(git?: Snapshot | null) {
  const ms = git?.milestones;
  const today = git ? new Date(Date.parse(git.updated_at) + 7 * 3600_000).toISOString().slice(0, 10) : '';
  const last = today ? new Date(Date.parse(today) + 6 * 86400_000).toISOString().slice(0, 10) : '';
  const soon = ms?.items.filter(m => m.due && m.due.slice(0, 10) >= today && m.due.slice(0, 10) <= last);
  const milestones = section('Mốc bàn giao');
  if (ms && !ms.complete) milestones.append(note('Hiển thị 100 mốc đầu tiên.'));
  if (!ms) milestones.append(note(missing));
  else if (!ms.items.length) milestones.append(note('GitHub hiện có 0 mốc đang mở.'));
  else milestones.append(table(['Mốc đang mở','Hạn'], ms.items.map(m => [link('/milestone/' + m.number, m.title), m.due ? day(m.due) : missing])));
  return [metrics([['Issue đang mở', number(git?.issues.count)], ['PR đang mở', number(git?.pulls.count)],
    ['Việc bị chặn', number(git?.blocked?.count)], ['Mốc đến hạn trong 7 ngày', number(ms?.complete ? soon?.length : undefined)]]),
    milestones, work('Việc bị chặn · nhãn blocked', git?.blocked),
    work('Issue mới cập nhật', git?.issues), work('PR mới cập nhật', git?.pulls, 'pull'),
    note('Hiển thị tối đa 4 mục mới cập nhật mỗi nhóm.'),
    link('', 'Mở kho dự án trên GitHub ↗'), operatingModel()];
}

export function databaseStamp(r: ExecutiveReport) {
  return 'PostgreSQL · ' + day(r.period.from_day) + ' – ' + day(r.period.to_day) + ' · cập nhật ' + formatDateTime(r.generated_at);
}
