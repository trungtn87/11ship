import { AppError } from '../common/app-errors';

const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export function parseIdempotencyKey(header: string | readonly string[] | undefined | null): string {
  if (header === undefined || header === null) {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  }

  let value: unknown;
  if (typeof header === 'string') {
    value = header;
  } else if (header.length === 0) {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  } else if (header.length === 1) {
    value = header[0];
  } else {
    throw new AppError('INVALID_IDEMPOTENCY_KEY');
  }

  if (typeof value !== 'string' || !UUID_SHAPE.test(value)) {
    throw new AppError('INVALID_IDEMPOTENCY_KEY');
  }
  const normalized = value.toLowerCase();
  if (normalized === NIL_UUID) {
    throw new AppError('INVALID_IDEMPOTENCY_KEY');
  }
  return normalized;
}
