import { readdirSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { codeOf, sourcePath } from '../../platform/shared/source-scan.fixture';

// Structural facts of M04-B2.2b, proven on the code with comments removed.

const files = (): string[] =>
  readdirSync(sourcePath('admin/admin-topups'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => `admin/admin-topups/${name}`);

describe('M04-B2.2b admin top-up boundary', () => {
  it('exposes exactly the documented routes: receiving accounts (masked), list, read, confirm, reject, and the SePay evidence queue (list, dismiss)', () => {
    const controller = codeOf('admin/admin-topups/admin-topup.controller.ts');
    expect(controller).toContain("@Controller('admin/finance')");
    expect(controller).not.toMatch(/SessionAuthGuard|AuthPrincipal/);
    expect(controller.match(/@(Get|Put|Post|Patch|Delete)\([^)]*\)/g)).toEqual(["@Get('topup-receiving-accounts')", "@Get('topup-requests')", "@Get('topup-requests/:request_id')", "@Post('topup-requests/:request_id/confirm')", "@Get('sepay-inbox/needs-admin')", "@Post('sepay-inbox/:inbox_id/dismiss')", "@Post('topup-requests/:request_id/reject')"]);
  });

  it('issues no SQL and opens no transaction of its own: money is written by the wallet package inside the executor transaction', () => {
    for (const file of files()) {
      const code = codeOf(file);
      expect(code).not.toMatch(/\.query\(|DATABASE_POOL|from 'pg'|\bBEGIN\b|COMMIT|ROLLBACK|app\.\w+/);
    }
  });

  it('every write asks the finance right again under the locks and writes in the idempotency executor; confirm needs the record right', () => {
    const service = codeOf('admin/admin-topups/admin-topup-service.ts');
    expect(service).toContain('this.access.require(context, locked, permission, nowMs)');
    expect(service).toContain('FINANCE_PERMISSION_TOPUP_RECORD');
    expect(service).toContain('this.executor.execute');
    expect(service).not.toMatch(/activate|ACTIVE'|DRIVER_WALLET_PORT/);
  });

  it('never puts the bank account, the holder or the bank transaction code into the audit row or the event', () => {
    const service = codeOf('admin/admin-topups/admin-topup-service.ts');
    // The request audit row is the one with the request state in its metadata (the queue dismissal has its own, reason only).
    const at = service.indexOf('metadata: { state: row.state');
    expect(at).toBeGreaterThan(0);
    expect(service.slice(at, at + 60)).toContain('state: row.state');
    expect(service.slice(service.indexOf('payload: {'))).not.toMatch(/canonical|account_number|account_holder/);
    expect(service).not.toMatch(/metadata:[^}]*(canonical|accountNumber|accountHolder)/);
  });

  it('ADR-004 3.1 lock order: Shipper root, then wallet root, then the request source row (the receiving account is locked later, inside the posting)', () => {
    const service = codeOf('admin/admin-topups/admin-topup-service.ts');
    const order = ['this.drivers.lockById(context, found.driverId)', 'this.posting.lockWalletOf(', 'this.requests.lockById(context, requestId)'].map((needle) => service.indexOf(needle));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
