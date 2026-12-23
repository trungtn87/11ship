import './styles.css';
import '../../client-shared/public/tokens.css';
import '../../client-shared/public/design.css';
import '../../client-shared/public/components.css';
import { h } from '../../client-shared/src/dom.js';
import { renderAreas, renderCart, renderHome, renderShop, ScreenContext } from './screens.js';

const root = document.getElementById('app');

function parse(hash: string): { name: string; id?: string } {
  const parts = hash.replace(/^#\/?/, '').split('/');
  return { name: parts[0] === '' ? 'home' : parts[0], id: parts[1] };
}

function render(): void {
  if (root === null) {
    return;
  }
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
    case 'cart':
      renderCart(screen, context);
      break;
    default:
      renderHome(screen, context);
  }
}

window.addEventListener('hashchange', render);
render();
