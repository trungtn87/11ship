import { createHmac } from 'node:crypto';
import { AppError } from '../../platform/common/app-errors';
import { normalizeVietnamMobile } from '../auth/phone';
import { ZaloIdentityPort } from './zalo-identity-port';

export const ZALO_GRAPH_ORIGIN = 'https://graph.zalo.me';
const TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 8192;
const ZALO_ID = /^[0-9A-Za-z_-]{1,64}$/;

export interface ZaloGraphOptions {
  readonly origin?: string;
  readonly timeoutMs?: number;
}

export class ZaloGraphIdentityPort implements ZaloIdentityPort {
  readonly #origin: string;
  readonly #timeoutMs: number;

  constructor(private readonly appSecret: string, options: ZaloGraphOptions = {}) {
    this.#origin = options.origin ?? ZALO_GRAPH_ORIGIN;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  async resolveId(input: { accessToken: string }): Promise<string> {
    const proof = createHmac('sha256', this.appSecret).update(input.accessToken).digest('hex');
    const body = await this.#get('/v2.0/me?fields=id', { access_token: input.accessToken, appsecret_proof: proof });
    const id = body.id;
    if (typeof id !== 'string' || !ZALO_ID.test(id)) {
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return id;
  }

  async resolvePhone(input: { accessToken: string; phoneToken: string }): Promise<string> {
    const body = await this.#get('/v2.0/me/info', { access_token: input.accessToken, code: input.phoneToken, secret_key: this.appSecret });
    const data = body.data;
    const number = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>).number : undefined;
    const normalized = typeof number === 'string' ? normalizeVietnamMobile(number) : undefined;
    if (normalized === undefined) {
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return normalized;
  }

  async #get(path: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
    let text: string;
    try {
      const response = await fetch(`${this.#origin}${path}`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new AppError('ZALO_UNAVAILABLE');
      }
      text = await readLimited(response);
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('ZALO_UNAVAILABLE');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AppError('ZALO_UNAVAILABLE');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new AppError('ZALO_UNAVAILABLE');
    }
    const body = parsed as Record<string, unknown>;
    if (body.error !== undefined && body.error !== 0) {
      if (typeof body.error !== 'number') {
        throw new AppError('ZALO_UNAVAILABLE');
      }
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return body;
  }
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    throw new AppError('ZALO_UNAVAILABLE');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new AppError('ZALO_UNAVAILABLE');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
