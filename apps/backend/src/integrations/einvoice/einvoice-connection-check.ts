import { Inject, Injectable } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { EinvoiceAccountSource } from './einvoice-account';
import { EINVOICE_CLIENT, EinvoiceClient } from './einvoice-client';
import { EinvoiceEnvironment, readEinvoiceConfig } from './einvoice-config';
import { vietnamDateTime } from './einvoice-payload';
import { chooseSeries } from './einvoice-series';

export interface EinvoiceCheckReport {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly environment: EinvoiceEnvironment | null;
  readonly accountActive: boolean | null;
  readonly taxApprovedDate: string | null;
  readonly invoiceSeries: string | null;
  readonly quotaRemaining: number | null;
}

const EMPTY: EinvoiceCheckReport = { ok: false, reason: null, environment: null, accountActive: null, taxApprovedDate: null, invoiceSeries: null, quotaRemaining: null };

@Injectable()
export class EinvoiceConnectionCheck {
  constructor(
    private readonly accounts: EinvoiceAccountSource,
    @Inject(EINVOICE_CLIENT) private readonly client: EinvoiceClient,
  ) {}

  async check(env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now()): Promise<EinvoiceCheckReport> {
    const settings = readEinvoiceConfig(env);
    if (settings.kind === 'MISCONFIGURED') {
      return { ...EMPTY, reason: `NOT_CONFIGURED_${settings.reason}` };
    }
    const { config } = settings;
    let report: EinvoiceCheckReport = { ...EMPTY, environment: config.environment };
    const account = await this.accounts.read(config, nowMs, true).catch((error: unknown) => ({ kind: 'UNKNOWN' as const, code: safeErrorCode(error) }));
    if (account.kind !== 'OK') {
      return { ...report, reason: `SEPAY_${account.code}`.slice(0, 64) };
    }
    const today = vietnamDateTime(nowMs).slice(0, 10);
    const approved = account.account.taxApprovedDate;
    const choice = chooseSeries(account.account.templates, config.templateCode, nowMs);
    report = { ...report, accountActive: account.account.active, taxApprovedDate: approved, invoiceSeries: choice.kind === 'OK' ? choice.series : null };
    if (!account.account.active) {
      return { ...report, reason: 'ACCOUNT_INACTIVE' };
    }
    if (approved === null ? config.environment === 'PRODUCTION' : today < approved) {
      return { ...report, reason: approved === null ? 'TAX_APPROVAL_UNKNOWN' : 'TAX_APPROVAL_PENDING' };
    }
    if (choice.kind !== 'OK') {
      return { ...report, reason: choice.kind };
    }
    const usage = await this.client.usage(config).catch((error: unknown) => ({ kind: 'UNKNOWN' as const, code: safeErrorCode(error) }));
    if (usage.kind !== 'OK') {
      return { ...report, reason: `SEPAY_${usage.code}`.slice(0, 64) };
    }
    report = { ...report, quotaRemaining: usage.quotaRemaining };
    return usage.quotaRemaining > 0 ? { ...report, ok: true } : { ...report, reason: 'QUOTA_EXHAUSTED' };
  }
}
