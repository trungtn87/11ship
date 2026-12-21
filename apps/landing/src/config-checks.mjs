export const PENDING = '[Đang cập nhật]';

export function assertMoitCertificateUrl(enabled, url) {
  if (!enabled) return;
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed?.protocol !== 'https:' || parsed.hostname !== 'online.gov.vn') {
    throw new Error('moitCertificateEnabled=true yêu cầu moitCertificateUrl là URL https trên online.gov.vn');
  }
}

export function pendingFields(config, policies) {
  const configKeys = Object.entries(config)
    .filter(([, value]) => value === PENDING)
    .map(([key]) => `site.config.json: ${key}`);
  const policyLines = policies.flatMap(({ path, sections }) => sections
    .flatMap(({ paragraphs }) => paragraphs)
    .filter((paragraph) => paragraph.includes(PENDING))
    .map((paragraph) => `${path}: ${paragraph.replace(PENDING, '').replace(/:\s*$/, '')}`));
  return [...configKeys, ...policyLines];
}
