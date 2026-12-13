import { TechnicalError } from '../../platform/common/app-errors';

export function epochMs(expression: string): string {
  return `floor(extract(epoch FROM ${expression}) * 1000)::bigint`;
}

export function toSafeInteger(raw: unknown): number {
  const value = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return value;
}

export const CLOCK_CTE = "SELECT date_trunc('milliseconds', clock_timestamp()) AS t";
