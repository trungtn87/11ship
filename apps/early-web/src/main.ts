import { h } from '../../client-shared/src/dom.js';
import { start } from './application.js';

const root = document.getElementById('app')!;
async function boot() {
  const response = await fetch('/api-origin.json', { credentials: 'omit', cache: 'no-cache' });
  if (!response.ok) throw new Error();
  const { api_origin } = await response.json();
  const endpoint = new URL(api_origin);
  if (endpoint.protocol !== 'https:' || endpoint.origin !== api_origin) throw new Error();
  start(root, endpoint.origin, window.fetch.bind(window));
}
void boot().catch(() => {
  root.replaceChildren(h('p', { role: 'alert', class: 'c-card' }, 'Chưa tải được cấu hình kết nối. Vui lòng tải lại trang.'));
});
