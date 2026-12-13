import { TechnicalError } from '../../platform/common/app-errors';

export const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

export const ms = (column: string, alias: string): string => `(extract(epoch FROM ${column}) * 1000)::bigint::text AS ${alias}`;

export function num(raw: unknown): number {
  const value = typeof raw === 'string' && /^-?[0-9]{1,16}$/.test(raw) ? Number(raw) : typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return value;
}

export const numOrNull = (raw: unknown): number | null => (raw === null || raw === undefined ? null : num(raw));

export const fromMs = (placeholder: string): string => `to_timestamp(${placeholder}::double precision / 1000.0)`;

export function jsonOf(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export function likePattern(fragment: string): string {
  return `%${fragment.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
