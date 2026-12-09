import { AdminAuthController } from '../core/controller.js';
import { brand, h } from './dom.js';
import { icon, UiIconName } from './icons.js';
import { ShellLayout } from './shell-layout.js';

function destination(title: string, description: string, href: string, symbol: UiIconName) {
  return h('article', { class: 'workspace-card' }, icon(symbol, 36), h('h2', {}, title), h('p', {}, description),
    h('a', { href, class: 'btn btn-primary' }, 'Vào ' + title + ' →'));
}

export class WorkspaceChooser {
  private host?: HTMLElement;
  constructor(private readonly auth: AdminAuthController) {}
  mount({ layout }: { layout: ShellLayout }) {
    this.host = layout.root;
    this.host.className = 'workspace-chooser';
    this.resume();
  }
  resume() {
    if (!this.host) return;
    const logout = h('button', { type: 'button', class: 'btn btn-secondary' }, 'Đăng xuất');
    logout.onclick = () => void this.auth.logout();
    this.host.replaceChildren(h('header', {}, brand('11Ship', 'Mini Business'), logout),
      h('main', {}, h('h1', {}, 'Chọn nơi làm việc'), h('div', { class: 'workspace-destinations' },
        destination('Admin Web', 'Quản trị tài khoản, đơn hàng và cấu hình hệ thống.', '/', 'shield'),
        destination('Trang điều hành', 'Xem báo cáo kinh doanh, marketing và tiến độ dự án.', '/dieu-hanh/', 'activity')),
        h('a', { href: '/business/overview' }, 'Mở bảng vận hành Mini Business')));
  }
  clearSensitiveView() { this.host?.replaceChildren(); }
  unmount() { this.clearSensitiveView(); this.host = undefined; }
}
