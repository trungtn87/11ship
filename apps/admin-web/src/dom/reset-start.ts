import { fetchTransport } from '../core/api.js';
import { AdminRecoveryApi, RECOVERY_BASE } from '../core/recovery-api.js';
import { RecoveryController } from '../core/recovery-controller.js';
import { ResetPage } from './reset-view.js';

export function startReset(host: HTMLElement, loginHref: string): void {
  const controller = new RecoveryController(new AdminRecoveryApi(fetchTransport(window.fetch.bind(window), { base: RECOVERY_BASE })), () => window.crypto.randomUUID());
  const page = new ResetPage(host, {
    wired: true,
    loginHref,
    retryConfig: () => void controller.start(),
    sendCode: (phone) => void controller.sendCode(phone),
    verify: (code) => void controller.verify(code),
    resend: () => void controller.resend(),
    setPassword: (password) => void controller.setPassword(password),
    toLogin: () => {
      controller.leave();
      window.location.assign(loginHref);
    },
  });
  controller.subscribe((screen) => page.render(screen));
  page.render(controller.screen);
  void controller.start();
}
