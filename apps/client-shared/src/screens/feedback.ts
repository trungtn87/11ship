import { banner } from '../components.js';
import { failureMessage, FailureCode } from '../states.js';

export function failureBanner(code: FailureCode, options: { readonly retryAfterSeconds?: number; readonly onRetry?: () => void } = {}): HTMLElement {
  const message = failureMessage(code, options.retryAfterSeconds);
  const kind = code === 'NOT_WIRED' ? 'info' : code === 'RATE_LIMITED' || code === 'OUTCOME_UNKNOWN' ? 'warn' : 'error';
  return banner({
    kind,
    title: message.title,
    text: message.text,
    action: options.onRetry === undefined ? undefined : { label: code === 'OUTCOME_UNKNOWN' ? 'Kiểm tra lại' : 'Thử lại', onClick: options.onRetry },
  });
}
