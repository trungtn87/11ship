import { OutboxPublisher, OutboxPublishEvent } from './outbox-publisher';

export type FakePublishMode =
  | 'resolve'
  | 'reject'
  | 'manual';

export interface FakePublishCall {
  readonly event: OutboxPublishEvent;
  readonly signal: AbortSignal;
  settled: boolean;
  resolve(): void;
  reject(reason?: unknown): void;
}

export class FakeOutboxPublisher implements OutboxPublisher {
  readonly calls: FakePublishCall[] = [];
  mode: FakePublishMode;
  rejection: unknown;
  onPublish: ((call: FakePublishCall) => void) | undefined;

  constructor(mode: FakePublishMode = 'resolve', rejection: unknown = new Error('fake publish failure')) {
    this.mode = mode;
    this.rejection = rejection;
  }

  publish(event: OutboxPublishEvent, signal: AbortSignal): Promise<void> {
    let resolveFn: () => void = () => undefined;
    let rejectFn: (reason?: unknown) => void = () => undefined;
    const call: FakePublishCall = {
      event,
      signal,
      settled: false,
      resolve: () => {
        resolveFn();
      },
      reject: (reason?: unknown) => {
        rejectFn(reason);
      },
    };
    this.calls.push(call);
    this.onPublish?.(call);

    if (this.mode === 'resolve') {
      call.settled = true;
      return Promise.resolve();
    }
    if (this.mode === 'reject') {
      call.settled = true;
      return Promise.reject(this.rejection);
    }
    return new Promise<void>((resolve, reject) => {
      resolveFn = () => {
        call.settled = true;
        resolve();
      };
      rejectFn = (reason?: unknown) => {
        call.settled = true;
        reject(reason);
      };
    });
  }

  get eventIds(): string[] {
    return this.calls.map((call) => call.event.eventId);
  }

  releaseAll(): void {
    for (const call of this.calls) {
      call.resolve();
    }
  }
}
