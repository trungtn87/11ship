import { readdirSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { codeOf, sourcePath } from '../../platform/shared/source-scan.fixture';

// Structural facts of M04-A1, proven on the code with comments removed.

function walletFiles(): string[] {
  return readdirSync(sourcePath('finance/wallet'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.fixture.ts'))
    .map((name) => `finance/wallet/${name}`);
}

function walletCode(): string {
  return walletFiles()
    .map((file) => codeOf(file))
    .join('\n');
}

function productionFiles(): string[] {
  return readdirSync(sourcePath('.'), { recursive: true, encoding: 'utf8' })
    .map((name) => name.replace(/\\/g, '/'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.fixture.ts'));
}

describe('M04-A1 wallet core boundary', () => {
  it('exposes no endpoint: no controller, no route decorator, and the application module does not import it yet', () => {
    expect(walletCode()).not.toMatch(/@Controller|@Get\(|@Post\(|@Put\(|@Patch\(|@Delete\(|@UseGuards/);
    expect(codeOf('app.module.ts').replaceAll("from './finance/wallet/", "from './wallet/")).not.toMatch(/\bWalletModule\b|from '\.\/wallet\//);
  });

  it('moves money only as a TOPUP posting or a COMMISSION capture: one literal ledger INSERT each, the wallet UPDATE only in the two money services, no DELETE or TRUNCATE, a single INSERT of a literal-zero wallet', () => {
    const code = walletCode();
    // M04-B2.2b: the UPDATEs are the conditional request change, the SYSTEM receiving switch and the balance move of the TOPUP posting.
    // M04 step 2b (Owner 2026-11-20): the request report is one more conditional UPDATE of the request row (reported_at only, state unchanged).
    // Owner 2026-11-27: a request never reported within 24 hours is ended by the system (one more conditional PENDING -> CANCELLED UPDATE; no money moves).
    // M07: the commission hold changes the hold row (resolve once) and the wallet (held on reserve, held and balance on capture, held on release).
    expect([...(code.match(/\bUPDATE\s+app\.\w+/gi) ?? [])].sort()).toEqual([
      'UPDATE app.driver_wallets',
      'UPDATE app.driver_wallets',
      'UPDATE app.driver_wallets',
      'UPDATE app.shipper_promo_buckets',
      'UPDATE app.system_owned_bank_accounts',
      'UPDATE app.wallet_fee_parameters',
      'UPDATE app.wallet_holds',
      'UPDATE app.wallet_holds',
      'UPDATE app.wallet_topup_requests',
      'UPDATE app.wallet_topup_requests',
      'UPDATE app.wallet_topup_requests',
      'UPDATE app.wallet_topup_requests',
      ...Array<string>(6).fill('UPDATE app.wallet_withdrawals'),
    ]);
    for (const file of walletFiles().filter((name) => name !== 'finance/wallet/topup-settlement-repository.ts' && name !== 'finance/wallet/commission-hold-service.ts' && name !== 'finance/wallet/wallet-adjustment-repository.ts' && name !== 'finance/wallet/withdrawal-money-service.ts')) {
      expect(codeOf(file)).not.toMatch(/UPDATE\s+app\.(driver_wallets|wallet_holds)|INSERT\s+INTO\s+app\.(wallet_ledger_entries|wallet_holds)/i);
    }
    expect(codeOf('finance/wallet/topup-settlement-repository.ts')).toContain('UPDATE app.driver_wallets');
    expect(code).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(code).not.toMatch(/\bTRUNCATE\b/i);
    // M04 adjustments: a third literal ledger INSERT, in the adjustment repository only, and only for the two adjustment kinds with their own record.
    expect(code.match(/INSERT\s+INTO\s+app\.wallet_ledger_entries/gi)).toHaveLength(4);
    expect(codeOf('finance/wallet/wallet-adjustment-repository.ts')).toMatch(/INSERT INTO app\.wallet_ledger_entries[^`]*adjustment_id\)/);
    expect(codeOf('finance/wallet/wallet-adjustment-service.ts')).toMatch(/'ADJUSTMENT_CREDIT' : 'ADJUSTMENT_DEBIT'/);
    expect(codeOf('finance/wallet/topup-settlement-repository.ts')).toMatch(/INSERT INTO app\.wallet_ledger_entries[^`]*VALUES \(\$1::uuid, \$2::uuid, \$3::bigint, 'TOPUP'/);
    expect(codeOf('finance/wallet/commission-hold-service.ts')).toMatch(/INSERT INTO app\.wallet_ledger_entries[^`]*'COMMISSION_DEBIT'/);
    expect(code.match(/INSERT INTO app\.driver_wallets\b/g) ?? []).toHaveLength(1);
    const insert = code.slice(code.indexOf('INSERT INTO app.driver_wallets'), code.indexOf('ON CONFLICT (driver_id) DO NOTHING'));
    expect(insert).toContain('SELECT $1::uuid, $2::uuid, 0, 0, 1, clock.t, clock.t');
    expect(insert.match(/\$\d+/g)).toEqual(['$1', '$2']);
  });

  it('holds are written only by the commission service (M07, COMMISSION only) and the withdrawal money service (M04-C, WITHDRAWAL only): no delete, no free "set held" helper', () => {
    const code = walletCode();
    expect(code).toMatch(/FROM app\.wallet_holds/);
    expect(code).not.toMatch(/DELETE\s+FROM\s+app\.wallet_holds/i);
    expect(code).not.toMatch(/\b(setHeld|postMoney|placeHold|addHold|createHold)\b/);
    expect(codeOf('finance/wallet/wallet-service.ts')).not.toMatch(/held_vnd\s*=|balance_vnd\s*=/);
    expect(codeOf('finance/wallet/wallet-repository.ts')).not.toMatch(/held_vnd\s*=|balance_vnd\s*=/);
    expect(codeOf('finance/wallet/commission-hold-service.ts')).not.toMatch(/WITHDRAWAL/);
  });

  it('M04-B2.2b / M07: the only inserts are the wallet, the request, an INACTIVE system account, the bank record, the topup, the ledger rows (TOPUP, COMMISSION_DEBIT, the two adjustment kinds), the adjustment record and the commission hold; no receiving switch to true by literal', () => {
    const code = walletCode();
    expect([...(code.match(/INSERT\s+INTO\s+app\.\w+/gi) ?? [])].sort()).toEqual([
      'INSERT INTO app.driver_promo_usages',
      'INSERT INTO app.driver_wallets',
      'INSERT INTO app.shipper_promo_buckets',
      'INSERT INTO app.shipper_promo_refunds',
      'INSERT INTO app.system_owned_bank_accounts',
      'INSERT INTO app.wallet_adjustments',
      'INSERT INTO app.wallet_bank_transactions',
      'INSERT INTO app.wallet_bank_transactions',
      'INSERT INTO app.wallet_commission_policies',
      'INSERT INTO app.wallet_fee_parameter_changes',
      'INSERT INTO app.wallet_holds',
      'INSERT INTO app.wallet_holds',
      'INSERT INTO app.wallet_ledger_entries',
      'INSERT INTO app.wallet_ledger_entries',
      'INSERT INTO app.wallet_ledger_entries',
      'INSERT INTO app.wallet_ledger_entries',
      'INSERT INTO app.wallet_topup_requests',
      'INSERT INTO app.wallet_topups',
      'INSERT INTO app.wallet_withdrawal_events',
      'INSERT INTO app.wallet_withdrawals',
    ]);
    // A receiving account is only ever inserted NOT receiving (the literal false); the switch takes its value from the SYSTEM command, never a literal true.
    expect(code).toContain('SELECT $1::uuid, $2, $3, $4, false, 1, clock.t, clock.t');
    expect(code).not.toMatch(/can_receive\s*=\s*true/i);
    expect(code).not.toMatch(/(UPDATE|DELETE\s+FROM)\s+app\.(wallet_topups|wallet_bank_transactions|wallet_ledger_entries|wallet_adjustments)/i);
    // The bank record and the topup are written only by the settlement repository.
    for (const file of walletFiles().filter((name) => name !== 'finance/wallet/topup-settlement-repository.ts' && name !== 'finance/wallet/withdrawal-repository.ts')) {
      expect(codeOf(file)).not.toMatch(/INSERT\s+INTO\s+app\.(wallet_topups|wallet_bank_transactions)/i);
    }
    // Outside the wallet package nothing issues SQL on these tables, and the topup modules issue no SQL at all.
    const outside = productionFiles().filter((name) => !name.startsWith('finance/wallet/') && /app\.(system_owned_bank_accounts|wallet_topup_requests|wallet_bank_transactions|wallet_topups)\b/.test(codeOf(name)));
    expect(outside).toEqual([]);
  });

  it('has no withdrawal or adjustment command; reserve / capture / release exist only in the commission service (M07)', () => {
    expect(walletCode()).not.toMatch(/\b(requestWithdraw|postAdjustment|chargeCommission|debitWallet|creditWallet)\b/);
    for (const file of walletFiles().filter((name) => name !== 'finance/wallet/commission-hold-service.ts')) {
      expect(codeOf(file)).not.toMatch(/\b(reserveCommission|captureCommission|releaseCommission)\b/);
    }
  });

  it('is a participant: it opens no transaction, holds no pool and calls no network', () => {
    expect(walletCode()).not.toMatch(/DATABASE_POOL|from 'pg'|new Pool|\.connect\(|BEGIN|COMMIT|ROLLBACK|TransactionManager|withTransaction|fetch\(|from 'node:https?'/);
  });

  it('never turns an amount into a JavaScript number: bigint in, bigint out', () => {
    const code = walletCode();
    expect(code).not.toMatch(/\bparseInt\(|\bparseFloat\(|Number\(\s*(row|raw)\.(balance|held)/);
    expect(code).toContain('BigInt(');
  });

  it('only the wallet package issues SQL against the wallet tables, and M03 does not import it (the dependency runs one way)', () => {
    const outside = productionFiles()
      .filter((name) => !name.startsWith('finance/wallet/'))
      .filter((name) => /app\.(driver_wallets|wallet_\w+)\b/.test(codeOf(name)));
    expect(outside).toEqual([]);
    const driverImports = productionFiles()
      .filter((name) => name.startsWith('orders-delivery/driver/'))
      .filter((name) => /from '\.\.\/\.\.\/wallet\//.test(codeOf(name).replaceAll("from '../../finance/wallet/", "from '../../wallet/")));
    expect(driverImports).toEqual([]);
  });

  it('reaches the driver only through the Driver module repository lock, never through its own SQL on app.drivers', () => {
    expect(walletCode()).not.toMatch(/app\.drivers\b/);
    expect(codeOf('finance/wallet/wallet-service.ts')).toContain('lockById');
  });

  it('M04-C: the M03 wallet port is a delegate that fails closed until the wallet binds itself (the Driver module imports nothing of the wallet)', () => {
    expect(codeOf('orders-delivery/driver/driver.module.ts')).toMatch(/provide: DRIVER_WALLET_PORT, useExisting: DelegatingDriverWalletPort/);
    expect(codeOf('orders-delivery/driver/driver-wallet-port.ts')).toMatch(/#target: DriverWalletPort = new NotIntegratedDriverWalletPort\(\)/);
    expect(codeOf('finance/wallet/wallet.module.ts')).toContain('this.port.bind(this.wallet)');
    // The only wallet file that answers the port is the one adapter; no other file names it.
    expect(walletFiles().filter((name) => /DRIVER_WALLET_PORT|readinessForOrders|settlementForClosure/.test(codeOf(name)))).toEqual(['finance/wallet/wallet-driver-port.ts']);
  });
});
