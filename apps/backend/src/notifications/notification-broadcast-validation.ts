import { BadRequestException } from '@nestjs/common';
import { shaped } from '../delivery/delivery-validation';

export const BROADCAST_AUDIENCES = ['ALL', 'SHIPPER', 'SHOP_OWNER', 'CUSTOMER'] as const;
export type BroadcastAudience = (typeof BROADCAST_AUDIENCES)[number];

export interface BroadcastBody {
  readonly audience: BroadcastAudience;
  readonly title: string;
  readonly body: string;
}

function publicText(value: unknown, max: number): string {
  if (typeof value !== 'string') {
    throw new BadRequestException();
  }
  const text = value.trim();
  const scan = text.normalize('NFKC');
  const link = /(?:\b(?:https?|ftp|mailto|tel|sms|intent)\s*:|\/\/|(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+(?:\p{L}{2,63}|xn--[a-z\d-]+)(?![\p{L}\d-])|\b\d{1,3}(?:\.\d{1,3}){3}\b)/iu;
  const otp = /\bOTP\b|mã\s+xác\s+(?:thực|minh)\s*[:=-]?\s*\p{Nd}|(?<!\p{Nd})\p{Nd}{6}(?!\p{Nd})/iu;
  const phone = /\p{Nd}(?:[ .()+-]*\p{Nd}){8,}/u;
  if (!text || [...text].length > max || /[\p{Cc}\p{Cf}]/u.test(text.replaceAll(/\r?\n|\t/g, '')) ||
      link.test(scan) || otp.test(scan) || phone.test(scan.replaceAll(/\s/gu, ' '))) {
    throw new BadRequestException();
  }
  return text;
}

export function parseBroadcastBody(body: unknown): BroadcastBody {
  const { audience, title, body: message } = shaped(body, ['audience', 'title', 'body']);
  if (audience !== 'ALL' && audience !== 'SHIPPER' && audience !== 'SHOP_OWNER' && audience !== 'CUSTOMER') {
    throw new BadRequestException();
  }
  return { audience, title: publicText(title, 120), body: publicText(message, 300) };
}
