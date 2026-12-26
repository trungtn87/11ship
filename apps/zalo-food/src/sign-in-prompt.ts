import { messageOf } from './checkout.js';
import type { CheckoutDeps } from './checkout.js';
import { banner, button, setBusy, toast } from '../../client-shared/src/components.js';

export function signInPrompt(deps: CheckoutDeps, title: string, onSignedIn: () => void): HTMLElement[] {
  const sign = button({
    label: 'Đăng nhập bằng Zalo',
    onClick: () => {
      setBusy(sign, true, 'Đăng nhập bằng Zalo', 'Đang đăng nhập…');
      void deps.signIn(deps.auth, undefined).then((result) => {
        setBusy(sign, false, 'Đăng nhập bằng Zalo', 'Đang đăng nhập…');
        if (result.kind === 'ok') {
          onSignedIn();
        } else if (result.kind === 'failed') {
          toast(messageOf(result.error));
        }
      });
    },
  });
  return [banner({ kind: 'info', title, text: 'Hãy đăng nhập bằng Zalo để xem và quản lý đơn của bạn.' }), sign];
}
