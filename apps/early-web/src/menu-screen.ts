import { button, chip, textField } from '../../client-shared/src/components.js';
import { h } from '../../client-shared/src/dom.js';
import { icon } from '../../client-shared/src/icons.js';
import { appPage } from '../../client-shared/src/screens/layout.js';
import { IMAGE_HINT, IMAGE_TYPES } from './image.js';
import type { Category, Dish, MenuApi } from './menu-api.js';

export function menuScreen(api: MenuApi, done: () => void): HTMLElement {
  const panel = h('section', { class: 'c-stack' });
  const status = h('p', { class: 'c-hint', role: 'status' });
  const error = h('p', { class: 'c-error', role: 'alert' });
  const tools = h('div', { class: 'c-stack' });
  const page = appPage({ title: 'Menu của quán', bodyClass: 'c-stack', body: [status, error, panel, tools] });
  let busy = false;
  /** Only the controls that could send again are disabled while work runs. The page itself is not inert: the status and error lines stay readable. */
  const run = async (label: string, work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const locked = [...page.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('button, input, select, textarea')]
      .filter(el => !el.disabled);
    locked.forEach(el => { el.disabled = true; });
    status.textContent = label;
    error.textContent = '';
    try { await work(); }
    catch (e) { error.textContent = e instanceof Error ? e.message : 'Vui lòng thử lại.'; }
    finally {
      busy = false;
      locked.forEach(el => { el.disabled = false; });
      status.textContent = '';
      // Focus goes back to the control just used; if it was re-rendered away, to the first action of the page.
      if (origin && origin !== document.body && origin.isConnected && !origin.hasAttribute('disabled')) origin.focus();
      else tools.querySelector<HTMLElement>('button')?.focus();
    }
  };
  const reload = () => void run('', load);
  const retry = () => button({ label: 'Tải lại menu', kind: 'secondary', onClick: reload });

  function edit(categories: Category[], item?: Dish) {
    error.textContent = '';
    const name = textField({ id: 'dish-name', label: 'Tên món', value: item?.name, placeholder: 'Nhập tên món' });
    const price = textField({ id: 'price', label: 'Giá (đồng)', inputMode: 'numeric', value: item?.price_vnd.toString() });
    const select = h('select', { id: 'category', class: 'early-select', required: true },
      h('option', { value: '' }, 'Chọn danh mục'), ...categories.map(c => h('option', { value: c.category_id }, c.name)));
    select.value = item?.category_id ?? '';
    const file = h('input', { type: 'file', accept: IMAGE_TYPES.join(','), id: 'image' });
    const photo = h('div', { class: 'dish-photo' });
    let imageId = item?.image_id ?? null;
    let uploaded: File | undefined;
    if (imageId) photo.append(h('img', { src: api.imageUrl(imageId), alt: 'Ảnh hiện tại' }),
      button({ label: 'Bỏ ảnh', kind: 'secondary', onClick: () => { imageId = null; photo.replaceChildren(); } }));
    const submit = button({ type: 'submit', label: item ? 'Lưu thay đổi' : 'Thêm món' });
    const form = h('form', { class: 'c-stack c-card' }, h('h2', { class: 'c-h2' }, item ? 'Sửa món' : 'Món mới'),
      name.root, price.root, h('label', { for: 'category', class: 'c-label' }, 'Danh mục'), select,
      h('label', { for: 'image', class: 'c-label' }, 'Ảnh món (tùy chọn)'), photo, file, h('p', { class: 'c-hint' }, IMAGE_HINT), submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void run('Đang lưu món…', async () => {
        const title = name.input.value.trim();
        if (!title || [...title].length > 120) throw new Error('Tên món cần từ 1 đến 120 ký tự.');
        const amount = Number(price.input.value);
        if (!/^\d+$/.test(price.input.value) || amount < 1 || amount > 99_999_999) throw new Error('Giá phải là số nguyên từ 1 đến 99.999.999 đồng.');
        if (!select.value) throw new Error('Vui lòng chọn danh mục.');
        const picked = file.files?.[0];
        if (picked && picked !== uploaded) {
          imageId = await api.upload(picked);
          uploaded = picked;
        }
        await api.save({ name: title, price_vnd: amount, category_id: select.value, image_id: imageId }, item);
        await load();
      });
    });
    panel.replaceChildren(form);
    tools.replaceChildren(button({ label: 'Quay lại menu', kind: 'secondary', onClick: reload }));
    name.input.focus();
  }

  async function load() {
    panel.replaceChildren(h('p', { role: 'status' }, 'Đang tải menu…'));
    tools.replaceChildren(button({ label: 'Hoàn tất', kind: 'secondary', onClick: done }));
    try {
      const [items, categories] = await Promise.all([api.list(), api.categories()]);
      const cards = items.map(item => {
        const visible = item.status === 'VISIBLE';
        const change = (action: 'hide' | 'show' | 'delete') => {
          if (action === 'delete' && !window.confirm('Xóa món “' + item.name + '”?')) return;
          void run('Đang cập nhật món…', async () => { await api.change(item, action); await load(); });
        };
        return h('article', { class: 'c-card c-stack' },
          h('div', { class: 'dish-row' }, item.image_id
            ? h('img', { class: 'dish-thumb', src: api.imageUrl(item.image_id), alt: item.name })
            : h('span', { class: 'dish-thumb' }, icon('utensils', 26)),
            h('div', { class: 'c-stack c-stack--tight' }, h('h2', { class: 'c-h2' }, item.name),
              h('span', {}, new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(item.price_vnd))),
            chip(visible ? 'Đang hiện' : 'Đang ẩn', visible ? 'ok' : 'soon')),
          h('div', { class: 'dish-actions' },
            button({ label: 'Sửa', kind: 'secondary', onClick: () => edit(categories, item) }),
            button({ label: visible ? 'Ẩn' : 'Hiện', kind: 'secondary', onClick: () => change(visible ? 'hide' : 'show') }),
            button({ label: 'Xóa', kind: 'danger-outline', onClick: () => change('delete') })));
      });
      panel.replaceChildren(h('h1', { class: 'c-title' }, 'Danh sách món'), ...cards);
      if (!items.length) panel.append(h('div', { class: 'c-card c-stack c-center' }, icon('utensils', 32),
        h('h2', { class: 'c-h2' }, 'Chưa có món'), h('p', { class: 'c-lead' }, 'Thêm món đầu tiên vào menu của quán.')));
      tools.prepend(button({ label: 'Thêm món', onClick: () => edit(categories) }), retry());
    } catch (e) {
      panel.replaceChildren();
      tools.prepend(retry());
      throw e;
    }
  }
  reload();
  return page;
}
