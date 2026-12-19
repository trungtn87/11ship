import { Logger } from '@nestjs/common';

export const SHIPPER_FEE_ENABLED_ENV = 'SHIPPER_FEE_ENABLED';
export const SHOP_FEE_ENABLED_ENV = 'SHOP_FEE_ENABLED';

const logger = new Logger('FeeSwitchConfig');

export function parseFeeSwitch(env: Readonly<Record<string, string | undefined>>, name: string): boolean {
  const raw = env[name];
  if (raw === undefined) {
    return false;
  }
  const value = raw.trim().toLowerCase();
  if (value === 'true') {
    return true;
  }
  if (value !== '' && value !== 'false') {
    logger.warn(`${name} has an unrecognised value; the fee switch stays OFF`);
  }
  return false;
}
