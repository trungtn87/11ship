import { HttpException } from '@nestjs/common';
import {
  ActivationStateError,
  AdminAuthRateLimitError,
  DeviceRateLimitedError,
  EinvoiceNotReadyError,
  InvoiceBuyerInvalidError,
  APP_ERROR_DEFINITIONS,
  AppError,
  isAppErrorCode,
  OtpRefusalError,
  TechnicalError,
} from '../common/app-errors';
import { PublicRateLimitedError } from './public-rate-limited-error';

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    request_id: string;
    details: Record<string, unknown>;
  };
}

export interface ClassifiedError {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
  details?: Readonly<Record<string, unknown>>;
}

const KNOWN: Readonly<Record<number, { code: string; message: string }>> = {
  400: { code: 'BAD_REQUEST', message: 'Bad request' },
  401: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
  403: { code: 'FORBIDDEN', message: 'Forbidden' },
  404: { code: 'NOT_FOUND', message: 'Not found' },
  409: { code: 'CONFLICT', message: 'Conflict' },
  422: { code: 'UNPROCESSABLE_ENTITY', message: 'Unprocessable entity' },
  429: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests' },
  503: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' },
};

const INTERNAL: ClassifiedError = {
  status: 500,
  code: 'INTERNAL_ERROR',
  message: 'Internal server error',
};

function httpStatusOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }
  if (typeof exception === 'object' && exception !== null) {
    const { status, statusCode } = exception as { status?: unknown; statusCode?: unknown };
    for (const candidate of [status, statusCode]) {
      if (
        typeof candidate === 'number' &&
        Number.isInteger(candidate) &&
        candidate >= 400 &&
        candidate < 500
      ) {
        return candidate;
      }
    }
  }
  return undefined;
}

export function classifyException(exception: unknown): ClassifiedError {
  if (exception instanceof AdminAuthRateLimitError) {
    const definition = APP_ERROR_DEFINITIONS.ADMIN_AUTH_RATE_LIMITED;
    return {
      status: definition.status,
      code: 'ADMIN_AUTH_RATE_LIMITED',
      message: definition.message,
      retryAfterSeconds: exception.retryAfterSeconds,
    };
  }
  if (exception instanceof DeviceRateLimitedError) {
    const definition = APP_ERROR_DEFINITIONS.DEVICE_RATE_LIMITED;
    return { status: definition.status, code: 'DEVICE_RATE_LIMITED', message: definition.message, retryAfterSeconds: exception.retryAfterSeconds };
  }
  if (exception instanceof PublicRateLimitedError) {
    const known = KNOWN[429];
    if (known !== undefined) {
      return { status: 429, code: known.code, message: known.message, retryAfterSeconds: exception.retryAfterSeconds };
    }
  }
  if (exception instanceof EinvoiceNotReadyError) {
    const definition = APP_ERROR_DEFINITIONS.EINVOICE_NOT_READY;
    return { status: definition.status, code: 'EINVOICE_NOT_READY', message: definition.message, details: exception.details };
  }
  if (exception instanceof InvoiceBuyerInvalidError) {
    const definition = APP_ERROR_DEFINITIONS.INVOICE_BUYER_INVALID;
    return { status: definition.status, code: 'INVOICE_BUYER_INVALID', message: definition.message, details: exception.details };
  }
  if (exception instanceof ActivationStateError) {
    const definition = APP_ERROR_DEFINITIONS.ADMIN_ACTIVATION_STEP_INVALID;
    return { status: definition.status, code: 'ADMIN_ACTIVATION_STEP_INVALID', message: definition.message, details: exception.details };
  }
  if (exception instanceof OtpRefusalError && isAppErrorCode(exception.code)) {
    const definition = APP_ERROR_DEFINITIONS[exception.code];
    return {
      status: definition.status,
      code: exception.code,
      message: definition.message,
      details: exception.details,
      ...(exception.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: exception.retryAfterSeconds }),
    };
  }
  if (exception instanceof AppError && isAppErrorCode(exception.code)) {
    const definition = APP_ERROR_DEFINITIONS[exception.code];
    return { status: definition.status, code: exception.code, message: definition.message };
  }
  if (exception instanceof TechnicalError && exception.kind === 'unavailable') {
    const known = KNOWN[503];
    if (known !== undefined) {
      return { status: 503, code: known.code, message: known.message };
    }
  }
  if (exception instanceof TechnicalError) {
    return INTERNAL;
  }

  const status = httpStatusOf(exception);
  if (status === undefined) {
    return INTERNAL;
  }
  const known = KNOWN[status];
  if (known !== undefined) {
    return { status, code: known.code, message: known.message };
  }
  if (status >= 400 && status < 500) {
    return { status, code: 'CLIENT_ERROR', message: 'Client error' };
  }
  return INTERNAL;
}

export function buildErrorBody(classified: ClassifiedError, requestId: string): ErrorBody {
  return {
    error: {
      code: classified.code,
      message: classified.message,
      request_id: requestId,
      details: classified.details === undefined ? {} : { ...classified.details },
    },
  };
}
