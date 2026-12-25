import { randomUUID } from 'node:crypto';
import { Controller, Get, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import { OtpClientIp, OtpIpRequest } from '../../accounts/auth/otp-client-ip';
import { AuthenticatedRequest } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { canonicalBaseUrl } from '../../orders-delivery/delivery/delivery-customer.controller';
import { PublicRateLimiter } from '../../orders-delivery/delivery/public-rate-limiter';
import { PublicRateLimitedError } from '../../platform/http/public-rate-limited-error';
import { ShopShortLinkService } from './shop-short-link-service';

interface HttpResponse {
  setHeader(name: string, value: string): unknown;
  status(code: number): unknown;
  end(body: string): unknown;
  redirect(status: number, url: string): unknown;
}

const MINI_APP_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

export function miniAppIdFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.ZALO_MINIAPP_ID?.trim();
  return raw !== undefined && MINI_APP_ID_PATTERN.test(raw) ? raw : undefined;
}

export function miniAppShopUrl(miniAppId: string, shopId: string): string {
  return `https://zalo.me/s/${encodeURIComponent(miniAppId)}/?shop=${encodeURIComponent(shopId)}`;
}

const MISSING_PAGE = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Liên kết quán — 11Food</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:48px 20px;background:#faf9f5;color:#191919;text-align:center}main{max-width:420px;margin:0 auto}h1{font-size:1.25rem}p{line-height:1.5}</style></head><body><main><h1>Quán này chưa mở nhận đơn qua Zalo</h1><p>Liên kết có thể đã sai, hoặc quán đang tạm nghỉ. Bạn hãy hỏi lại quán để nhận liên kết mới nhé.</p></main></body></html>`;

@UseGuards(SessionAuthGuard)
@Controller('shop/me')
export class ShopZaloLinkController {
  constructor(private readonly links: ShopShortLinkService) {}

  @Get('zalo-link')
  async read(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    const slug = await this.links.slugForOwner(request.auth, (request as { requestId?: string }).requestId ?? randomUUID());
    const base = canonicalBaseUrl(request);
    return { data: { slug, url: base === '' ? null : `${base}/zl/${slug}`, enabled: miniAppIdFromEnv() !== undefined } };
  }
}

@Controller()
export class ZaloShortLinkPublicController {
  private readonly limiter = new PublicRateLimiter();

  constructor(
    private readonly links: ShopShortLinkService,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Get('zl/:slug')
  async open(@Param('slug') slug: string, @Req() req: OtpIpRequest, @Res() res: HttpResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const decision = this.limiter.take(this.clientIp.identity(req));
    if (!decision.allowed) {
      throw new PublicRateLimitedError(decision.retryAfterSeconds);
    }
    const miniAppId = miniAppIdFromEnv();
    const resolved = miniAppId === undefined ? undefined : await this.links.resolve(slug);
    if (miniAppId === undefined || resolved === undefined || resolved.kind !== 'redirect') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(404);
      res.end(MISSING_PAGE);
      return;
    }
    res.redirect(302, miniAppShopUrl(miniAppId, resolved.shopId));
  }
}
