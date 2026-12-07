import { parseReason } from '../../admin/admin-access/admin-access-validation';
import { AppError } from '../../platform/common/app-errors';
import { FEE_ANSWER_MINUTES_MAX, FEE_ANSWER_MINUTES_MIN } from './fee-answer-parameter';

export interface OrderParametersBody {
  readonly expectedVersion: number;
  readonly feeAnswerMinutes: number;
  readonly reason: string | null;
}

const invalid = (): never => {
  throw new AppError('ADMIN_INPUT_INVALID');
};

export function parseOrderParametersBody(body: unknown): OrderParametersBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return invalid();
  }
  const source = body as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!['expected_version', 'fee_answer_minutes', 'reason'].includes(key)) {
      return invalid();
    }
  }
  const version = source.expected_version;
  const minutes = source.fee_answer_minutes;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    return invalid();
  }
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes < FEE_ANSWER_MINUTES_MIN || minutes > FEE_ANSWER_MINUTES_MAX) {
    return invalid();
  }
  return { expectedVersion: version, feeAnswerMinutes: minutes, reason: Object.hasOwn(source, 'reason') ? parseReason(source.reason) : null };
}
