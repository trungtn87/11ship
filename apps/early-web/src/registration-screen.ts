import { logo, SHIP_BRAND } from '../../client-shared/src/brand.js';
import { button, checkbox, countdownUntil, otpField, passwordField, setButtonLabel, textField } from '../../client-shared/src/components.js';
import { REGISTER_CONSENT } from '../../client-shared/src/consent.js';
import { formatCountdown, h } from '../../client-shared/src/dom.js';
import { icon, type IconName } from '../../client-shared/src/icons.js';
import { failureBanner } from '../../client-shared/src/screens/feedback.js';
import { STATE_COPY } from '../../client-shared/src/states.js';
import { isValidPassword, maskPhone, normalizePersonName } from '../../client-shared/src/validation.js';
import type { AuthResult } from '../../client-shared/src/auth/client.js';
import type { Registration } from './flow.js';

const SUCCESS_TEXT = 'Đăng ký thành công! Tài khoản đã sẵn sàng. Trong lúc chờ app chính thức hãy cùng tham gia nhóm của chúng mình để nhận hỗ trợ và góp ý nhé';
const FACEBOOK_GROUP_URL = 'https://www.facebook.com/groups/11local';

export function registrationScreen(flow: Registration, next: (id: string) => void, restart: () => void) {
  const root = h('div', { class: 'c-app early-page' });
  const header = h('header', { class: 'early-bar' }, logo(SHIP_BRAND), flow.step === 'phone' ? undefined : h('span', {}, 'Đăng ký sớm'));
  const main = h('main', { class: 'early-content c-stack' });
  const feedback = h('div', { 'aria-live': 'polite' });
  root.append(header, main);
  const intro = (title: string, description?: string, symbol?: IconName) => {
    main.append(h('div', { class: 'early-intro c-stack' }, symbol ? h('div', { class: 'early-symbol' }, icon(symbol, 32)) : undefined,
      h('h1', { class: 'early-title' }, title), description ? h('p', { class: 'c-lead' }, description) : undefined));
  };
  function form(label: string, submit: () => void, ...fields: HTMLElement[]) {
    const el = h('form', { class: 'c-stack early-form', novalidate: true }, ...fields, feedback, button({ label, type: 'submit' }));
    el.addEventListener('submit', event => { event.preventDefault(); submit(); });
    main.append(el);
  }
  const login = () => next('login');
  const back = () => button({ label: 'Đổi số điện thoại', kind: 'secondary', onClick: () => { timer?.stop(); restart(); } });
  let busy = false;
  let timer: ReturnType<typeof countdownUntil> | undefined;
  async function perform(call: () => Promise<AuthResult<unknown>>, success = () => next(flow.step)) {
    if (busy) return;
    busy = true;
    root.inert = true;
    feedback.replaceChildren(h('p', { role: 'status', class: 'c-hint' }, 'Đang xử lý…'));
    try {
      const result = await call();
      if (!root.isConnected) return;
      feedback.replaceChildren();
      if (result.kind === 'ok') { timer?.stop(); success(); }
      if (result.kind === 'failure') {
        feedback.append(failureBanner(result.code, { retryAfterSeconds: result.retryAfterSeconds }));
        if (['PHONE_ALREADY_REGISTERED', 'RESULT_NOT_REPLAYABLE'].includes(result.code)) {
          feedback.append(button({ label: 'Đăng nhập', onClick: () => { timer?.stop(); login(); } }));
        }
      }
    } finally { busy = false; root.inert = false; }
  }

  const legal = (title: string, sections: typeof REGISTER_CONSENT.termsSections) => h('details', { class: 'early-legal' },
    h('summary', {}, title), ...sections.map(s => h('section', {}, h('h3', {}, s.title), ...s.paragraphs.map(p => h('p', {}, p)))));

  switch (flow.step) {
    case 'phone': {
      intro('Đăng ký sớm', 'Dành cho chủ quán và shipper trước khi ứng dụng ra mắt.');
      const phone = textField({ id: 'phone', label: 'Số điện thoại', type: 'tel', inputMode: 'tel', autocomplete: 'tel', placeholder: 'Nhập số điện thoại của bạn', icon: 'phone' });
      form('Tiếp tục', () => {
        if (flow.enterPhone(phone.input.value)) next(flow.step);
        else { phone.setError(STATE_COPY.invalidPhone); phone.input.focus(); }
      }, phone.root);
      main.append(h('div', { class: 'early-return' }, h('p', { class: 'c-lead' }, 'Đã có tài khoản?'),
        button({ label: 'Đăng nhập', kind: 'secondary', onClick: login })));
      main.append(
        legal(REGISTER_CONSENT.termsTitle, REGISTER_CONSENT.termsSections),
        legal(REGISTER_CONSENT.privacyTitle, REGISTER_CONSENT.privacySections),
      );
      break;
    }
    case 'role': {
      intro('Bạn muốn đăng ký với vai trò nào?', 'Chọn vai trò để gửi mã OTP đến ' + maskPhone(flow.phone) + '.');
      const choice = (app: 'FOOD' | 'SHIP', label: string, symbol: IconName) => {
        const tile = h('button', { class: 'early-choice', type: 'button', id: 'role-' + app },
          h('span', { class: 'early-symbol' }, icon(symbol, 26)), h('strong', {}, label));
        tile.addEventListener('click', () => void perform(() => flow.send(app)));
        return tile;
      };
      main.append(choice('FOOD', 'Chủ quán', 'store'), choice('SHIP', 'Shipper', 'truck'), feedback, back());
      break;
    }
    case 'otp': {
      intro('Xác minh số điện thoại', 'Nhập mã OTP 6 số khi nhận được tin nhắn tại ' + maskPhone(flow.phone) + '.');
      const otp = otpField({ id: 'otp', label: 'Mã OTP' });
      const resend = button({ label: 'Gửi lại mã', kind: 'secondary', onClick: () => void perform(() => flow.send(flow.app), () => next('otp')).then(startTimer) });
      function startTimer() {
        if (!root.isConnected || !flow.challenge) return;
        timer?.stop();
        resend.disabled = true;
        timer = countdownUntil(flow.challenge.resendAtMs, n => setButtonLabel(resend, n ? STATE_COPY.resendIn(formatCountdown(n)) : 'Gửi lại mã'), () => { resend.disabled = false; });
      }
      form('Xác minh', () => void perform(() => flow.verify(otp.value())), otp.root);
      main.append(resend, back());
      queueMicrotask(startTimer);
      break;
    }
    case 'details': {
      intro('Hoàn tất đăng ký', flow.app === 'FOOD' ? 'Tài khoản chủ quán' : 'Tài khoản shipper');
      const name = textField({ id: 'full-name', label: 'Họ và tên', autocomplete: 'name' });
      const pass = passwordField({ id: 'password', label: 'Mật khẩu', autocomplete: 'new-password', hint: 'Từ 8 đến 128 ký tự.' });
      const offer = REGISTER_CONSENT;
      const consent = checkbox({ id: 'consent', label: offer.checkboxLabel });
      form('Đăng ký', () => {
        name.setError(normalizePersonName(name.input.value) ? undefined : STATE_COPY.nameInvalid);
        pass.setError(isValidPassword(pass.input.value) ? undefined : STATE_COPY.passwordRule);
        consent.setError(consent.input.checked ? undefined : STATE_COPY.consentRequired);
        if (name.error() || pass.error() || !consent.input.checked) return;
        void perform(() => flow.finish(name.input.value, pass.input.value, consent.input.checked));
      }, name.root, pass.root, legal(offer.termsTitle, offer.termsSections), legal(offer.privacyTitle, offer.privacySections), consent.root);
      main.append(back());
      break;
    }
    case 'shop-question':
      intro('Bạn có muốn đưa thông tin quán lên ngay bây giờ không?', 'Bạn có thể đăng nhập lại để tiếp tục bất cứ lúc nào.', 'store');
      main.append(button({ label: 'Có, thêm thông tin quán', onClick: () => { flow.chooseShop(true); next(flow.step); } }),
        button({ label: 'Không, để sau', kind: 'secondary', onClick: () => { flow.chooseShop(false); next(flow.step); } }));
      break;
    case 'driver-done':
    case 'done':
      main.append(h('div', { class: 'early-intro c-stack' }, h('img', { class: 'early-celebrate', src: 'success.svg', alt: '', width: '160', height: '160' }),
        h('h1', { class: 'early-title early-success-text', id: 'success-text' }, SUCCESS_TEXT)));
      main.append(h('a', { class: 'c-btn c-btn--primary', id: 'join-group', href: FACEBOOK_GROUP_URL, target: '_blank', rel: 'noopener noreferrer' },
        h('span', { class: 'c-btn__label' }, 'Tham gia nhóm Facebook')));
      break;
  }
  return root;
}
