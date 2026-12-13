import { BadRequestException } from '@nestjs/common';
import { exactObject } from '../../accounts/auth/auth-validation';
import { parseCanonicalToken } from '../../accounts/auth/tokens';
import { BankFields, parseBankFields } from '../../orders-delivery/shipper-self/shipper-self-validation';

export type ShopBankFields = BankFields;

export function parseShopBankOtpRequest(body: unknown): ShopBankFields {
  return parseBankFields(exactObject(body, ['bank_code', 'account_number', 'account_holder']));
}

export interface ShopBankUpdateInput extends ShopBankFields {
  readonly verificationToken: string;
}

export function parseShopBankUpdate(body: unknown): ShopBankUpdateInput {
  const parsed = exactObject(body, ['bank_code', 'account_number', 'account_holder', 'verification_token']);
  const token = parseCanonicalToken(parsed.verification_token);
  if (token === undefined) {
    throw new BadRequestException();
  }
  return { verificationToken: token, ...parseBankFields(parsed) };
}
