import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';

/** The commission label an assignment carries when it was accepted inside the free window (no hold, no debit). */
export const FREE_COMMISSION_POLICY = 'COMMISSION_FREE';

/**
 * Answers "is the Shipper commission free at this instant?" from SHIPPER_FREE_UNTIL. The window is open while `now < untilMs`, judged by the server
 * clock at the moment of the decision (the accept command uses the database clock it already reads). Without the variable it is never open.
 */
@Injectable()
export class ShipperFreeWindow {
  readonly #untilMs: number | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.#untilMs = config.shipperFree?.untilMs;
  }

  /** True once a CONFIGURED window has ended (the end instant itself counts as ended). Always false when SHIPPER_FREE_UNTIL is unset. */
  hasEndedAt(nowMs: number): boolean {
    return this.#untilMs !== undefined && nowMs >= this.#untilMs;
  }

  isFreeAt(nowMs: number): boolean {
    return this.#untilMs !== undefined && nowMs < this.#untilMs;
  }
}
