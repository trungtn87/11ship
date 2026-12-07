import { BadRequestException, Controller, Get, Header, Param, Req, Res } from '@nestjs/common';
import { OtpClientIp, OtpIpRequest } from '../../accounts/auth/otp-client-ip';
import { PublicRateLimitedError } from '../../platform/http/public-rate-limited-error';
import { DeliveryCustomerService, PublicTrackResult } from './delivery-customer-service';
import { PublicRateLimiter } from './public-rate-limiter';

/**
 * The per-address limiter of these public routes counts OtpClientIp.identity: the socket's address, and X-Forwarded-For only from a
 * proxy listed in ADMIN_AUTH_TRUSTED_PROXY_IPS. Express `req.ip` is not used: trust proxy is off, so behind nginx it was always the
 * proxy's address and every visitor shared one bucket.
 */
type HttpRequest = OtpIpRequest;

interface HttpResponse {
  setHeader(name: string, value: string): unknown;
  status?(code: number): unknown;
}

function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Share tokens: 22 characters (128 bits, issued now) or 32 characters (issued before the short link; those links stay valid).
 * Anything else is refused before the database is touched.
 */
export const TOKEN_PATTERN = /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{32})$/;

const STATE_LABELS: Record<string, string> = {
  waiting_driver: 'Đang tìm shipper',
  accepted: 'Shipper đã nhận chuyến',
  location_confirmed: 'Shipper đang tới điểm lấy hàng',
  picked_up: 'Đã lấy hàng, đang giao',
  delivering: 'Đang giao hàng',
  completed: 'Hoàn thành',
  failed: 'Giao thất bại',
  cancelled_by_merchant: 'Đã hủy',
  cancelled_by_system: 'Hệ thống đã hủy',
  search_stopped: 'Dừng tìm kiếm',
};

/** The four-step progress bar. Index 0 = step 1. */
const STEP_LABELS = ['Đang tìm shipper', 'Đã có shipper', 'Đã lấy hàng', 'Đang giao / Hoàn thành'];

const EXPIRED_CARD =
  '<section class="card expired"><h2>Link không còn hiệu lực</h2>' +
  '<p>Liên kết theo dõi này đã hết hạn, đã bị thu hồi hoặc chuyến giao đã kết thúc.</p></section>';

/** Mirrors progressStep() in the page script below: keep the two in step. */
export function progressStep(state: string | undefined): number {
  switch (state) {
    case 'accepted':
    case 'location_confirmed':
      return 2;
    case 'picked_up':
      return 3;
    case 'delivering':
    case 'completed':
      return 4;
    default:
      return 1;
  }
}

function vnd(amount: unknown): string {
  return `${Math.round(Number(amount)).toLocaleString('vi-VN')} đ`;
}

function kvRow(label: string, value: string): string {
  return `<div class="kv"><span class="k">${label}</span><span class="v">${value}</span></div>`;
}

/**
 * Money block. Zero collected means no "0 đ" lines: a single neutral line instead. Mirrors moneyHtml() in the page script.
 * recipient_pays_vnd is computed by the service (recipientPaysVnd); this only chooses how to show it.
 */
export function moneyHtml(data: Pick<PublicTrackResult, 'cod_vnd' | 'recipient_pays_vnd'>): string {
  const cod = Number(data.cod_vnd ?? 0);
  const pays = data.recipient_pays_vnd;
  if (cod > 0) {
    return kvRow('Tiền thu hộ (COD)', vnd(cod))
      + kvRow('Người nhận cần trả', pays === null || pays === undefined ? 'Chưa chốt phí giao' : vnd(pays));
  }
  if (pays === null || pays === undefined) {
    return '<p class="line">Chưa chốt phí giao</p>';
  }
  if (Number(pays) > 0) {
    return kvRow('Người nhận cần trả', vnd(pays));
  }
  return '<p class="line">Không thu tiền người nhận</p>';
}

function stepsHtml(step: number): string {
  return STEP_LABELS.map((label, index) => {
    const n = index + 1;
    const cls = n < step ? 'done' : n === step ? 'current' : 'todo';
    const aria = n === step ? ' aria-current="step"' : '';
    return `<li class="${cls}"${aria}><span class="bar"></span><span class="lbl">${label}</span></li>`;
  }).join('');
}

