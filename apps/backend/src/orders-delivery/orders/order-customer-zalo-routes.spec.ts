import { describe, expect, it } from '@jest/globals';
import { ALLOW_ZALO_SESSION } from '../../accounts/auth/allow-zalo-session';
import { ALLOW_ZALO_WHEN_OFF } from '../../accounts/auth/allow-zalo-when-off';
import { OrderCustomerController } from './order-customer.controller';

const flag = (key: string, handler: string): boolean => Reflect.getMetadata(key, (OrderCustomerController.prototype as unknown as Record<string, object>)[handler]) === true;

describe('Zalo sessions while Zalo ordering is switched off', () => {
  it('still read, cancel and answer the shipping fee of an existing order', () => {
    for (const handler of ['list', 'read', 'cancel', 'decideFee']) {
      expect([handler, flag(ALLOW_ZALO_SESSION, handler), flag(ALLOW_ZALO_WHEN_OFF, handler)]).toEqual([handler, true, true]);
    }
  });

  it('can neither preview nor place a new order', () => {
    for (const handler of ['preview', 'place']) {
      expect([handler, flag(ALLOW_ZALO_SESSION, handler), flag(ALLOW_ZALO_WHEN_OFF, handler)]).toEqual([handler, true, false]);
    }
  });
});
