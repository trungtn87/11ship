import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { NOT_WIRED_OPS, OpsConfigPage, OpsSource, SettingRow } from '../core/ops';
import { OpsConfigView, OpsHost } from './ops-view';

type Listener = (event: { key?: string; preventDefault(): void }) => void;

class TestNode {
  readonly children: Array<TestNode | string> = [];
  readonly listeners = new Map<string, Listener>();
  readonly attrs = new Map<string, string>();
  id = '';
  type = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  className = '';
  constructor(readonly tag: string) {}
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(value: string) {
    this.children.splice(0, this.children.length, value);
  }
  readonly classList = {
    add: (name: string): void => void (this.className += ` ${name}`),
    toggle: (name: string, on: boolean): void => {
      const rest = this.className.split(' ').filter((c) => c !== name && c !== '');
      this.className = [...rest, ...(on ? [name] : [])].join(' ');
    },
  };
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'type') this.type = value;
    if (name === 'class') this.className = value;
    if (name === 'disabled') this.disabled = true;
    if (name === 'hidden') this.hidden = true;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  append(...children: Array<TestNode | string>): void {
    this.children.push(...children);
  }
  replaceChildren(...children: Array<TestNode | string>): void {
    this.children.splice(0, this.children.length, ...children);
  }
  addEventListener(name: string, listener: Listener): void {
    this.listeners.set(name, listener);
  }
  focus(): void {}
  scrollIntoView(): void {}
  fire(name: string, key?: string): void {
    this.listeners.get(name)?.({ key, preventDefault() {} });
  }
  all(predicate: (node: TestNode) => boolean): TestNode[] {
    const own: TestNode[] = predicate(this) ? [this] : [];
    return own.concat(...this.children.map((c) => (typeof c === 'string' ? [] : c.all(predicate))));
  }
}

const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
beforeEach(() => {
  const create = (tag: string): TestNode => new TestNode(tag);
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: create, createElementNS: (_ns: string, tag: string) => create(tag) } });
});
afterEach(() => {
  if (previousDocument === undefined) Reflect.deleteProperty(globalThis, 'document');
  else Object.defineProperty(globalThis, 'document', previousDocument);
});

const setting = (key: string, group: 'server' | 'retention', value: number): SettingRow => ({ key, group, label: key, unit: 'count', value, default: value, implDefault: false, min: 1, max: 100 });
const page = (over: Partial<OpsConfigPage> = {}): OpsConfigPage => ({
  updatedAt: '2026-12-20T00:00:00Z',
  version: 1,
  editable: true,
  settings: [setting('cpu', 'server', 10), setting('keep', 'retention', 30)],
  discord: { enabled: false, minSeverity: 'WARNING', webhookConfigured: true, webhookMasked: null, webhookUpdatedAt: null },
  maintenance: [],
  access: [],
  probe: null,
  level: 'SYSTEM',
  ...over,
});

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function open(data: OpsConfigPage, source: Partial<OpsSource> = {}) {
  const root = new TestNode('div');
  const host = { source: { ...NOT_WIRED_OPS, config: async () => ({ kind: 'ready', data }), ...source }, newKey: () => 'key', onSessionLost: jest.fn(), onForbidden: jest.fn() };
  await new OpsConfigView(root as unknown as HTMLElement, host as unknown as OpsHost).load();
  const id = (value: string): TestNode => root.all((n) => n.id === value)[0];
  const button = (text: string): TestNode => root.all((n) => n.tag === 'button' && n.textContent === text)[0];
  const bar = (): TestNode => root.all((n) => n.className.includes('ops-save-bar'))[0];
  const type = (field: string, value: string): void => {
    id(field).value = value;
    root.all((n) => n.listeners.has('input'))[0].fire('input');
  };
  return { root, id, button, bar, type };
}

it('shows four tabs, moves with arrow keys and keeps typed values', async () => {
  const view = await open(page());
  const tabs = view.root.all((n) => n.getAttribute('role') === 'tab');
  expect(tabs.map((t) => t.textContent)).toEqual(['Ngưỡng cảnh báo', 'Tích hợp và giám sát', 'Bảo trì', 'Lưu trữ và phân quyền']);
  expect(view.id('ops-panel-thresholds').hidden).toBe(false);
  view.type('cfg-cpu', '42');
  view.root.all((n) => n.getAttribute('role') === 'tablist')[0].fire('keydown', 'ArrowLeft');
  expect(view.id('ops-panel-retention').hidden).toBe(false);
  expect(view.id('ops-panel-thresholds').hidden).toBe(true);
  view.root.all((n) => n.getAttribute('role') === 'tablist')[0].fire('keydown', 'ArrowRight');
  expect(view.id('cfg-cpu').value).toBe('42');
});

