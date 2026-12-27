import { ACCOUNTS_BASE, AdminAccountsApi, createAccountsSource } from '../core/accounts-api.js';
import { ACTIVATION_BASE, AdminActivationApi } from '../core/activation-api.js';
import { ActivationController } from '../core/activation-controller.js';
import { AdminAuthApi, fetchTransport } from '../core/api.js';
import { AdminAuthController, Clock } from '../core/controller.js';
import { AdminProvisioningApi, PROVISIONING_BASE } from '../core/provisioning-api.js';
import { ProvisioningController } from '../core/provisioning-controller.js';
import { parseRoute, tokenFromFragment } from '../core/routes.js';
import { ActivationPage } from './activation-view.js';
import { AdminCatalogApi, CATALOG_BASE, createCatalogSource } from '../core/catalog-api.js';
import { AdminEinvoiceApi, createEinvoiceSource, EINVOICE_BASE } from '../core/finance-einvoice-api.js';
import { AdminFinanceApi, createFinanceAdminSource, FINANCE_BASE } from '../core/finance-api.js';
import { AdminFinanceOpsApi, createFinanceOpsSource } from '../core/finance-ops-api.js';
import { AdminModerationApi, createModerationSource } from '../core/moderation-api.js';
import { AdminShopApi, createShopSource, SHOPS_BASE } from '../core/shops-api.js';
import { AdminShipperApi, createShipperSource, SHIPPERS_BASE } from '../core/shippers-api.js';
import { AdminOrderApi, createOrderSource } from '../core/orders-api.js';
import { AdminOrderChatApi, createOrderChatSource } from '../core/order-chat-api.js';
import { AdminDeliveryApi, createDeliverySource, DELIVERIES_BASE } from '../core/deliveries-api.js';
import { AdminOpsApi, createOpsSource, OPS_BASE } from '../core/ops-api.js';
import { AdminFeedbackApi, createFeedbackSource, FEEDBACK_BASE } from '../core/feedback-api.js';
import { AdminNotificationApi, createNotificationSource, NOTIFICATIONS_BASE } from '../core/notifications-api.js';
import { AdminConfigApi, CONFIG_BASE, createConfigSource } from '../core/config-api.js';
import { AdminOperationsApi, createOperationsSource, OPERATIONS_BASE } from '../core/operations-api.js';
import { AdminReportApi, createReportSource, REPORTS_BASE } from '../core/reports-api.js';
import { ComplianceApi, ComplianceSource } from '../core/compliance-api.js';
import { ACCESS_BASE, AdminAccessApi, createAccessSource } from '../core/access-api.js';
import { AdminOverviewApi, createOverviewSource, OVERVIEW_BASE } from '../core/overview-api.js';
import { createShippingPolicySource, SHIPPING_POLICY_BASE, ShippingPolicyApi } from '../core/shipping-policy-api.js';
import { AdminSettingsApi, createSettingsSource, SETTINGS_BASE } from '../core/settings-api.js';
import { startReset } from './reset-start.js';
import { ShellApp } from './shell-app.js';
import { AdminView } from './view.js';

const DEVICE_KEY = '11admin.device_id';

