import { openDialog } from './components.js';

export interface LeaveGuard {
  dirty(): boolean;
  wipe(): void;
}

export interface GuardHandle {
  release(): void;
}

export const LEAVE_COPY = {
  title: 'Bỏ thay đổi?',
  text: 'Thông tin bạn đang nhập (kể cả mật khẩu và mã OTP) sẽ bị xóa nếu thoát khỏi màn hình này.',
  stay: 'Ở lại',
  leave: 'Thoát',
} as const;

export type AskLeave = (host: HTMLElement | undefined, answers: { stay(): void; leave(): void; closed(): void }) => void;

const askWithDialog: AskLeave = (host, answers) => {
  openDialog({
    title: LEAVE_COPY.title,
    text: LEAVE_COPY.text,
    icon: 'alert',
    tone: 'neutral',
    host,
    actions: [
      { label: LEAVE_COPY.stay, kind: 'secondary', onClick: () => answers.stay() },
      { label: LEAVE_COPY.leave, kind: 'danger', onClick: () => answers.leave() },
    ],
    onClose: () => answers.closed(),
  });
};

export class LeaveController {
  #guard: LeaveGuard | undefined;
  #dialogOpen = false;

  constructor(private readonly ask: AskLeave = askWithDialog) {}

  register(guard: LeaveGuard): GuardHandle {
    this.clear();
    this.#guard = guard;
    return {
      release: () => {
        if (this.#guard === guard) {
          this.#guard = undefined;
        }
        guard.wipe();
      },
    };
  }

  clear(): void {
    const guard = this.#guard;
    this.#guard = undefined;
    guard?.wipe();
  }

  dirty(): boolean {
    return this.#guard?.dirty() === true;
  }

  dialogOpen(): boolean {
    return this.#dialogOpen;
  }

  request(proceed: () => void, host?: HTMLElement): void {
    const guard = this.#guard;
    if (guard === undefined) {
      proceed();
      return;
    }
    if (!guard.dirty()) {
      this.#guard = undefined;
      guard.wipe();
      proceed();
      return;
    }
    if (this.#dialogOpen) {
      return;
    }
    this.#dialogOpen = true;
    this.ask(host, {
      stay: () => undefined,
      leave: () => {
        if (this.#guard === guard) {
          this.#guard = undefined;
        }
        guard.wipe();
        proceed();
      },
      closed: () => {
        this.#dialogOpen = false;
      },
    });
  }
}
