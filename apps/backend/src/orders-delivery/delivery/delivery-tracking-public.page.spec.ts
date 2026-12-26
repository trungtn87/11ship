import { describe, expect, it } from '@jest/globals';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { AppConfig } from '../../platform/config/app-config';
import { canonicalBaseUrl } from './delivery-customer.controller';
import { DeliveryCustomerService, PublicTrackResult } from './delivery-customer-service';
import { isPublicTrackingPath, issueShareToken, trackingUrlFor } from './delivery-share-link';
import { DeliveryTrackingPublicController, TOKEN_PATTERN, moneyHtml, progressStep } from './delivery-tracking-public.controller';

const LONG_TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';
const SHORT_TOKEN = 'abcdefghijklmnopqrstuv';
const res = { setHeader: (): void => undefined };
const req = { ip: '198.51.100.20', headers: {}, socket: { remoteAddress: '198.51.100.20' } };

function controllerReturning(data: PublicTrackResult): DeliveryTrackingPublicController {
  const config = { adminAuth: { trustedProxyIps: [] } } as unknown as AppConfig;
  const customer = { publicTrack: async () => data } as unknown as DeliveryCustomerService;
  return new DeliveryTrackingPublicController(customer, new OtpClientIp(config));
}

const ACTIVE: PublicTrackResult = {
  status: 'ACTIVE',
  code: 'DL-1001',
  state: 'accepted',
  goods_description: 'Hộp bánh',
  cod_vnd: 0,
  recipient_pays_vnd: 0,
  fee_payer: 'CUSTOMER',
  location: null,
};

function moneySection(html: string): string {
  const match = html.match(/<div id="money">([\s\S]*?)<\/section>/);
  if (!match) throw new Error('money block not rendered');
  return match[1];
}

const vnd = (n: number): string => `${n.toLocaleString('vi-VN')} đ`;

describe('TOKEN_PATTERN (short share link)', () => {
  it('accepts the new 22-character token and the legacy 32-character token', () => {
    expect(TOKEN_PATTERN.test(SHORT_TOKEN)).toBe(true);
    expect(TOKEN_PATTERN.test(LONG_TOKEN)).toBe(true);
    expect(TOKEN_PATTERN.test('ABCDEFGHIJKLMNOPQRST-_')).toBe(true);
  });

  it('refuses any other length', () => {
    for (const length of [0, 1, 21, 23, 24, 31, 33, 80]) {
      expect(TOKEN_PATTERN.test('a'.repeat(length))).toBe(false);
    }
  });

  it('refuses characters outside base64url', () => {
    expect(TOKEN_PATTERN.test('abcdefghijklmnopqrstu+')).toBe(false);
    expect(TOKEN_PATTERN.test('abcdefghijklmnopqrstu/')).toBe(false);
    expect(TOKEN_PATTERN.test('abcdefghijklmnopqrstu=')).toBe(false);
    expect(TOKEN_PATTERN.test('abcdefghijklmnopqrs tu')).toBe(false);
  });
});

