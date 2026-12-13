
export type HealthFailureReason =
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'BAD_RESPONSE'
  | 'NOT_READY'
  | 'UNEXPECTED_STATUS';

export interface HealthCopy {
  readonly title: string;
  readonly text: string;
}

export const HEALTH_COPY = {
  checking: { title: 'Đang kiểm tra kết nối…', text: 'Vui lòng chờ trong giây lát.' },
  ready: { title: 'Máy chủ sẵn sàng', text: 'Ứng dụng đã kết nối được với máy chủ.' },
  backend_not_ready: { title: 'Máy chủ chưa sẵn sàng', text: 'Máy chủ đã phản hồi nhưng chưa sẵn sàng phục vụ. Vui lòng thử lại sau ít phút.' },
  offline: { title: 'Không có kết nối mạng', text: 'Vui lòng kiểm tra kết nối internet và thử lại.' },
  timeout: { title: 'Máy chủ phản hồi quá lâu', text: 'Chưa nhận được phản hồi. Vui lòng thử lại.' },
  bad_response: { title: 'Máy chủ phản hồi chưa đúng', text: 'Phản hồi từ máy chủ không như mong đợi. Vui lòng thử lại; nếu vẫn lỗi, hãy gửi thông tin chẩn đoán cho người hỗ trợ.' },
} as const satisfies Record<string, HealthCopy>;

export type HealthPhase = keyof typeof HEALTH_COPY;

export const HEALTH_REASON_LABEL: Readonly<Record<HealthFailureReason, string>> = {
  OFFLINE: 'Không kết nối được',
  TIMEOUT: 'Quá thời gian chờ',
  BAD_RESPONSE: 'Nội dung phản hồi không đúng',
  NOT_READY: 'Chưa sẵn sàng (503)',
  UNEXPECTED_STATUS: 'Mã phản hồi không đúng',
};

const REDACTED = '[đã ẩn]';

const SENSITIVE_KEY = 'pass(?:word|wd)?|secret|token|api[_-]?key|authorization|cookie|set-cookie|session(?:[_-]?id)?|otp|dsn|database[_-]?url|credential|private[_-]?key|csrf';

const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${REDACTED}@`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  [new RegExp(`(["']?\\b(?:${SENSITIVE_KEY})s?\\b["']?)\\s*[:=]\\s*(?:"[^"]*"|'[^']*'|[^\\s,;&}]+)`, 'gi'), `$1=${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, REDACTED],
  [/[A-Za-z0-9_+/=-]{32,}/g, REDACTED],
];

export function sanitizeDiagnosticText(input: unknown, maxLength = 200): string {
  if (typeof input !== 'string') {
    return '';
  }
  const withoutStack = input
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+\S/.test(line))
    .join(' ');
  let text = withoutStack.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
  for (const [pattern, replacement] of REDACTIONS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s+/g, ' ').trim();
  const limit = Math.max(1, Math.floor(maxLength));
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
