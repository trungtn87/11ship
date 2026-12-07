import { ApiResult } from './api.js';
import { isValidPassword, isValidPhone } from './inputs.js';
import { ADMIN_COPY } from './messages.js';
import { AdminRecoveryApi, RecoveryMode } from './recovery-api.js';

export type CodeError = 'invalid' | 'expired' | 'locked' | 'unavailable';

export type RecoveryScreen =
  | { readonly name: 'loading' }
  | { readonly name: 'config-error' }
  | { readonly name: 'unavailable' }
  | { readonly name: 'phone'; readonly phone: string; readonly phoneError?: string; readonly pending: boolean }
  | { readonly name: 'otp'; readonly phoneMasked: string; readonly codeError?: CodeError; readonly resendSec?: number; readonly pending: boolean }
  | { readonly name: 'password'; readonly error?: string; readonly pending: boolean }
  | { readonly name: 'done' }
  | { readonly name: 'rate-limited'; readonly retrySec: number };

export type RecoveryListener = (screen: RecoveryScreen) => void;

interface Intent {
  readonly proof: string;
  readonly password: string;
  readonly key: string;
}

const SEND_FAILED = 'Chưa gửi được mã. Vui lòng thử lại sau.';

export class RecoveryController {
  #screen: RecoveryScreen = { name: 'loading' };
  #mode: RecoveryMode | undefined;
  #phone = '';
  #verificationId: string | undefined;
  #proof: string | undefined;
  #intent: Intent | undefined;
  #running = false;
  readonly #listeners = new Set<RecoveryListener>();

  constructor(
    private readonly api: AdminRecoveryApi,
    private readonly newKey: () => string,
  ) {}

  get screen(): RecoveryScreen {
    return this.#screen;
  }

  subscribe(listener: RecoveryListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.#drop();
    this.#mode = undefined;
    this.#set({ name: 'loading' });
    const result = await this.api.config();
    if (result.kind !== 'ok') {
      this.#set({ name: 'config-error' });
      return;
    }
    this.#mode = result.data;
    this.#set(result.data === 'SMS_OTP' ? { name: 'phone', phone: '', pending: false } : { name: 'unavailable' });
  }

  async sendCode(phoneInput: string): Promise<void> {
    const phone = phoneInput.trim();
    if (this.#mode !== 'SMS_OTP' || this.#running || (this.#screen.name !== 'phone' && this.#screen.name !== 'otp')) {
      return;
    }
    if (!isValidPhone(phone)) {
      this.#set({ name: 'phone', phone, pending: false, phoneError: 'Số điện thoại không hợp lệ.' });
      return;
    }
    const fromOtp = this.#screen.name === 'otp';
    this.#running = true;
    this.#set(fromOtp ? { name: 'otp', phoneMasked: mask(phone), pending: true } : { name: 'phone', phone, pending: true });
    let result: Awaited<ReturnType<AdminRecoveryApi['requestOtp']>>;
    try {
      result = await this.api.requestOtp(phone);
    } finally {
      this.#running = false;
    }
    if (this.#screen.name !== 'phone' && this.#screen.name !== 'otp') {
      return;
    }
    if (result.kind === 'ok') {
      this.#phone = phone;
      this.#verificationId = result.data.verificationId;
      this.#proof = undefined;
      this.#set({ name: 'otp', phoneMasked: mask(phone), pending: false, resendSec: result.data.resendAfterSeconds });
      return;
    }
    if (result.kind === 'error' && result.status === 429) {
      this.#set({ name: 'rate-limited', retrySec: result.retryAfterSeconds ?? 60 });
      return;
    }
    this.#set(fromOtp ? { name: 'otp', phoneMasked: mask(phone), pending: false, codeError: 'unavailable' } : { name: 'phone', phone, pending: false, phoneError: SEND_FAILED });
  }

  async resend(): Promise<void> {
    await this.sendCode(this.#phone);
  }

  async verify(code: string): Promise<void> {
    const id = this.#verificationId;
    const screen = this.#screen;
    if (this.#mode !== 'SMS_OTP' || this.#running || screen.name !== 'otp' || id === undefined) {
      return;
    }
    this.#running = true;
    this.#set({ name: 'otp', phoneMasked: screen.phoneMasked, pending: true });
    let result: ApiResult<string>;
    try {
      result = await this.api.verifyOtp(id, code);
    } finally {
      this.#running = false;
    }
    if (this.#screen.name !== 'otp') {
      return;
    }
    if (result.kind === 'ok') {
      this.#proof = result.data;
      this.#set({ name: 'password', pending: false });
      return;
    }
    const codeError: CodeError =
      result.kind === 'error' && result.code === 'OTP_INVALID'
        ? 'invalid'
        : result.kind === 'error' && result.code === 'OTP_EXPIRED'
          ? 'expired'
          : result.kind === 'error' && result.code === 'OTP_RATE_LIMITED'
            ? 'locked'
            : 'unavailable';
    this.#set({ name: 'otp', phoneMasked: screen.phoneMasked, pending: false, codeError });
  }

  async setPassword(password: string): Promise<void> {
    const proof = this.#proof;
    if (this.#mode !== 'SMS_OTP' || this.#running || this.#screen.name !== 'password' || proof === undefined) {
      return;
    }
    if (!isValidPassword(password)) {
      this.#set({ name: 'password', pending: false, error: ADMIN_COPY.passwordInvalid });
      return;
    }
    const kept = this.#intent;
    const intent: Intent = kept !== undefined && kept.proof === proof && kept.password === password ? kept : { proof, password, key: this.newKey() };
    this.#intent = intent;
    this.#running = true;
    this.#set({ name: 'password', pending: true });
    let result: ApiResult<'LOGIN'>;
    try {
      result = await this.api.reset(intent.proof, intent.password, intent.key);
    } finally {
      this.#running = false;
    }
    if (this.#screen.name !== 'password') {
      return;
    }
    if (result.kind === 'ok') {
      this.#drop();
      this.#set({ name: 'done' });
      return;
    }
    if (result.kind === 'network' || result.status >= 500 || result.code === 'IDEMPOTENCY_BUSY' || result.code === 'TRANSACTION_OUTCOME_UNKNOWN') {
      this.#set({ name: 'password', pending: false, error: 'Chưa biết yêu cầu đã được xử lý hay chưa. Bấm “Đặt lại mật khẩu” để gửi lại đúng yêu cầu trước.' });
      return;
    }
    if (result.status === 429) {
      this.#drop();
      this.#set({ name: 'rate-limited', retrySec: result.retryAfterSeconds ?? 60 });
      return;
    }
    this.#drop();
    this.#set({ name: 'phone', phone: this.#phone, pending: false, phoneError: 'Mã xác minh không còn hiệu lực. Vui lòng gửi lại mã mới.' });
  }

  leave(): void {
    this.#drop();
  }

  #drop(): void {
    this.#intent = undefined;
    this.#proof = undefined;
    this.#verificationId = undefined;
  }

  #set(screen: RecoveryScreen): void {
    this.#screen = screen;
    for (const listener of this.#listeners) {
      listener(screen);
    }
  }
}

function mask(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length <= 4 ? '••••' : `${'•'.repeat(digits.length - 3)}${digits.slice(-3)}`;
}
