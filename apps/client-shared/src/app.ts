import { createAuthClient, LogoutResult } from './auth/client.js';
import { AuthIdentity } from './auth/contract.js';
import { AppBrand } from './brand.js';
import { toast } from './components.js';
import { ConsentOffer } from './consent.js';
import { liveConnection } from './connection.js';
import { ConnectionBanner, createConnectionBanner } from './connection-ui.js';
import { loadBuildInfo } from './environment.js';
import { FeatureId, featureStatus, isWired } from './features.js';
import { HealthMonitor } from './health.js';
import { NOT_WIRED_PORTS } from './ports.js';
import { LeaveController } from './leave.js';
import { createDriverController } from './driver-flow.js';
import { createRecoveryController } from './recovery-flow.js';
import { createRegisterController } from './register-flow.js';
import { browserGeolocation, createShopController } from './shop-flow.js';
import { HistoryPort, RouteDef, Router, RouteTable } from './router.js';
import { AccountView, FlowStore, ScreenDef, ScreenEnv } from './screen.js';
import { STATE_COPY } from './states.js';
import { maskPhone } from './validation.js';

export const HEALTH_POLL_MS = 30_000;

export interface AppDefinition {
  readonly brand: AppBrand;
  readonly screens: readonly ScreenDef[];
  readonly homeId: string;
  readonly fallbackPath: string;
  readonly loginPath: string;
  readonly flowStart: Readonly<Record<string, string>>;
  readonly testSmsNotice: boolean;
  readonly register?: { readonly consent: ConsentOffer };
  readonly shopOnboarding?: true;
  readonly driverProfile?: true;
}

const REGISTER_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>(['auth.register', 'auth.registerOtp']);
const ACCOUNT_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>(['auth.resetRequest', 'auth.login', 'auth.logout', 'customer.profileSave', 'account.read']);
const SHOP_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>(['shop.draftSave', 'shop.location', 'shop.complete']);

const DRIVER_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>(['driver.submit', 'driver.statusRead']);

const MAX_TIMER_MS = 2_147_483_647;

export function isLocalHttpsRuntime(location: { readonly protocol: string; readonly hostname: string }): boolean {
  return location.protocol === 'https:' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]');
}

export function accountOf(identity: AuthIdentity): AccountView {
  const driverStates = { NOT_STARTED: 'NONE', PENDING_APPROVAL: 'PENDING', ACTIVE: 'ACTIVE', SUSPENDED: 'SUSPENDED', CLOSING: 'CLOSING', CLOSED: 'CLOSED' } as const;
  const driverStatus = driverStates[identity.onboarding.driver];
  const shopState = identity.onboarding.shop === 'COMPLETED' ? 'COMPLETE' : identity.onboarding.shop === 'INCOMPLETE' ? 'DRAFT' : 'NONE';
  return {
    fullName: identity.profile.fullName,
    phoneMasked: maskPhone(identity.phoneNormalized) ?? '••• •••• •••',
    roles: identity.availableRoles,
    activeRole: identity.activeRole,
    shop: { state: shopState },
    ...(driverStatus === undefined ? {} : { driver: { status: driverStatus } }),
  };
}

export function routeTable(definition: AppDefinition): RouteTable {
  const routes: RouteDef[] = definition.screens.flatMap((screen) => (screen.path === undefined ? [] : [{ id: screen.id, path: screen.path, access: screen.access, flow: screen.flow }]));
  return { routes, fallback: definition.fallbackPath, loginPath: definition.loginPath, flowStart: definition.flowStart };
}

export function windowHistory(): HistoryPort {
  return {
    pathname: () => window.location.pathname,
    push: (path) => window.history.pushState(null, '', path),
    replace: (path) => window.history.replaceState(null, '', path),
    onPop: (listener) => {
      window.addEventListener('popstate', listener);
      return () => window.removeEventListener('popstate', listener);
    },
  };
}

interface Stamp {
  readonly ui: number;
}

function stampOf(state: unknown): number | undefined {
  const value = (state as Partial<Stamp> | null)?.ui;
  return typeof value === 'number' ? value : undefined;
}

export function guardedHistory(leave: LeaveController): HistoryPort {
  let index = stampOf(window.history.state) ?? 0;
  window.history.replaceState({ ui: index } satisfies Stamp, '', window.location.pathname + window.location.search);
  let undoing = false;
  let bypass = false;
  return {
    pathname: () => window.location.pathname,
    push: (path) => {
      index += 1;
      window.history.pushState({ ui: index } satisfies Stamp, '', path);
    },
    replace: (path) => window.history.replaceState({ ui: index } satisfies Stamp, '', path),
    onPop: (listener) => {
      const onPopState = (event: PopStateEvent): void => {
        const target = stampOf(event.state);
        if (undoing) {
          undoing = false;
          return;
        }
        if (bypass) {
          bypass = false;
          index = target ?? index;
          listener();
          return;
        }
        if (!leave.dirty()) {
          index = target ?? index;
          listener();
          return;
        }
        if (target !== undefined && target !== index) {
          const delta = index - target;
          undoing = true;
          window.history.go(delta);
          leave.request(() => {
            bypass = true;
            window.history.go(-delta);
          });
          return;
        }
        index += 1;
        window.history.pushState({ ui: index } satisfies Stamp, '', window.location.pathname + window.location.search);
        leave.request(() => {
          bypass = true;
          window.history.back();
        });
      };
      window.addEventListener('popstate', onPopState);
      return () => window.removeEventListener('popstate', onPopState);
    },
  };
}

