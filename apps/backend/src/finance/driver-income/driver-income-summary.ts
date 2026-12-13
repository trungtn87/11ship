import { safeJsonNumber } from '../driver-wallet/driver-wallet-validation';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { IncomeDayRow, IncomeTotalsRow, INCOME_TIME_ZONE } from '../wallet/wallet-income-repository';
import { IncomePeriod } from './driver-income-validation';

export interface IncomeFigures {
  readonly completedCount: number;
  readonly feeVnd: number;
  readonly platformCommissionVnd: number;
  readonly netEstimatedVnd: number;
  readonly netIsProvisional: boolean;
}

export function averageFee(feeVnd: bigint, count: bigint): bigint | null {
  if (count === 0n) {
    return null;
  }
  return (2n * feeVnd + count) / (2n * count);
}

function figuresOf(totals: IncomeTotalsRow): IncomeFigures {
  return {
    completedCount: safeJsonNumber(totals.completedCount),
    feeVnd: safeJsonNumber(totals.feeVnd),
    platformCommissionVnd: safeJsonNumber(totals.commissionVnd),
    netEstimatedVnd: safeJsonNumber(totals.feeVnd + totals.commissionVnd),
    netIsProvisional: totals.provisionalCount > 0n || totals.mismatchCount > 0n,
  };
}

function jsonOf(figures: IncomeFigures): JsonObject {
  return {
    completed_count: figures.completedCount,
    fee_vnd: figures.feeVnd,
    platform_commission_vnd: figures.platformCommissionVnd,
    net_estimated_vnd: figures.netEstimatedVnd,
    net_is_provisional: figures.netIsProvisional,
  };
}

export function buildIncomeSummary(
  period: IncomePeriod,
  totals: IncomeTotalsRow,
  days: readonly IncomeDayRow[],
  extra: { readonly driverStatus: string; readonly limitedAccess: boolean },
): JsonObject {
  const average = averageFee(totals.feeVnd, totals.completedCount);
  return {
    period: { from: period.from, to: period.to, days: period.days, timezone: INCOME_TIME_ZONE },
    summary: {
      ...jsonOf(figuresOf(totals)),
      average_fee_vnd: average === null ? null : safeJsonNumber(average),
    },
    daily: days.map((day) => ({ date: day.day, ...jsonOf(figuresOf(day)) })),
    driver_status: extra.driverStatus,
    limited_access: extra.limitedAccess,
  };
}
