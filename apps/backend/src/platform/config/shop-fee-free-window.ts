import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';

/**
 * Answers "is the shop platform fee free at this instant?" from SHOP_FEE_FREE_UNTIL. The window is open while `now < untilMs`, judged by the server clock at
 * the moment of the decision. Without the variable it is never open.
 */
@Injectable()
export class ShopFeeFreeWindow {
  readonly #untilMs: number | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.#untilMs = config.shopFeeFree?.untilMs;
  }

  isFreeAt(nowMs: number): boolean {
    return this.#untilMs !== undefined && nowMs < this.#untilMs;
  }
}
