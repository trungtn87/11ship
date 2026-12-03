import { expect, it, jest } from '@jest/globals';
import { BroadcastInput, NOT_WIRED_NOTIFICATIONS, NotificationSource } from '../core/notifications';
import { notificationBroadcastForm } from './notification-broadcast-view';

class TestNode {
  readonly children: Array<TestNode | string> = [];
  readonly listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void> | void>();
  id = '';
  value = '';
  textContent = '';
  disabled = false;
  hidden = false;
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string): void {
    if (name === 'id') this.id = value;
  }
  append(child: TestNode | string): void {
    this.children.push(child);
    if (typeof child === 'string') this.textContent += child;
  }
  addEventListener(name: string, listener: (event: { preventDefault(): void }) => Promise<void> | void): void {
    this.listeners.set(name, listener);
  }
  reportValidity(): boolean { return true; }
  fire(name: string): Promise<void> | void { return this.listeners.get(name)?.({ preventDefault() {} }); }
  find(predicate: (node: TestNode) => boolean): TestNode | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) {
      if (typeof child !== 'string') {
        const node = child.find(predicate);
        if (node !== undefined) return node;
      }
    }
    return undefined;
  }
}

it('requires a fresh preview and confirmation, then reuses the key after an unknown result', async () => {
  const confirm = jest.fn<(question: string) => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => new TestNode(tag) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm } });
  try {
    const preview = jest.fn<NotificationSource['previewBroadcast']>().mockResolvedValue({ kind: 'ok', data: { recipientCount: 8 } });
    const send = jest.fn<NotificationSource['sendBroadcast']>()
      .mockResolvedValueOnce({ kind: 'unknown' })
      .mockResolvedValueOnce({ kind: 'ok', data: { recipientCount: 8, broadcastId: 'abc' } });
    const newKey = jest.fn(() => 'one-key');
    const node = notificationBroadcastForm({
      source: { ...NOT_WIRED_NOTIFICATIONS, previewBroadcast: preview, sendBroadcast: send },
      newKey, onSessionLost: jest.fn(), onForbidden: jest.fn(),
    }) as unknown as TestNode;
    const find = (id: string) => node.find((child) => child.id === id)!;
    const sendButton = node.find((child) => child.tag === 'button' && child.textContent === 'Gửi thông báo')!;
    expect(sendButton.hidden).toBe(true);
    find('broadcast-audience').value = 'SHIPPER';
    find('broadcast-title').value = 'Tiêu đề';
    find('broadcast-body').value = 'Nội dung';
    await node.fire('submit');
    expect(find('broadcast-status').textContent).toBe('8 người nhận.');
    find('broadcast-body').value = 'Nội dung mới';
    await node.fire('input');
    expect(sendButton.disabled).toBe(true);
    await node.fire('submit');
    await sendButton.fire('click');
    expect(confirm).toHaveBeenCalledWith('Gửi cho 8 người?');
    expect(send).not.toHaveBeenCalled();
    await sendButton.fire('click');
    await sendButton.fire('click');
    const input: BroadcastInput = { audience: 'SHIPPER', title: 'Tiêu đề', body: 'Nội dung mới' };
    expect(send.mock.calls).toEqual([[input, 'one-key'], [input, 'one-key']]);
    expect(newKey).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(find('broadcast-status').textContent).toContain('Mã đợt abc');
  } finally {
    for (const [name, previous] of [['document', previousDocument], ['window', previousWindow]] as const) {
      if (previous === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, previous);
    }
  }
});
