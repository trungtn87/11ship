import './styles.css';
import '../../client-shared/public/tokens.css';
import '../../client-shared/public/design.css';
import '../../client-shared/public/components.css';
import { h } from '../../client-shared/src/dom.js';
import { renderCart } from './checkout-screen.js';
import { renderOrder } from './order-screen.js';
import { renderOrders } from './orders-screen.js';
import { renderAreas, renderHome, ScreenContext } from './screens.js';
import { renderShop } from './shop-page.js';
import { entryShopId } from './zalo.js';

function mountPoint(): HTMLElement {
  const existing = document.getElementById('zf-root');
  if (existing !== null) {
    return existing;
  }
  const created = document.createElement('div');
  created.id = 'zf-root';
  document.body.appendChild(created);
  return created;
}

const root = mountPoint();
if (/Zalo/i.test(window.navigator.userAgent)) {
  document.documentElement.classList.add('zf-embedded');
}

const entry = entryShopId();
if (entry !== undefined && window.location.hash === '') {
  window.location.hash = `#/shop/${entry}`;
}

function parse(hash: string): { name: string; id?: string } {
  const parts = hash.replace(/^#\/?/, '').split('/');
  return { name: parts[0] === '' ? 'home' : parts[0], id: parts[1] };
}

function render(): void {
  const route = parse(window.location.hash);
  const context: ScreenContext = {
    store: window.localStorage,
    go: (path) => {
      window.location.hash = path;
    },
    back: () => window.history.back(),
  };
  const screen = h('div', { class: 'zf-screen' });
  root.replaceChildren(screen);
  window.scrollTo(0, 0);
  switch (route.name) {
    case 'areas':
      renderAreas(screen, context);
      break;
    case 'shop':
      renderShop(screen, context, route.id ?? '');
      break;
    case 'orders':
      renderOrders(screen, context);
      break;
    case 'order':
      renderOrder(screen, context, route.id ?? '');
      break;
    case 'cart':
      renderCart(screen, context);
      break;
    default:
      renderHome(screen, context);
  }
}

window.addEventListener('hashchange', render);
render();