/** Vietnam wall-clock HH:mm (UTC+7, no DST), independent of the server's time zone. */
function hhmmVn(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function applySecurityHeaders(res: HttpResponse): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

const PAGE_STYLE = `
    [hidden] { display: none !important; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html { -webkit-text-size-adjust: 100%; }
    body {
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 1rem; line-height: 1.5; color: #191919; background: #F4F4F0; min-height: 100vh;
      overflow-wrap: anywhere;
    }
    .brand { background: #FFC400; color: #191919; padding: 16px 20px; }
    .brand .name { font-size: 1.25rem; font-weight: 800; letter-spacing: 0.01em; }
    .brand .title { font-size: 1rem; font-weight: 600; margin-top: 2px; }
    main { max-width: 480px; margin: 0 auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .card { background: #fff; border-radius: 12px; padding: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.08); min-width: 0; }
    .label { font-size: 0.875rem; color: #4A4A4A; }
    .code { font-size: 1.5rem; font-weight: 800; letter-spacing: 0.02em; margin-top: 2px; }
    .chip { display: inline-block; margin-top: 10px; padding: 4px 12px; border-radius: 999px; font-size: 0.9375rem; font-weight: 700; }
    .chip-1 { background: #FFF1B8; color: #4A3500; }
    .chip-2 { background: #DBEAFE; color: #1E3A8A; }
    .chip-3 { background: #E0E7FF; color: #3730A3; }
    .chip-4 { background: #DCFCE7; color: #14532D; }
    .steps { list-style: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 16px; }
    .steps li { display: flex; flex-direction: column; gap: 6px; font-size: 0.8125rem; line-height: 1.3; color: #4A4A4A; }
    .steps .bar { display: block; height: 6px; border-radius: 3px; background: #DCDAD0; }
    .steps .done .bar { background: #191919; }
    .steps .current .bar { background: #C98F00; }
    .steps .current .lbl { color: #191919; font-weight: 700; }
    .steps .todo .lbl { color: #595959; }
    .kv { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 10px 0; border-top: 1px solid #ECEBE4; }
    .kv:first-child { border-top: none; padding-top: 0; }
    .kv .k { color: #4A4A4A; font-size: 0.9375rem; }
    .kv .v { font-weight: 700; text-align: right; }
    .line { font-weight: 600; padding: 10px 0 0; border-top: 1px solid #ECEBE4; }
    .card h2 { font-size: 1rem; font-weight: 700; margin-bottom: 8px; }
    .notice { background: #F4F4F0; color: #2B2B2B; border-radius: 8px; padding: 12px; font-size: 0.9375rem; }
    .notice.warn { background: #FFF1B8; color: #4A3500; }
    #map { height: 220px; width: 100%; border-radius: 8px; margin-top: 10px; border: 1px solid #C9C7BC; }
    .expired p { color: #2B2B2B; }
    .foot { text-align: center; font-size: 0.875rem; color: #4A4A4A; padding: 8px 0 24px; }
    a:focus-visible, button:focus-visible { outline: 3px solid #191919; outline-offset: 2px; }
`;

@Controller()
export class DeliveryTrackingPublicController {
  /** 60 requests/minute per client address; bounded memory and per-request work (see PublicRateLimiter). */
  private readonly limiter = new PublicRateLimiter();

  constructor(
    private readonly customer: DeliveryCustomerService,
    private readonly clientIp: OtpClientIp,
  ) {}

  private checkRateLimit(identity: string): void {
    const decision = this.limiter.take(identity);
    if (!decision.allowed) {
      throw new PublicRateLimitedError(decision.retryAfterSeconds);
    }
  }

  @Get('public/tracking/:token')
  async getStatus(@Param('token') token: string, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<{ data: PublicTrackResult }> {
    this.checkRateLimit(this.clientIp.identity(req));
    applySecurityHeaders(res);

    if (!TOKEN_PATTERN.test(token)) {
      throw new BadRequestException('Mã theo dõi không hợp lệ');
    }

    const data = await this.customer.publicTrack(token);
    return { data };
  }

  /** /t/:token is the short share link; /track/:token is the legacy link (32-character tokens) and keeps working. */
  @Get(['t/:token', 'track/:token'])
  @Header('Content-Type', 'text/html; charset=utf-8')
  async renderHtml(@Param('token') token: string, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse): Promise<string> {
    this.checkRateLimit(this.clientIp.identity(req));
    applySecurityHeaders(res);

    if (!TOKEN_PATTERN.test(token)) {
      throw new BadRequestException('Mã theo dõi không hợp lệ');
    }

    const data: PublicTrackResult = await this.customer.publicTrack(token);
    return data.status === 'EXPIRED' ? this.expiredPage() : this.activePage(token, data);
  }

  private expiredPage(): string {
    return pageShell('Link không còn hiệu lực — 11Ship', `<main id="main">${EXPIRED_CARD}<p class="foot">Cung cấp bởi 11Ship</p></main>`, '');
  }

  private activePage(token: string, data: PublicTrackResult): string {
    const step = progressStep(data.state);
    const stateLabel = data.state ? (STATE_LABELS[data.state] ?? 'Đang xử lý') : 'Đang xử lý';
    const loc = data.location;

    const locNotice = loc
      ? `<div id="loc-notice" class="notice${loc.is_stale ? ' warn' : ''}">Cập nhật lúc ${hhmmVn(loc.recorded_at)}${loc.is_stale ? '. Tín hiệu yếu, vị trí có thể đã cũ' : ''}</div>`
      : '<div id="loc-notice" class="notice">Người gửi chưa chia sẻ vị trí shipper</div>';

    const body = `<main id="main">
      <section class="card" aria-labelledby="code-label">
        <div class="label" id="code-label">Mã chuyến</div>
        <div class="code" id="val-code">${escapeHtml(data.code ?? '—')}</div>
        <span class="chip chip-${step}" id="val-state">${escapeHtml(stateLabel)}</span>
        <ol class="steps" id="steps" aria-label="Tiến trình giao hàng">${stepsHtml(step)}</ol>
        <p class="notice warn" id="trk-stale" role="status" hidden></p>
      </section>
      <section class="card">
        <div class="kv"><span class="k">Hàng hóa</span><span class="v" id="val-goods">${escapeHtml(data.goods_description ?? '—')}</span></div>
        <div id="money">${moneyHtml(data)}</div>
      </section>
      <section class="card" aria-labelledby="loc-label">
        <h2 id="loc-label">Vị trí shipper</h2>
        ${locNotice}
        <div id="map"${loc ? '' : ' hidden'}></div>
      </section>
      <p class="foot">Cung cấp bởi 11Ship</p>
    </main>`;

    const script = pageScript(token, loc ? { lat: loc.lat, lng: loc.lng } : null);
    return pageShell(`Theo dõi đơn ${escapeHtml(data.code ?? '')} — 11Ship`, body, script);
  }
}

function pageShell(title: string, main: string, script: string): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
  <meta name="referrer" content="no-referrer">
  <title>${title}</title>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin=""/>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <header class="brand">
    <div class="name">11Ship</div>
    <h1 class="title">Theo dõi giao hàng</h1>
  </header>
  ${main}
  ${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

/**
 * Client side: polls /v1/public/tracking/<token> every 5 s and re-renders the same blocks the server rendered.
 * The token is base64url (validated by TOKEN_PATTERN), so JSON.stringify inside a script tag is safe.
 * The rules here (progressStep, moneyHtml, stepsHtml) mirror the server functions of the same names.
 */
function pageScript(token: string, initialLocation: { lat: number; lng: number } | null): string {
  return `
    var token = ${JSON.stringify(token)};
    var STATE_LABELS = ${JSON.stringify(STATE_LABELS)};
    var STEP_LABELS = ${JSON.stringify(STEP_LABELS)};
    var EXPIRED_CARD = ${JSON.stringify(EXPIRED_CARD)};
    var FOOT = '<p class="foot">Cung cấp bởi 11Ship</p>';
    var map = null;
    var marker = null;
    var pollTimer = null;
    // Time of the last successful update; the page was rendered with fresh data, so it starts now.
    var lastOk = new Date();

    function showStale() {
      var el = document.getElementById('trk-stale');
      if (!el) return;
      el.textContent = 'Chưa cập nhật được chuyến · lần cập nhật cuối ' + hhmm(lastOk.toISOString());
      el.hidden = false;
    }

    function clearStale() {
      var el = document.getElementById('trk-stale');
      if (el) el.hidden = true;
    }

    function progressStep(state) {
      if (state === 'accepted' || state === 'location_confirmed') return 2;
      if (state === 'picked_up') return 3;
      if (state === 'delivering' || state === 'completed') return 4;
      return 1;
    }

    function vnd(amount) {
      return Math.round(Number(amount)).toLocaleString('vi-VN') + ' đ';
    }

    function kvRow(label, value) {
      return '<div class="kv"><span class="k">' + label + '</span><span class="v">' + value + '</span></div>';
    }

    function moneyHtml(d) {
      var cod = Number(d.cod_vnd || 0);
      var pays = d.recipient_pays_vnd;
      var noPays = pays === null || pays === undefined;
      if (cod > 0) {
        return kvRow('Tiền thu hộ (COD)', vnd(cod)) +
          kvRow('Người nhận cần trả', noPays ? 'Chưa chốt phí giao' : vnd(pays));
      }
      if (noPays) return '<p class="line">Chưa chốt phí giao</p>';
      if (Number(pays) > 0) return kvRow('Người nhận cần trả', vnd(pays));
      return '<p class="line">Không thu tiền người nhận</p>';
    }

    function stepsHtml(step) {
      var out = '';
      for (var n = 1; n <= 4; n += 1) {
        var cls = n < step ? 'done' : (n === step ? 'current' : 'todo');
        var aria = n === step ? ' aria-current="step"' : '';
        out += '<li class="' + cls + '"' + aria + '><span class="bar"></span><span class="lbl">' + STEP_LABELS[n - 1] + '</span></li>';
      }
      return out;
    }

    function hhmm(iso) {
      return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
    }

    function initMap(lat, lng) {
      if (typeof L === 'undefined') return;
      var mapEl = document.getElementById('map');
      if (!mapEl) return;
      if (!map) {
        // Start over the public service area. Requests to the basemap provider must not follow a driver's position.
        map = L.map('map').fitBounds([[22.43, 106.0], [22.91, 106.52]]);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '© OpenStreetMap'
        }).addTo(map);
        marker = L.marker([lat, lng]).addTo(map);
      } else {
        marker.setLatLng([lat, lng]);
      }
    }

    function removeMap() {
      if (map) { map.remove(); map = null; marker = null; }
    }

    function renderLocation(loc) {
      var notice = document.getElementById('loc-notice');
      var mapEl = document.getElementById('map');
      if (loc) {
        notice.className = 'notice' + (loc.is_stale ? ' warn' : '');
        notice.textContent = 'Cập nhật lúc ' + hhmm(loc.recorded_at) + (loc.is_stale ? '. Tín hiệu yếu, vị trí có thể đã cũ' : '');
        mapEl.hidden = false;
        initMap(loc.lat, loc.lng);
      } else {
        notice.className = 'notice';
        notice.textContent = 'Người gửi chưa chia sẻ vị trí shipper';
        mapEl.hidden = true;
        removeMap();
      }
    }

    function wipeSensitiveData() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      removeMap();
      var main = document.getElementById('main');
      if (main) main.innerHTML = EXPIRED_CARD + FOOT;
    }

    function applyActive(d) {
      var step = progressStep(d.state);
      var chip = document.getElementById('val-state');
      if (chip) {
        chip.className = 'chip chip-' + step;
        chip.textContent = STATE_LABELS[d.state] || 'Đang xử lý';
      }
      var steps = document.getElementById('steps');
      if (steps) steps.innerHTML = stepsHtml(step);
      var goods = document.getElementById('val-goods');
      if (goods) goods.textContent = d.goods_description || '—';
      var money = document.getElementById('money');
      if (money) money.innerHTML = moneyHtml(d);
      renderLocation(d.location);
      lastOk = new Date();
      clearStale();
    }

    ${initialLocation ? `initMap(${initialLocation.lat}, ${initialLocation.lng});` : ''}

    pollTimer = setInterval(async function () {
      try {
        var res = await fetch('/v1/public/tracking/' + encodeURIComponent(token), { cache: 'no-store' });
        if (!res.ok) {
          if (res.status === 400 || res.status === 404) {
            wipeSensitiveData();
            return;
          }
          showStale();
          return;
        }
        var json = await res.json();
        var d = json.data;
        if (!d || d.status === 'EXPIRED') {
          wipeSensitiveData();
          return;
        }
        applyActive(d);
      } catch (_) {
        showStale();
      }
    }, 5000);
  `;
}
