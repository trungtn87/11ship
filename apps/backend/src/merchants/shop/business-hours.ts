import { AppError } from '../../platform/common/app-errors';

export const MINUTES_PER_DAY = 1440;
export const MINUTES_PER_WEEK = 10080;
export const MAX_INTERVALS_PER_WEEK = 28;

export interface BusinessInterval {
  readonly weekday: number;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly endDayOffset: number;
}

export type BusinessIntervalWire = {
  readonly weekday: number;
  readonly start_minute: number;
  readonly end_minute: number;
  readonly end_day_offset: number;
};

export function toWire(interval: BusinessInterval): BusinessIntervalWire {
  return {
    weekday: interval.weekday,
    start_minute: interval.startMinute,
    end_minute: interval.endMinute,
    end_day_offset: interval.endDayOffset,
  };
}

export function fromWire(wire: BusinessIntervalWire): BusinessInterval {
  return {
    weekday: wire.weekday,
    startMinute: wire.start_minute,
    endMinute: wire.end_minute,
    endDayOffset: wire.end_day_offset,
  };
}

function invalid(): never {
  throw new AppError('INVALID_BUSINESS_HOURS');
}

function inRange(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function assertValidInterval(interval: BusinessInterval): void {
  if (
    !inRange(interval.weekday, 1, 7) ||
    !inRange(interval.startMinute, 0, MINUTES_PER_DAY - 1) ||
    !inRange(interval.endMinute, 0, MINUTES_PER_DAY) ||
    !inRange(interval.endDayOffset, 0, 1)
  ) {
    invalid();
  }
  if (interval.endDayOffset === 0) {
    if (interval.endMinute <= interval.startMinute) {
      invalid();
    }
    return;
  }
  if (interval.endMinute > interval.startMinute || interval.endMinute >= MINUTES_PER_DAY) {
    invalid();
  }
}

export function durationMinutes(interval: BusinessInterval): number {
  return interval.endDayOffset * MINUTES_PER_DAY + interval.endMinute - interval.startMinute;
}

export function normalizeInterval(interval: BusinessInterval): BusinessInterval {
  assertValidInterval(interval);
  if (interval.endDayOffset === 1 && interval.startMinute === 0 && interval.endMinute === 0) {
    return { weekday: interval.weekday, startMinute: 0, endMinute: MINUTES_PER_DAY, endDayOffset: 0 };
  }
  return {
    weekday: interval.weekday,
    startMinute: interval.startMinute,
    endMinute: interval.endMinute,
    endDayOffset: interval.endDayOffset,
  };
}

export function compareIntervals(a: BusinessInterval, b: BusinessInterval): number {
  return (
    a.weekday - b.weekday ||
    a.startMinute - b.startMinute ||
    a.endMinute - b.endMinute ||
    a.endDayOffset - b.endDayOffset
  );
}

interface Segment {
  readonly start: number;
  readonly end: number;
}

function weekSegments(interval: BusinessInterval): Segment[] {
  const start = (interval.weekday - 1) * MINUTES_PER_DAY + interval.startMinute;
  const end = start + durationMinutes(interval);
  if (end <= MINUTES_PER_WEEK) {
    return [{ start, end }];
  }
  return [
    { start, end: MINUTES_PER_WEEK },
    { start: 0, end: end - MINUTES_PER_WEEK },
  ];
}

export function canonicalizeBusinessHours(input: readonly BusinessInterval[]): BusinessInterval[] {
  if (input.length > MAX_INTERVALS_PER_WEEK) {
    invalid();
  }
  const normalized = input.map(normalizeInterval).sort(compareIntervals);
  const segments = normalized.flatMap(weekSegments).sort((a, b) => a.start - b.start || a.end - b.end);
  let previousEnd = 0;
  for (const segment of segments) {
    if (segment.start < previousEnd) {
      invalid();
    }
    previousEnd = segment.end;
  }
  return normalized;
}

export const VIETNAM_UTC_OFFSET_MS = 7 * 3_600_000;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;
const MS_PER_WEEK = MINUTES_PER_WEEK * MS_PER_MINUTE;
const EPOCH_DAY_INDEX = 3;

export function weekMillisecondAt(instantEpochMs: number): number {
  const local = instantEpochMs + VIETNAM_UTC_OFFSET_MS;
  const day = Math.floor(local / MS_PER_DAY);
  const dayIndex = (((day + EPOCH_DAY_INDEX) % 7) + 7) % 7;
  return dayIndex * MS_PER_DAY + (local - day * MS_PER_DAY);
}

export function isOpenAtWeekMillisecond(intervals: readonly BusinessInterval[], weekMs: number): boolean {
  return intervals.some((interval) => {
    const open = ((interval.weekday - 1) * MINUTES_PER_DAY + interval.startMinute) * MS_PER_MINUTE;
    const close = ((interval.weekday - 1 + interval.endDayOffset) * MINUTES_PER_DAY + interval.endMinute) * MS_PER_MINUTE;
    return (weekMs >= open && weekMs < close) || (weekMs + MS_PER_WEEK >= open && weekMs + MS_PER_WEEK < close);
  });
}

export function isOpenAt(intervals: readonly BusinessInterval[], instantEpochMs: number): boolean {
  return isOpenAtWeekMillisecond(intervals, weekMillisecondAt(instantEpochMs));
}
