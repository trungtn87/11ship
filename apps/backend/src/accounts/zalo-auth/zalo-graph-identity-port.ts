import { createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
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
  readonly #appSecret: string;
  readonly #origin: string;
  readonly #timeoutMs: number;

  constructor(appSecret: string, options: ZaloGraphOptions = {}) {
    this.#appSecret = appSecret;
    this.#origin = options.origin ?? ZALO_GRAPH_ORIGIN;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  async resolveId(input: { accessToken: string }): Promise<string> {
    const proof = createHmac('sha256', this.#appSecret).update(input.accessToken).digest('hex');
    const body = await this.#get('/v2.0/me?fields=id', { access_token: input.accessToken, appsecret_proof: proof });
    const id = body.id;
    if (typeof id !== 'string' || !ZALO_ID.test(id)) {
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return id;
  }

  async resolvePhone(input: { accessToken: string; phoneToken: string }): Promise<string> {
    const body = await this.#get('/v2.0/me/info', { access_token: input.accessToken, code: input.phoneToken, secret_key: this.#appSecret });
    const data = body.data;
    const number = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>).number : undefined;
    const normalized = typeof number === 'string' ? normalizeVietnamMobile(number) : undefined;
    if (normalized === undefined) {
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return normalized;
  }

  async #get(path: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
    const { status, text } = await this.#send(path, headers);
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
    const failed = body.error !== undefined && body.error !== 0;
    if (status !== 200) {
      if (status >= 400 && status < 500 && status !== 421 && status !== 429 && failed && typeof body.error === 'number') {
        throw new AppError('ZALO_TOKEN_INVALID');
      }
      throw new AppError('ZALO_UNAVAILABLE');
    }
    if (failed) {
      if (typeof body.error !== 'number') {
        throw new AppError('ZALO_UNAVAILABLE');
      }
      throw new AppError('ZALO_TOKEN_INVALID');
    }
    return body;
  }

  #send(path: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
    const url = new URL(`${this.#origin}${path}`);
    const client = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const unavailable = (): void => reject(new AppError('ZALO_UNAVAILABLE'));
      const request = client.request(url, { method: 'GET', headers, agent: false, signal: AbortSignal.timeout(this.#timeoutMs) }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > MAX_BODY_BYTES) {
            request.destroy();
            unavailable();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', unavailable);
        response.on('aborted', unavailable);
      });
      request.on('error', unavailable);
      request.end();
    });
  }
}
