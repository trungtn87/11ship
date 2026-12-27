export type AdminCliErrorCode =
  | 'LIMIT_CONFIG_MISSING'
  | 'LIMIT_CONFIG_MISMATCH'
  | 'SYSTEM_ACCOUNT_DIFFERENT'
  | 'PHONE_ALREADY_REGISTERED'
  | 'SYSTEM_TARGET_NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'TARGET_IDENTITY_REFUSED';

export class AdminCliError extends Error {
  readonly code: AdminCliErrorCode;

  constructor(code: AdminCliErrorCode) {
    super(code);
    this.name = 'AdminCliError';
    this.code = code;
  }
}
