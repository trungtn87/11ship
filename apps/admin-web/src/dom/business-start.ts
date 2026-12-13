import { AdminAuthApi, fetchTransport } from '../core/api.js';
import { AdminAuthController, Clock } from '../core/controller.js';
import { AdminView, ShellHost } from './view.js';

export interface BusinessHost extends ShellHost {
  resume(): void;
  clearSensitiveView(): void;
}

export function startBusiness(root: HTMLElement, host: (auth: AdminAuthController) => BusinessHost, resetPath: string) {
  const clock: Clock = { now: () => Date.now(), setTimeout: (f, ms) => window.setTimeout(f, ms), clearTimeout: id => window.clearTimeout(id as number) };
  const device = () => {
    try {
      const old = localStorage.getItem('11admin.device_id');
      if (old && /^web-[0-9a-f]{32}$/.test(old)) return old;
    } catch {}
    const value = 'web-' + crypto.randomUUID().replaceAll('-', '');
    try { localStorage.setItem('11admin.device_id', value); } catch {}
    return value;
  };
  const auth = new AdminAuthController(new AdminAuthApi(fetchTransport(window.fetch.bind(window))), clock, device);
  const dashboard = host(auth);
  const view = new AdminView(root, auth, dashboard, resetPath);
  auth.subscribe(screen => view.render(screen));
  view.render(auth.screen);
  void auth.start();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void auth.recheck(); });
  window.addEventListener('pagehide', () => dashboard.clearSensitiveView());
  window.addEventListener('pageshow', async () => {
    if (auth.screen.name === 'shell') { await auth.recheck(); if (auth.screen.name === 'shell') dashboard.resume(); }
  });
}
