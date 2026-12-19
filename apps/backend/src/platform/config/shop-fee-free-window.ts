import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';

@Injectable()
export class ShopFeeFreeWindow {
  readonly #enabled: boolean;
  readonly #untilMs: number | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.#enabled = config.shopFeeEnabled === true;
    this.#untilMs = config.shopFeeFree?.untilMs;
  }

  isFreeAt(nowMs: number): boolean {
    return !this.#enabled || (this.#untilMs !== undefined && nowMs < this.#untilMs);
  }
}
