
export const SHOP_PAYMENT_READ = 'shop.payment.read';
export const SHOP_PAYMENT_RECORD = 'shop.payment.record';
export const SHOP_ENTITLEMENT_MANAGE = 'shop.entitlement.manage';
export const FINANCE_PERMISSION_READ = 'wallet.read';
export const FINANCE_PERMISSION_TOPUP_RECORD = 'wallet.topup.record';
export const FINANCE_PERMISSION_WITHDRAWAL_PROCESS = 'wallet.withdrawal.process';
export const FINANCE_PERMISSION_WITHDRAWAL_CONFIRM = 'wallet.withdrawal.confirm';
export const FINANCE_PERMISSION_WITHDRAWAL_RECONCILE = 'wallet.withdrawal.reconcile';

export const PERMISSION_REPORT_READ = 'report.read';
export const PERMISSION_REPORT_EXPORT = 'report.export';
export const PERMISSION_AUDIT_READ = 'audit.read';

export const GRANTABLE_FINANCE_PERMISSIONS = [
  SHOP_PAYMENT_READ, SHOP_PAYMENT_RECORD, SHOP_ENTITLEMENT_MANAGE,
  FINANCE_PERMISSION_READ,
  FINANCE_PERMISSION_TOPUP_RECORD,
  FINANCE_PERMISSION_WITHDRAWAL_PROCESS,
  FINANCE_PERMISSION_WITHDRAWAL_CONFIRM,
  FINANCE_PERMISSION_WITHDRAWAL_RECONCILE,
] as const;

export const GRANTABLE_FUNCTION_PERMISSIONS = [PERMISSION_REPORT_READ, PERMISSION_REPORT_EXPORT, PERMISSION_AUDIT_READ,
  'compliance.read', 'compliance.manage', 'compliance.hr.read', 'compliance.finance.read', 'compliance.approve', 'compliance.rules.manage', 'compliance.documents.read', 'compliance.documents.write', 'compliance.export',
] as const;
export const GRANTABLE_PERMISSIONS = [...GRANTABLE_FINANCE_PERMISSIONS, ...GRANTABLE_FUNCTION_PERMISSIONS] as const;
export type GrantablePermissionKey = (typeof GRANTABLE_PERMISSIONS)[number];

export function isGrantablePermission(value: unknown): value is GrantablePermissionKey {
  return typeof value === 'string' && (GRANTABLE_PERMISSIONS as readonly string[]).includes(value);
}
export type FinancePermissionKey = (typeof GRANTABLE_FINANCE_PERMISSIONS)[number];

export const RESERVED_FINANCE_PERMISSIONS = ['wallet.adjustment.post', 'driver.bank.read'] as const;

export function isGrantableFinancePermission(value: unknown): value is FinancePermissionKey {
  return typeof value === 'string' && (GRANTABLE_FINANCE_PERMISSIONS as readonly string[]).includes(value);
}

export type FinanceGrantState = 'GRANTED' | 'REVOKED';