export function startLive(root: HTMLElement, definition: AppDefinition): Router {
  const flows = new FlowStore();
  const table = routeTable(definition);
  const routerRef: { current: Router | undefined } = { current: undefined };
  const leave = new LeaveController();
  const monitor = new HealthMonitor({
    fetch: (input, init) => window.fetch(input, init),
    intervalMs: HEALTH_POLL_MS,
    shouldPoll: () => document.visibilityState !== 'hidden',
  });
  const connection = liveConnection(monitor, window.location.origin);
  const auth =
    isLocalHttpsRuntime(window.location)
      ? createAuthClient({ fetch: (input, init) => window.fetch(input, init), app: definition.brand.id === 'FOOD' ? 'FOOD' : 'SHIP' })
      : undefined;
  const register = auth === undefined || definition.register === undefined ? undefined : createRegisterController({ auth, flows, consent: definition.register.consent });
  const recovery = auth === undefined ? undefined : createRecoveryController({ auth });
  const shop = auth === undefined || definition.shopOnboarding !== true ? undefined : createShopController({ auth, geo: browserGeolocation(window.navigator) });
  const driver = auth === undefined || definition.driverProfile !== true ? undefined : createDriverController({ auth });
  let signingOut = false;
  const signOut = async (): Promise<LogoutResult> => {
    if (auth === undefined) {
      return { hadSession: false, serverRevoked: false };
    }
    signingOut = true;
    const pending = auth.logout();
    signingOut = false;
    const result = await pending;
    return result.kind === 'ok' ? result.value : { hadSession: true, serverRevoked: false };
  };
  const env: ScreenEnv = {
    mode: 'live',
    brand: definition.brand,
    ports: NOT_WIRED_PORTS,
    flows,
    get account(): AccountView | undefined {
      const identity = auth?.session.identity();
      return identity === undefined ? undefined : accountOf(identity);
    },
    ...(register === undefined ? {} : { register }),
    ...(recovery === undefined ? {} : { recovery }),
    ...(auth === undefined ? {} : { auth, signOut }),
    ...(shop === undefined ? {} : { shop }),
    ...(driver === undefined ? {} : { driver }),
    go: (id) => leave.request(() => routerRef.current?.go(id)),
    back: () =>
      leave.request(() => {
        if (window.history.length > 1) {
          window.history.back();
        } else {
          routerRef.current?.go(definition.homeId);
        }
      }),
    guard: (guard) => leave.register(guard),
    toast: (text) => toast(text),
    dialogHost: undefined,
    connection,
    isWired: (feature) => (register !== undefined && REGISTER_FEATURES.has(feature)) || (auth !== undefined && ACCOUNT_FEATURES.has(feature)) || (shop !== undefined && SHOP_FEATURES.has(feature)) || (driver !== undefined && DRIVER_FEATURES.has(feature)) || isWired(feature),
    featureReason: (feature) => featureStatus(feature).reason,
    testSmsNotice: definition.testSmsNotice,
  };
  let first = true;
  let connectionBanner: ConnectionBanner | undefined;
  const focusHeading = (content: HTMLElement): void => {
    const heading = content.querySelector<HTMLElement>('h1');
    if (heading !== null) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
  };
  const router = new Router(table, guardedHistory(leave), {
    state: () => ({ signedIn: auth?.session.state().kind === 'authenticated', flows: flows.names() }),
    render: (route) => {
      const screen = definition.screens.find((candidate) => candidate.id === route.id);
      if (screen === undefined) {
        return;
      }
      leave.clear();
      const content = screen.render(env, 'default');
      root.replaceChildren(content);
      connectionBanner?.dispose();
      connectionBanner = undefined;
      if (screen.hideConnectionBanner !== true) {
        connectionBanner = createConnectionBanner(connection, { focusFallback: () => focusHeading(content) });
        const bar = content.querySelector(':scope > header');
        if (bar === null) {
          content.prepend(connectionBanner.element);
        } else {
          bar.after(connectionBanner.element);
        }
      }
      document.title = `${screen.title} · ${definition.brand.name}`;
      window.scrollTo(0, 0);
      if (!first) {
        focusHeading(content);
      }
      first = false;
    },
  });
  routerRef.current = router;
  if (auth !== undefined) {
    let wasSignedIn = auth.session.state().kind === 'authenticated';
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const watch = (state: ReturnType<typeof auth.session.state>): void => {
      if (expiryTimer !== undefined) {
        clearTimeout(expiryTimer);
        expiryTimer = undefined;
      }
      if (state.kind === 'authenticated') {
        wasSignedIn = true;
        expiryTimer = setTimeout(() => void auth.session.state(), Math.min(Math.max(state.expiresAtMs - Date.now(), 0) + 50, MAX_TIMER_MS));
        return;
      }
      const ended = wasSignedIn;
      wasSignedIn = false;
      if (ended) {
        flows.clear();
      }
      if (ended && !signingOut) {
        leave.clear();
        toast(STATE_COPY.sessionExpired.text);
        router.go('login');
      }
    };
    auth.session.subscribe(watch);
  }
  window.addEventListener('beforeunload', (event) => {
    if (leave.dirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  router.start();
  window.addEventListener('offline', () => monitor.markOffline());
  window.addEventListener('online', () => void monitor.check());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void monitor.check();
    }
  });
  monitor.start();
  void loadBuildInfo({ fetch: (input, init) => window.fetch(input, init) }).then((build) => connection.setBuild(build));
  return router;
}
