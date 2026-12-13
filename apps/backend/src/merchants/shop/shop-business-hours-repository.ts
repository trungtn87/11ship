import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { BusinessInterval } from './business-hours';

@Injectable()
export class ShopBusinessHoursRepository {
  async replaceAll(
    context: TransactionContext,
    shopId: string,
    intervals: readonly BusinessInterval[],
  ): Promise<void> {
    await context.query('DELETE FROM app.shop_business_hours WHERE shop_id = $1::uuid', [shopId]);
    if (intervals.length === 0) {
      return;
    }
    const result = await context.query(
      `INSERT INTO app.shop_business_hours (shop_id, weekday, start_minute, end_minute, end_day_offset)
       SELECT $1::uuid, v.weekday, v.start_minute, v.end_minute, v.end_day_offset
         FROM unnest($2::smallint[], $3::smallint[], $4::smallint[], $5::smallint[])
              AS v(weekday, start_minute, end_minute, end_day_offset)`,
      [
        shopId,
        intervals.map((interval) => interval.weekday),
        intervals.map((interval) => interval.startMinute),
        intervals.map((interval) => interval.endMinute),
        intervals.map((interval) => interval.endDayOffset),
      ],
    );
    if (result.rowCount !== intervals.length) {
      throw new TechnicalError('internal', 'Business hours were not written');
    }
  }
}
