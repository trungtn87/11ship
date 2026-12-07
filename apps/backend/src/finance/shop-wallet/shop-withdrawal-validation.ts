import { BadRequestException } from '@nestjs/common';
import { exactObject } from '../../accounts/auth/auth-validation';
import { parseCanonicalToken } from '../../accounts/auth/tokens';
import { BankFields, parseBankFields } from '../../orders-delivery/shipper-self/shipper-self-validation';

// Strict parsers of the shop's bank account routes (Owner decision 2026-12-07). The bank fields are the Shipper's own parser (a listed bank, 6..20 digits, the holder as
// written). Exact objects: no shop id, wallet id, state or verification state can arrive from a client. Failures never echo the offending key or value.

export type ShopBankFields = BankFields;

/** POST /v1/shop/me/wallet/bank/otp: exact {bank_code, account_number, account_holder}. */
export function parseShopBankOtpRequest(body: unknown): ShopBankFields {
  return parseBankFields(exactObject(body, ['bank_code', 'account_number', 'account_holder']));
}

export interface ShopBankUpdateInput extends ShopBankFields {
  readonly verificationToken: string;
}

/** PUT /v1/shop/me/wallet/bank: exact {bank_code, account_number, account_holder, verification_token}. */
export function parseShopBankUpdate(body: unknown): ShopBankUpdateInput {
  const parsed = exactObject(body, ['bank_code', 'account_number', 'account_holder', 'verification_token']);
  const token = parseCanonicalToken(parsed.verification_token);
  if (token === undefined) {
    throw new BadRequestException();
  }
  return { verificationToken: token, ...parseBankFields(parsed) };
}
