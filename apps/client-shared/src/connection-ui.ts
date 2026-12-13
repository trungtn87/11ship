import { button, setButtonLabel } from './components.js';
import { ConnectionState, ConnectionView } from './connection.js';
import { formatDateTime, h, setText } from './dom.js';
import { HEALTH_COPY, HealthPhase } from './errors.js';
import { icon, IconName } from './icons.js';

type Shown = Exclude<HealthPhase, 'ready'>;

const LOOK: Record<Shown, { readonly kind: 'info' | 'warn' | 'error'; readonly icon: IconName }> = {
  checking: { kind: 'info', icon: 'info' },
  backend_not_ready: { kind: 'warn', icon: 'alert' },
  offline: { kind: 'error', icon: 'wifiOff' },
  timeout: { kind: 'error', icon: 'clock' },
  bad_response: { kind: 'error', icon: 'alertCircle' },
};

export const RETRY_LABEL = 'Thử lại';
export const CHECKING_LABEL = 'Đang kiểm tra…';

export function lastCheckedText(epochMs: number | undefined): string | undefined {
  return epochMs === undefined ? undefined : `Lần kiểm tra gần nhất: ${formatDateTime(new Date(epochMs).toISOString())}`;
}

export interface ConnectionBannerOptions {
  readonly focusFallback?: () => void;
}

export interface ConnectionBanner {
  readonly element: HTMLElement;
  dispose(): void;
}

export function createConnectionBanner(view: ConnectionView, options: ConnectionBannerOptions = {}): ConnectionBanner {
  const iconSlot = h('span', { class: 'c-connection__icon', 'aria-hidden': 'true' });
  const title = h('p', { class: 'c-banner__title' });
  const text = h('p', { class: 'c-banner__text' });
  const meta = h('p', { class: 'c-banner__text' });
  const retry = button({ label: RETRY_LABEL, kind: 'secondary', compact: true, id: 'connection-retry', onClick: () => view.recheck() });
  const root = h('div', { class: 'c-banner c-banner--info' }, iconSlot, h('div', { class: 'c-banner__body' }, title, text, meta, retry));
  const element = h('div', { class: 'c-connection', role: 'status', 'aria-live': 'polite', 'data-connection': 'checking' }, root);

  let settled: HealthPhase | undefined;
  let iconName: IconName | undefined;

  const render = (state: ConnectionState): void => {
    const { phase, lastCheckedAt } = state.health;
    if (phase !== 'checking') {
      settled = phase;
    }
    element.setAttribute('data-connection', phase);
    if (phase === 'ready' || (phase === 'checking' && settled === 'ready')) {
      const hadFocus = element.contains(document.activeElement);
      element.hidden = true;
      if (hadFocus) {
        options.focusFallback?.();
      }
      return;
    }
    element.hidden = false;
    const look = LOOK[phase];
    root.className = `c-banner c-banner--${look.kind}`;
    if (iconName !== look.icon) {
      iconName = look.icon;
      iconSlot.replaceChildren(icon(look.icon, 20));
    }
    const copy = HEALTH_COPY[phase];
    setText(title, copy.title);
    setText(text, copy.text);
    setText(meta, lastCheckedText(lastCheckedAt));
    const checking = phase === 'checking';
    setButtonLabel(retry, checking ? CHECKING_LABEL : RETRY_LABEL);
    retry.setAttribute('aria-disabled', String(checking));
    retry.setAttribute('aria-busy', String(checking));
  };

  const off = view.subscribe(render);
  render(view.state());
  return { element, dispose: off };
}
