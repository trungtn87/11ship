import { Inject, Injectable } from '@nestjs/common';
import { AccountResult, EINVOICE_CLIENT, EinvoiceClient } from './einvoice-client';
import { EinvoiceConfig } from './einvoice-config';
import { vietnamShortYear } from './einvoice-series';

export const ACCOUNT_CACHE_MS = 5 * 60_000;

interface Cached {
  readonly key: string;
  readonly fetchedAtMs: number;
  readonly year: string;
  readonly result: AccountResult;
}

@Injectable()
export class EinvoiceAccountSource {
  #cached: Cached | undefined;

  constructor(@Inject(EINVOICE_CLIENT) private readonly client: EinvoiceClient) {}

  async read(config: EinvoiceConfig, nowMs: number, fresh = false): Promise<AccountResult> {
    const key = `${config.baseUrl} ${config.clientId} ${config.providerAccountId}`;
    const year = vietnamShortYear(nowMs);
    const cached = this.#cached;
    if (!fresh && cached !== undefined && cached.key === key && cached.year === year && nowMs >= cached.fetchedAtMs && nowMs - cached.fetchedAtMs < ACCOUNT_CACHE_MS) {
      return cached.result;
    }
    this.#cached = undefined;
    const result = await this.client.account(config);
    if (result.kind === 'OK') {
      this.#cached = { key, fetchedAtMs: nowMs, year, result };
    }
    return result;
  }
}