it('shows the save bar only for unsaved changes, hides it on maintenance and reverts', async () => {
  const view = await open(page());
  expect(view.bar().hidden).toBe(true);
  view.type('cfg-cpu', '11');
  view.id('cfg-discord-enabled').checked = true;
  view.type('cfg-webhook', 'https://discord.com/api/webhooks/1/a');
  expect(view.bar().hidden).toBe(false);
  expect(view.bar().textContent).toContain('Bạn có 3 thay đổi chưa lưu');
  view.id('ops-tab-maintenance').fire('click');
  expect(view.bar().hidden).toBe(true);
  view.id('ops-tab-retention').fire('click');
  view.button('Hủy thay đổi').fire('click');
  expect([view.id('cfg-cpu').value, view.id('cfg-discord-enabled').checked, view.id('cfg-webhook').value]).toEqual(['10', false, '']);
  expect(view.bar().hidden).toBe(true);
});

it('sends one request on a double click and keeps the changes after a failed save', async () => {
  const saveConfig = jest.fn<OpsSource['saveConfig']>().mockResolvedValue({ kind: 'unknown' });
  const view = await open(page(), { saveConfig });
  view.type('cfg-keep', '31');
  view.button('Lưu cấu hình').fire('click');
  view.button('Lưu cấu hình').fire('click');
  expect(view.button('Lưu cấu hình').disabled).toBe(true);
  await settle();
  expect(saveConfig).toHaveBeenCalledTimes(1);
  expect(view.id('cfg-keep').value).toBe('31');
  expect(view.bar().hidden).toBe(false);
  expect(view.button('Lưu cấu hình').disabled).toBe(false);
});

it('stays on the open tab and keeps the maintenance draft after a successful save', async () => {
  const saved = page({ settings: [setting('cpu', 'server', 10), setting('keep', 'retention', 31)] });
  const view = await open(page(), { saveConfig: async () => ({ kind: 'ok', data: saved }) });
  view.id('mnt-reason').value = 'Nâng cấp';
  view.id('mnt-API').checked = true;
  view.id('ops-tab-retention').fire('click');
  view.type('cfg-keep', '31');
  view.button('Lưu cấu hình').fire('click');
  await settle();
  expect(view.id('ops-panel-retention').hidden).toBe(false);
  expect([view.id('mnt-reason').value, view.id('mnt-API').checked]).toEqual(['Nâng cấp', true]);
  expect(view.bar().hidden).toBe(true);
});

it('keeps unsaved thresholds when maintenance is created', async () => {
  const view = await open(page(), { createMaintenance: async () => ({ kind: 'ok', data: undefined }) });
  view.type('cfg-cpu', '12');
  view.id('mnt-API').checked = true;
  view.id('mnt-reason').value = 'Nâng cấp';
  view.id('mnt-ends').value = '2026-12-21T10:00';
  view.button('Tạo bảo trì').fire('click');
  await settle();
  expect(view.id('cfg-cpu').value).toBe('12');
  expect(view.id('mnt-reason').value).toBe('');
  expect(view.bar().textContent).toContain('1 thay đổi');
});

it('opens the tab of an invalid value instead of saving', async () => {
  const saveConfig = jest.fn<OpsSource['saveConfig']>();
  const view = await open(page(), { saveConfig });
  view.type('cfg-keep', '1000');
  view.button('Lưu cấu hình').fire('click');
  expect(view.id('ops-panel-retention').hidden).toBe(false);
  expect(saveConfig).not.toHaveBeenCalled();
});

it('disables every control when read only and survives empty data', async () => {
  const view = await open(page({ editable: false, level: 'VIEW' }));
  expect(view.root.all((n) => n.id.startsWith('cfg-')).every((n) => n.disabled)).toBe(true);
  expect(view.button('Gửi thử').disabled).toBe(true);
  expect(view.button('Lưu cấu hình').disabled).toBe(true);
  expect(view.button('Tạo bảo trì')).toBeUndefined();
  expect(view.bar().hidden).toBe(true);
  const empty = await open(page({ settings: [], discord: null, access: null }));
  expect(empty.id('ops-panel-thresholds').textContent).toContain('Chưa có ngưỡng nào.');
  expect(empty.id('ops-panel-integrations').textContent).toContain('Chưa có dữ liệu tích hợp.');
  expect(empty.id('ops-panel-retention').textContent).toContain('Chưa có dữ liệu lưu trữ.');
});
