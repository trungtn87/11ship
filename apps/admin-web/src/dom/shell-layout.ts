import { AdminRole } from '../core/api.js';
import { activeMenuId, breadcrumb, compactSidebar, DRAWER_QUERY, Grants, MENU, MenuGroup, visibleMenu } from '../core/menu.js';
import { formatRoute, Route } from '../core/routes.js';
import { brand, h, message } from './dom.js';
import { icon } from './icons.js';
import { renderMenu } from './sidebar.js';

const COLLAPSE_KEY = '11admin.sidebar';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ShellOptions {
  readonly onLogout: () => void;
  readonly store?: KeyValueStore;
  readonly initial?: { readonly collapsed?: boolean; readonly drawerOpen?: boolean; readonly accountMenuOpen?: boolean };
  readonly viewport?: DrawerViewport;
}

export interface DrawerViewport {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

export interface ShellState {
  readonly role: AdminRole;
  readonly grants: Grants;
  readonly route: Route;
  readonly navigate: (route: Route) => void;
}

export interface ShellLayout {
  readonly root: HTMLElement;
  readonly content: HTMLElement;
  readonly notice: HTMLElement;
  readonly error: HTMLElement;
  readonly logout: HTMLButtonElement;
  readonly logoutLabel: HTMLElement;
  render(state: ShellState): void;
  renderExecutive(role: AdminRole, title: string, links: HTMLElement[]): void;
  setComplianceCount?(count: number): void;
  setDrawer(open: boolean): void;
  dispose(): void;
}

function readCollapsed(store: KeyValueStore | undefined): boolean {
  try {
    return store?.getItem(COLLAPSE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function writeCollapsed(store: KeyValueStore | undefined, collapsed: boolean): void {
  try {
    store?.setItem(COLLAPSE_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
  }
}

function accountOf(role: AdminRole): { readonly name: string; readonly caption: string } {
  return role === 'SYSTEM' ? { name: 'SYSTEM', caption: 'Tài khoản hệ thống' } : { name: 'ADMIN', caption: 'Quản trị viên' };
}

export function buildShell(options: ShellOptions): ShellLayout {
  let collapsed = options.initial?.collapsed ?? readCollapsed(options.store);
  let drawerOpen = options.initial?.drawerOpen ?? false;
  let accountOpen = options.initial?.accountMenuOpen ?? false;
  const expanded = new Set<string>();
  let lastActive: string | undefined;
  let last: ShellState | undefined;
  const viewport: DrawerViewport | undefined = options.viewport ?? (typeof window.matchMedia === 'function' ? window.matchMedia(DRAWER_QUERY) : undefined);
  const compact = (): boolean => compactSidebar(collapsed, viewport?.matches === true);

  const root = h('div', { class: 'shell' });
  const nav = h('nav', { class: 'side-nav', id: 'side-nav', 'aria-label': 'Chức năng quản trị' });
  const toggle = h('button', { type: 'button', class: 'side-toggle', 'aria-controls': 'side-nav' });
  const accountButton = h('button', { type: 'button', class: 'side-more', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'account-menu', 'aria-label': 'Menu tài khoản' }, icon('more'));
  const accountName = h('span', { class: 'side-account-name' });
  const accountCaption = h('span', { class: 'side-account-caption' });
  const logoutLabel = h('span', {}, 'Đăng xuất');
  const logout = h('button', { type: 'button', class: 'menu-item menu-item-danger', role: 'menuitem' }, icon('log-out', 18), logoutLabel);
  const resetEntry = h('span', { class: 'menu-slot' });
  const menu = h(
    'div',
    { id: 'account-menu', class: 'account-menu', role: 'menu', 'aria-label': 'Tài khoản', hidden: true },
    h('button', { type: 'button', class: 'menu-item', role: 'menuitem', 'aria-disabled': 'true' }, icon('user', 18), h('span', {}, 'Hồ sơ của tôi'), h('span', { class: 'side-badge' }, 'Sắp có')),
    resetEntry,
    logout,
  );
  const foot = h(
    'div',
    { class: 'side-foot' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, icon('user', 18)),
    h('span', { class: 'side-account' }, accountName, accountCaption),
    accountButton,
    menu,
  );
  const identity = brand();
  const workspaceLink = h('a', { class: 'workspace-switch', href: '/dieu-hanh/' }, 'Trang điều hành →');
  const closeDrawer = h('button', { type: 'button', class: 'drawer-close', 'aria-label': 'Đóng menu' }, icon('x', 20));
  const sidebar = h('aside', { class: 'sidebar' }, h('div', { class: 'side-head' }, identity, toggle, closeDrawer), nav, foot);
  const scrim = h('button', { type: 'button', class: 'shell-scrim', tabindex: '-1', 'aria-label': 'Đóng menu' });
  const hamburger = h('button', { type: 'button', class: 'shellbar-menu', 'aria-label': 'Mở menu', 'aria-controls': 'side-nav', 'aria-expanded': 'false' }, icon('menu', 24));
  const crumbs = h('ol', { class: 'crumbs' });
  const roleChip = h('span', { class: 'shellbar-role' });
  const help = h('button', { type: 'button', class: 'shellbar-help', 'aria-disabled': 'true', title: 'Trợ giúp - Sắp có', 'aria-label': 'Trợ giúp, sắp có' }, icon('help', 22));
  const bar = h(
    'header',
    { class: 'shellbar' },
    hamburger,
    h('nav', { class: 'crumbs-nav', 'aria-label': 'Vị trí hiện tại' }, crumbs),
    workspaceLink,
    help,
    h('span', { class: 'shellbar-account' }, h('span', { class: 'avatar avatar-small', 'aria-hidden': 'true' }, icon('user', 16)), roleChip),
  );
  const notice = message('notice', 'shell-notice');
  const error = message('error', 'shell-error');
  const content = h('div', { class: 'content-area', id: 'content', tabindex: '-1' });
  const body = h('div', { class: 'shell-body' }, bar, h('main', { class: 'shell-main' }, notice, error, content));
  root.append(sidebar, scrim, body);

  const closeAccountMenu = (): void => {
    accountOpen = false;
    menu.hidden = true;
    accountButton.setAttribute('aria-expanded', 'false');
  };
  const apply = (): void => {
    root.classList.toggle('shell-collapsed', compact());
    root.classList.toggle('shell-drawer-open', drawerOpen);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Mở rộng menu' : 'Thu gọn menu');
    toggle.title = collapsed ? 'Mở rộng menu' : 'Thu gọn menu';
    toggle.replaceChildren(icon(collapsed ? 'chevrons-right' : 'chevrons-left'));
    hamburger.setAttribute('aria-expanded', String(drawerOpen));
    scrim.hidden = !drawerOpen;
    sidebar.inert = viewport?.matches === true && !drawerOpen;
    body.inert = viewport?.matches === true && drawerOpen;
    menu.hidden = !accountOpen;
    accountButton.setAttribute('aria-expanded', String(accountOpen));
  };
  let complianceCount = 0;
  const showComplianceCount = (): void => {
    const link = nav.querySelector('a[href="' + formatRoute({ name: 'compliance' }) + '"]');
    if (!link) return;
    link.querySelector('.cal-badge')?.remove();
    const label = link.querySelector('.side-label')?.textContent ?? 'Hành chính';
    link.setAttribute('aria-label', complianceCount ? label + ', ' + complianceCount + ' nhắc hạn' : label);
    if (complianceCount) link.append(h('span', { class: 'side-badge cal-badge' }, String(complianceCount)));
  };
  const redraw = (): void => {
    if (last === undefined) {
      return;
    }
    const state = last;
    const groups: readonly MenuGroup[] = visibleMenu(state.role, state.grants);
    renderMenu(nav, {
      groups,
      route: state.route,
      collapsed: compact(),
      expanded,
      navigate: (route) => {
        drawerOpen = false;
        closeAccountMenu();
        apply();
        state.navigate(route);
      },
      toggle: (id) => {
        if (expanded.has(id)) {
          expanded.delete(id);
        } else {
          expanded.add(id);
        }
        redraw();
        nav.querySelector<HTMLButtonElement>(`[aria-controls="side-sub-${id}"]`)?.focus();
      },
    });
    showComplianceCount();
  };
  const setCollapsed = (value: boolean): void => {
    collapsed = value;
    writeCollapsed(options.store, collapsed);
    apply();
    redraw();
  };
  toggle.addEventListener('click', () => setCollapsed(!collapsed));
  hamburger.addEventListener('click', () => {
    drawerOpen = !drawerOpen;
    apply();
    if (drawerOpen) {
      nav.querySelector<HTMLElement>('a, button')?.focus();
    }
  });
  const dismissDrawer = (): void => {
    drawerOpen = false;
    apply();
    hamburger.focus();
  };
  scrim.addEventListener('click', dismissDrawer);
  closeDrawer.addEventListener('click', dismissDrawer);
  accountButton.addEventListener('click', () => {
    accountOpen = !accountOpen;
    apply();
    if (accountOpen) {
      menu.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    }
  });
  logout.addEventListener('click', () => {
    closeAccountMenu();
    options.onLogout();
  });
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') {
      return;
    }
    if (accountOpen) {
      closeAccountMenu();
      accountButton.focus();
    } else if (drawerOpen) {
      drawerOpen = false;
      apply();
      hamburger.focus();
    }
  });
  const outside = (event: MouseEvent): void => {
    if (accountOpen && event.target instanceof Node && !foot.contains(event.target)) {
      closeAccountMenu();
    }
  };
  document.addEventListener('click', outside);
  const onViewport = (): void => {
    root.classList.add('shell-instant');
    drawerOpen = false;
    closeAccountMenu();
    apply();
    redraw();
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => root.classList.remove('shell-instant')));
  };
  viewport?.addEventListener('change', onViewport);
  root.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[aria-disabled="true"]') !== null) {
      event.preventDefault();
    }
  });

  const setAccount = (role: AdminRole) => {
    const account = accountOf(role);
    accountName.textContent = account.name;
    accountCaption.textContent = account.caption;
    accountCaption.title = account.caption;
    roleChip.textContent = account.name;
  };
  apply();
  return {
    root,
    content,
    notice,
    error,
    logout,
    logoutLabel,
    setComplianceCount: (count) => {
      complianceCount = count;
      showComplianceCount();
    },
    setDrawer: (open) => {
      drawerOpen = open;
      apply();
    },
    dispose: () => {
      document.removeEventListener('click', outside);
      viewport?.removeEventListener('change', onViewport);
    },
    renderExecutive: (role, title, links) => {
      identity.replaceChildren(...brand('11 Điều hành', 'Báo cáo').childNodes);
      workspaceLink.href = '/';
      workspaceLink.textContent = 'Admin Web →';
      nav.setAttribute('aria-label', 'Báo cáo điều hành');
      nav.replaceChildren(...links);
      crumbs.replaceChildren(h('li', {}, 'Trang điều hành'), h('li', { 'aria-current': 'page' }, title));
      setAccount(role);
    },
    render: (state) => {
      last = state;
      const activeId = activeMenuId(state.route);
      if (activeId !== lastActive) {
        if (lastActive === undefined && state.route.name === 'home') expanded.add('users');
        lastActive = activeId;
        for (const group of MENU) {
          for (const item of group.items) {
            if (item.children?.some((child) => child.id === activeId) === true) {
              expanded.add(item.id);
            }
          }
        }
      }
      setAccount(state.role);
      crumbs.replaceChildren(
        ...breadcrumb(state.route).map((text, index, all) => h('li', index === all.length - 1 ? { 'aria-current': 'page' } : {}, text)),
      );
      resetEntry.replaceChildren(
        state.role === 'SYSTEM'
          ? h('button', { type: 'button', class: 'menu-item', role: 'menuitem', 'aria-disabled': 'true', title: 'SYSTEM khôi phục bằng công cụ trên máy chủ' }, icon('key', 18), h('span', {}, 'Đặt lại mật khẩu'), h('span', { class: 'side-badge' }, 'Máy chủ'))
          : h('a', { href: formatRoute({ name: 'reset' }), class: 'menu-item', role: 'menuitem' }, icon('key', 18), h('span', {}, 'Đặt lại mật khẩu')),
      );
      redraw();
    },
  };
}
