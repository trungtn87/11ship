import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';

export const FREE_COMMISSION_POLICY = 'COMMISSION_FREE';

@Injectable()
export class ShipperFreeWindow {
  readonly #enabled: boolean;
  readonly #untilMs: number | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.#enabled = config.shipperFeeEnabled === true;
    this.#untilMs = config.shipperFree?.untilMs;
  }

  hasEndedAt(nowMs: number): boolean {
    return this.#enabled && this.#untilMs !== undefined && nowMs >= this.#untilMs;
  }

  isFreeAt(nowMs: number): boolean {
    return !this.#enabled || (this.#untilMs !== undefined && nowMs < this.#untilMs);
  }
}
