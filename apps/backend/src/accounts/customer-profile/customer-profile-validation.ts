import { BadRequestException } from '@nestjs/common';
import { exactObject } from '../auth/auth-validation';
import { normalizeFullName } from '../client-auth/client-auth-validation';

export interface CustomerProfileUpdateInput {
  readonly fullName: string;
  readonly expectedVersion: number;
}

function reject(): never {
  throw new BadRequestException();
}

export function parseCustomerProfileUpdateBody(body: unknown): CustomerProfileUpdateInput {
  const parsed = exactObject(body, ['full_name', 'expected_version']);
  const expectedVersion = parsed.expected_version;
  if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return reject();
  }
  return { fullName: normalizeFullName(parsed.full_name), expectedVersion };
}

export function rejectQuery(query: unknown): void {
  if (query === undefined) {
    return;
  }
  if (typeof query !== 'object' || query === null || Object.keys(query).length > 0) {
    reject();
  }
}

interface HeaderBag {
  readonly headers: Record<string, string | string[] | undefined>;
}

export function rejectBodyAndQuery(request: HeaderBag, query: unknown): void {
  rejectQuery(query);
  const length = request.headers['content-length'];
  if (request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0')) {
    reject();
  }
}