describe('share token and link', () => {
  it('a newly issued token is 22 base64url characters and passes TOKEN_PATTERN', () => {
    const a = issueShareToken();
    const b = issueShareToken();
    expect(a).toHaveLength(22);
    expect(TOKEN_PATTERN.test(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('the tracking link is {baseUrl}/t/<token>, or a relative /t/<token> without a base URL', () => {
    expect(trackingUrlFor('https://11local.vn/', SHORT_TOKEN)).toBe(`https://11local.vn/t/${SHORT_TOKEN}`);
    expect(trackingUrlFor('https://11local.vn', SHORT_TOKEN)).toBe(`https://11local.vn/t/${SHORT_TOKEN}`);
    expect(trackingUrlFor(undefined, SHORT_TOKEN)).toBe(`/t/${SHORT_TOKEN}`);
    expect(trackingUrlFor('', SHORT_TOKEN)).toBe(`/t/${SHORT_TOKEN}`);
  });

  it('without APP_URL and with an untrusted host the base URL is empty, never a guessed domain', () => {
    const saved = { app: process.env.APP_URL, canonical: process.env.CANONICAL_URL };
    delete process.env.APP_URL;
    delete process.env.CANONICAL_URL;
    try {
      const untrusted = { headers: { host: 'attacker.example' } } as unknown as Parameters<typeof canonicalBaseUrl>[0];
      expect(canonicalBaseUrl(untrusted)).toBe('');
      const trusted = { headers: { host: 'localhost:3000' } } as unknown as Parameters<typeof canonicalBaseUrl>[0];
      expect(canonicalBaseUrl(trusted)).toBe('http://localhost:3000');
      process.env.APP_URL = 'https://11local.vn/';
      expect(canonicalBaseUrl(untrusted)).toBe('https://11local.vn');
    } finally {
      if (saved.app === undefined) delete process.env.APP_URL; else process.env.APP_URL = saved.app;
      if (saved.canonical === undefined) delete process.env.CANONICAL_URL; else process.env.CANONICAL_URL = saved.canonical;
    }
  });

  it('the public paths /t/, /track/ and /public/tracking/ are rewritten to v1; an already prefixed path is not', () => {
    expect(isPublicTrackingPath(`/t/${SHORT_TOKEN}`)).toBe(true);
    expect(isPublicTrackingPath(`/track/${LONG_TOKEN}`)).toBe(true);
    expect(isPublicTrackingPath(`/public/tracking/${SHORT_TOKEN}`)).toBe(true);
    expect(isPublicTrackingPath(`/v1/t/${SHORT_TOKEN}`)).toBe(false);
    expect(isPublicTrackingPath(`/v1/track/${LONG_TOKEN}`)).toBe(false);
    expect(isPublicTrackingPath('/t')).toBe(false);
    expect(isPublicTrackingPath('/tracking/x')).toBe(false);
  });
});

describe('tracking page renders at /t/ and /track/ for both token lengths', () => {
  it.each([
    ['short', SHORT_TOKEN],
    ['legacy', LONG_TOKEN],
  ])('renders the 11Ship page for a %s token', async (_label, token) => {
    const html = await controllerReturning(ACTIVE).renderHtml(token, req, res);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Theo dõi giao hàng');
    expect(html).toContain('Cung cấp bởi 11Ship');
    expect(html).toContain('https://apps.apple.com/vn/app/11food/id6836866599');
    expect(html).toContain('Android sắp có');
    expect(html).toContain('#FFC400');
    expect(html).not.toContain('#0284c7');
  });

  it('lets map tiles see the origin only, never the token path', async () => {
    const headers: Record<string, string> = {};
    const html = await controllerReturning(ACTIVE).renderHtml(SHORT_TOKEN, req, { setHeader: (name: string, value: string) => void (headers[name] = value) } as never);
    expect(headers['Referrer-Policy']).toBe('strict-origin');
    expect(html).toContain('<meta name="referrer" content="strict-origin">');
  });

  it('the poll URL inside the page stays on the existing /v1 API', async () => {
    const html = await controllerReturning(ACTIVE).renderHtml(SHORT_TOKEN, req, res);
    expect(html).toContain("'/v1/public/tracking/' + encodeURIComponent(token)");
  });

  it('a failed poll shows "not updated" with the last update time; new data clears it; the expired link still wipes the page', async () => {
    const html = await controllerReturning(ACTIVE).renderHtml(SHORT_TOKEN, req, res);
    expect(html).toContain('<p class="notice warn" id="trk-stale" role="status" hidden></p>');
    expect(html).toContain('Chưa cập nhật được chuyến · lần cập nhật cuối ');
    expect(html).toContain('showStale();');
    expect(html).toContain('clearStale();');
    expect(html).toContain('wipeSensitiveData();');
  });

  it('a revoked or ended link renders only the neutral expired card, no trip details', async () => {
    const html = await controllerReturning({ status: 'EXPIRED', code: 'DL-9999', message: 'x' }).renderHtml(SHORT_TOKEN, req, res);
    expect(html).toContain('Link không còn hiệu lực');
    expect(html).not.toContain('DL-9999');
    expect(html).not.toContain('id="val-code"');
    expect(html).not.toContain('id="money"');
  });
});

describe('money display', () => {
  it('cash on delivery 0 and no recipient payment: no "0 đ" lines, one neutral line', async () => {
    const html = await controllerReturning({ ...ACTIVE, cod_vnd: 0, recipient_pays_vnd: 0 }).renderHtml(SHORT_TOKEN, req, res);
    const money = moneySection(html);
    expect(money).toContain('Không thu tiền người nhận');
    expect(money).not.toContain('Tiền thu hộ');
    expect(money).not.toContain('Người nhận cần trả');
    expect(html).not.toContain('0 đ');
  });

  it('cash on delivery above 0 shows the exact amounts', async () => {
    const html = await controllerReturning({ ...ACTIVE, cod_vnd: 150000, recipient_pays_vnd: 150000 }).renderHtml(SHORT_TOKEN, req, res);
    const money = moneySection(html);
    expect(money).toContain('Tiền thu hộ (COD)');
    expect(money).toContain(vnd(150000));
    expect(money).toContain('Người nhận cần trả');
    expect(money).not.toContain('Không thu tiền người nhận');
  });

  it('no cash on delivery but the recipient pays a fee: the amount is shown', async () => {
    const html = await controllerReturning({ ...ACTIVE, cod_vnd: 0, recipient_pays_vnd: 25000 }).renderHtml(SHORT_TOKEN, req, res);
    const money = moneySection(html);
    expect(money).toContain('Người nhận cần trả');
    expect(money).toContain(vnd(25000));
    expect(money).not.toContain('Tiền thu hộ');
  });

  it('an unset fee shows "Chưa chốt phí giao"', () => {
    expect(moneyHtml({ cod_vnd: 0, recipient_pays_vnd: null })).toContain('Chưa chốt phí giao');
    expect(moneyHtml({ cod_vnd: 50000, recipient_pays_vnd: null })).toContain('Chưa chốt phí giao');
  });
});

describe('progress and location', () => {
  it('maps states to the four steps', () => {
    expect(progressStep('waiting_driver')).toBe(1);
    expect(progressStep('accepted')).toBe(2);
    expect(progressStep('location_confirmed')).toBe(2);
    expect(progressStep('picked_up')).toBe(3);
    expect(progressStep('delivering')).toBe(4);
  });

  it('renders the progress bar with the current step marked', async () => {
    const html = await controllerReturning({ ...ACTIVE, state: 'picked_up' }).renderHtml(SHORT_TOKEN, req, res);
    expect(html).toContain('aria-current="step"');
    expect(html).toContain('Đã lấy hàng');
    expect(html).toContain('Đang giao / Hoàn thành');
    expect(html).toContain('chip-3');
  });

  it('without a shared location: the neutral notice and a hidden map', async () => {
    const html = await controllerReturning({ ...ACTIVE, location: null }).renderHtml(SHORT_TOKEN, req, res);
    expect(html).toContain('Người gửi chưa chia sẻ vị trí shipper');
    expect(html).toContain('<div id="map" hidden>');
  });

  it('with a location: the time in Vietnam time and a map; a stale fix carries a warning', async () => {
    const fresh = await controllerReturning({
      ...ACTIVE,
      location: { lat: 10.7769, lng: 106.7009, recorded_at: '2026-12-01T03:05:00.000Z', is_stale: false },
    }).renderHtml(SHORT_TOKEN, req, res);
    expect(fresh).toContain('Cập nhật lúc 10:05');
    expect(fresh).toContain('<div id="map"></div>');
    expect(fresh).toMatch(/<div id="loc-notice" class="notice">Cập nhật lúc 10:05<\/div>/);

    const stale = await controllerReturning({
      ...ACTIVE,
      location: { lat: 10.7769, lng: 106.7009, recorded_at: '2026-12-01T03:05:00.000Z', is_stale: true },
    }).renderHtml(SHORT_TOKEN, req, res);
    expect(stale).toMatch(/<div id="loc-notice" class="notice warn">Cập nhật lúc 10:05\. Tín hiệu yếu/);
  });
});

describe('escaping (unchanged guarantee)', () => {
  it('markup in the code or goods description is escaped, not executed', async () => {
    const html = await controllerReturning({
      ...ACTIVE,
      code: '<script>alert(1)</script>',
      goods_description: '"><img src=x onerror=alert(2)>',
    }).renderHtml(SHORT_TOKEN, req, res);
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });
});