function deviceId(): string {
  try {
    const stored = window.localStorage.getItem(DEVICE_KEY);
    if (stored !== null && /^web-[0-9a-f]{32}$/.test(stored)) {
      return stored;
    }
  } catch {
  }
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  const value = `web-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  try {
    window.localStorage.setItem(DEVICE_KEY, value);
  } catch {
  }
  return value;
}

const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

const root = document.getElementById('app');

function startActivation(host: HTMLElement): void {
  const hash = window.location.hash;
  const token = tokenFromFragment(hash);
  window.history.replaceState(null, '', '/activate');
  const controller = new ActivationController(new AdminActivationApi(fetchTransport(window.fetch.bind(window), { base: ACTIVATION_BASE })), clock);
  const page = new ActivationPage(host, controller);
  controller.subscribe((screen) => page.render(screen));
  page.render(controller.screen);
  if (hash !== '' && token === undefined) {
    controller.rejectLink();
    return;
  }
  void controller.begin(token);
}

function startAdmin(host: HTMLElement): void {
  let cachedDeviceId: string | undefined;
  const api = new AdminAuthApi(fetchTransport(window.fetch.bind(window)));
  const controller = new AdminAuthController(api, clock, () => (cachedDeviceId ??= deviceId()));
  const provisioning = new ProvisioningController(
    new AdminProvisioningApi(fetchTransport(window.fetch.bind(window), { base: PROVISIONING_BASE })),
    { csrf: () => controller.sessionCsrf, lost: () => controller.sessionLost(), refresh: () => controller.refreshSession() },
    clock,
    () => window.crypto.randomUUID(),
  );
  const shell = new ShellApp(
    provisioning,
    {
      pathname: () => window.location.pathname,
      search: () => window.location.search,
      push: (path) => window.history.pushState(null, '', path),
      onPop: (listener) => {
        window.addEventListener('popstate', listener);
        return () => window.removeEventListener('popstate', listener);
      },
      restart: () => window.location.assign('/'),
    },
    clock,
    createAccountsSource(new AdminAccountsApi(fetchTransport(window.fetch.bind(window), { base: ACCOUNTS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    () => controller.sessionLost(),
    () => window.crypto.randomUUID(),
    createSettingsSource(new AdminSettingsApi(fetchTransport(window.fetch.bind(window), { base: SETTINGS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createCatalogSource(new AdminCatalogApi(fetchTransport(window.fetch.bind(window), { base: CATALOG_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createShipperSource(new AdminShipperApi(fetchTransport(window.fetch.bind(window), { base: SHIPPERS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    undefined,
    createNotificationSource(new AdminNotificationApi(fetchTransport(window.fetch.bind(window), { base: NOTIFICATIONS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createShippingPolicySource(new ShippingPolicyApi(fetchTransport(window.fetch.bind(window), { base: SHIPPING_POLICY_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createDeliverySource(new AdminDeliveryApi(fetchTransport(window.fetch.bind(window), { base: DELIVERIES_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createFinanceAdminSource(new AdminFinanceApi(fetchTransport(window.fetch.bind(window), { base: FINANCE_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createOrderSource(new AdminOrderApi(fetchTransport(window.fetch.bind(window), { base: DELIVERIES_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createFeedbackSource(new AdminFeedbackApi(fetchTransport(window.fetch.bind(window), { base: FEEDBACK_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createFinanceOpsSource(new AdminFinanceOpsApi(fetchTransport(window.fetch.bind(window), { base: FINANCE_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    () => controller.sessionCsrf,
    createOverviewSource(new AdminOverviewApi(fetchTransport(window.fetch.bind(window), { base: OVERVIEW_BASE }))),
    createAccessSource(new AdminAccessApi(fetchTransport(window.fetch.bind(window), { base: ACCESS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createConfigSource(new AdminConfigApi(fetchTransport(window.fetch.bind(window), { base: CONFIG_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createReportSource(new AdminReportApi(fetchTransport(window.fetch.bind(window), { base: REPORTS_BASE })), window.fetch.bind(window), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createOperationsSource(new AdminOperationsApi(fetchTransport(window.fetch.bind(window), { base: OPERATIONS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createOpsSource(new AdminOpsApi(fetchTransport(window.fetch.bind(window), { base: OPS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createShopSource(new AdminShopApi(fetchTransport(window.fetch.bind(window), { base: SHOPS_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createOrderChatSource(new AdminOrderChatApi(fetchTransport(window.fetch.bind(window), { base: DELIVERIES_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createFinanceOpsSource(new AdminFinanceOpsApi(fetchTransport(window.fetch.bind(window), { base: FINANCE_BASE }), true), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    new ComplianceSource(new ComplianceApi(fetchTransport(window.fetch.bind(window), { base: '/v1' })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createModerationSource(new AdminModerationApi(fetchTransport(window.fetch.bind(window), { base: '/v1' })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
    createEinvoiceSource(new AdminEinvoiceApi(fetchTransport(window.fetch.bind(window), { base: EINVOICE_BASE })), {
      csrf: () => controller.sessionCsrf,
      refresh: () => controller.refreshSession(),
    }),
  );
  const view = new AdminView(host, controller, shell);
  controller.subscribe((screen) => view.render(screen));
  view.render(controller.screen);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void controller.recheck();
    }
  });
  void controller.start();
}

if (root !== null) {
  const entry = parseRoute(window.location.pathname).name;
  if (entry === 'activate') {
    startActivation(root);
  } else if (entry === 'reset') {
    startReset(root, '/');
  } else {
    startAdmin(root);
  }
}
