import { accountOf } from '../../client-shared/src/app.js';
import { createAuthClient } from '../../client-shared/src/auth/client.js';
import type { AuthIdentity, ClientApp } from '../../client-shared/src/auth/contract.js';
import { SessionStore } from '../../client-shared/src/auth/session.js';
import { SHIP_BRAND } from '../../client-shared/src/brand.js';
import { button, toast } from '../../client-shared/src/components.js';
import { staticConnection } from '../../client-shared/src/connection.js';
import { h } from '../../client-shared/src/dom.js';
import { initialSnapshot } from '../../client-shared/src/health.js';
import { LeaveController } from '../../client-shared/src/leave.js';
import { NOT_WIRED_PORTS } from '../../client-shared/src/ports.js';
import { FlowStore, type ScreenEnv } from '../../client-shared/src/screen.js';
import { loginScreen } from '../../client-shared/src/screens/auth.js';
import { failureBanner } from '../../client-shared/src/screens/feedback.js';
import { appPage } from '../../client-shared/src/screens/layout.js';
import { liveShopLocation, liveShopOnboarding, type LocationPicker } from '../../client-shared/src/screens/shop-live.js';
import { browserGeolocation, createShopController, type GeolocationPort } from '../../client-shared/src/shop-flow.js';
import { Registration } from './flow.js';
import { leafletPicker } from './location-map.js';
import { createMenuApi } from './menu-api.js';
import { menuScreen } from './menu-screen.js';
import { registrationScreen } from './registration-screen.js';

export function returnScreen(identity: AuthIdentity): 'menu' | 'driver-done' | 'shop-profile' {
  if (identity.activeRole === 'DRIVER') return 'driver-done';
  if (identity.onboarding.shop === 'COMPLETED') return 'menu';
  if (identity.onboarding.driver !== 'NOT_STARTED' && identity.onboarding.shop === 'NOT_STARTED') return 'driver-done';
  return 'shop-profile';
}

export function start(root: HTMLElement, origin: string, fetcher: typeof fetch, geo: GeolocationPort = browserGeolocation(navigator), resolveImage?: (id: string) => string, picker: LocationPicker = leafletPicker) {
  const store = new SessionStore();
  const authFor = (app: ClientApp) => createAuthClient({ app, sessionStore: store, fetch: fetcher, baseUrl: origin });
  const clients = { FOOD: authFor('FOOD'), SHIP: authFor('SHIP') };
  const newFlow = () => new Registration(app => clients[app]);
  let flow = newFlow();
  const leave = new LeaveController();
  const shop = createShopController({ auth: clients.FOOD, geo });
  const menu = createMenuApi(origin, store, fetcher, resolveImage);
  const login = loginScreen(SHIP_BRAND, {
    afterLogin: { id: 'resume' }, afterRegister: { id: 'register' }, guestHome: { id: 'register' },
  }, false);
  const env: ScreenEnv = {
    mode: 'live', brand: SHIP_BRAND, ports: NOT_WIRED_PORTS, flows: new FlowStore(),
    get auth() { return clients[flow.app]; },
    get account() { const identity = store.identity(); return identity && accountOf(identity); },
    shop, guard: guard => leave.register(guard), dialogHost: undefined, toast,
    go: id => leave.request(() => navigate(id)), back: () => leave.request(restart),
    isWired: feature => feature === 'auth.login', featureReason: () => '', testSmsNotice: false,
    connection: staticConnection({ health: initialSnapshot(), build: { kind: 'loading' }, origin }),
  };
  function show(node: HTMLElement) {
    root.replaceChildren(node);
    window.scrollTo(0, 0);
    const heading = root.querySelector<HTMLElement>('h1') ?? root.querySelector<HTMLElement>('header');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus({ preventScroll: true });
  }
  function restart() {
    clients[flow.app].resetRegisterFlow();
    flow = newFlow();
    renderFlow();
  }
  function renderFlow() {
    show(registrationScreen(flow, navigate, restart));
  }
  function openMenu() {
    const panel = h('div', { class: 'c-stack', 'aria-live': 'polite' }, 'Đang mở menu…');
    show(appPage({ title: 'Menu của quán', body: [panel] }));
    const open = async () => {
      if (!panel.isConnected) return;
      panel.replaceChildren('Đang mở menu…');
      if (store.identity()?.activeRole !== 'SHOP_OWNER') {
        const answer = await clients.FOOD.selectContext('SHOP_OWNER');
        if (!panel.isConnected || answer.kind === 'stale') return;
        if (answer.kind === 'failure') {
          panel.replaceChildren(failureBanner(answer.code, { onRetry: () => void open() }),
            button({ label: 'Hoàn tất', kind: 'secondary', onClick: () => navigate('done') }));
          return;
        }
      }
      show(menuScreen(menu, () => navigate('done')));
    };
    void open();
  }
  function navigate(id: string) {
    leave.clear();
    switch (id) {
      case 'register': restart(); return;
      case 'login':
        clients[flow.app].resetRegisterFlow();
        flow = newFlow();
        show(login.render(env, 'default')); return;
      case 'resume': {
        const identity = store.identity();
        navigate(identity ? returnScreen(identity) : 'login');
        return;
      }
      case 'logout':
        void clients[flow.app].logout();
        return;
      case 'shop-onboarding':
      case 'shop-profile':
        show(liveShopOnboarding(env, shop, () => navigate('menu'))); return;
      case 'shop-location': show(liveShopLocation(env, shop, picker)); return;
      case 'menu': openMenu(); return;
      case 'shop-start':
      case 'shop-question': flow.step = 'shop-question'; break;
      case 'driver-done': flow.step = 'driver-done'; break;
      case 'done': flow.step = 'done'; break;
    }
    renderFlow();
  }
  store.subscribe(state => {
    if (state.kind === 'anonymous') {
      shop.reset();
      leave.clear();
      flow = newFlow();
      navigate('login');
    }
  });
  window.addEventListener('beforeunload', event => { if (leave.dirty()) event.preventDefault(); });
  renderFlow();
  // Preview/test hook: the real session ends by expiry or reload; the preview test simulates that.
  return { signOut: () => navigate('logout') };
}
