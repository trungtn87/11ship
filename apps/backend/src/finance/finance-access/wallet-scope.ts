import { AdminApp } from '../../admin/admin-accounts/admin-account-read-repository';

export const WALLET_SCOPE_APP: AdminApp = 'DRIVER';

export function isWalletPermission(key: string): boolean {
  return key.startsWith('wallet.');
}

export function holdsWalletScope(rows: ReadonlyArray<{ readonly app: AdminApp; readonly canView: boolean }>): boolean {
  return rows.some((row) => row.app === WALLET_SCOPE_APP && row.canView);
}
