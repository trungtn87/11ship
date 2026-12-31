import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DAY_MS, startOfVietnamDay, vietnamDay } from '../admin-m12/vietnam-time';

export const DAILY_ACTIVE_DAYS = 7;

interface Row {
  readonly day: string;
  readonly role: string | null;
  readonly users: string;
}

function toCount(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new TechnicalError('internal', 'Aggregate exceeds safe integer');
  }
  return n;
}

export function dailyActiveDays(nowMs: number): string[] {
  const today = startOfVietnamDay(nowMs);
  const days: string[] = [];
  for (let back = DAILY_ACTIVE_DAYS - 1; back >= 0; back -= 1) {
    days.push(vietnamDay(today - back * DAY_MS));
  }
  return days;
}

@Injectable()
export class DailyActiveReader {
  async summary(context: TransactionContext, nowMs: number): Promise<JsonObject> {
    const days = dailyActiveDays(nowMs);
    const result = await context.query<Row>(
      `SELECT day::text AS day, role, count(DISTINCT user_id)::text AS users
         FROM app.daily_active_users
        WHERE day BETWEEN $1::date AND $2::date
        GROUP BY GROUPING SETS ((day, role), (day))`,
      [days[0], days[days.length - 1]],
    );
    const since = await context.query<{ first_day: string | null }>('SELECT min(day)::text AS first_day FROM app.daily_active_users');
    const byDay = new Map<string, { customer: number; shop: number; driver: number; total: number }>();
    for (const day of days) {
      byDay.set(day, { customer: 0, shop: 0, driver: 0, total: 0 });
    }
    for (const row of result.rows) {
      const entry = byDay.get(row.day);
      if (entry === undefined) {
        continue;
      }
      const users = toCount(row.users);
      if (row.role === null) entry.total = users;
      else if (row.role === 'CUSTOMER') entry.customer = users;
      else if (row.role === 'SHOP') entry.shop = users;
      else if (row.role === 'DRIVER') entry.driver = users;
    }
    return {
      since_day: since.rows[0]?.first_day ?? null,
      today: days[days.length - 1] as string,
      days: days.map((day) => ({ day, ...(byDay.get(day) as { customer: number; shop: number; driver: number; total: number }) })),
    };
  }
}
