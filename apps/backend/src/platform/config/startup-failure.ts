import { safeErrorCode } from '../common/safe-error';
import { TestSmsStartupError } from '../../integrations/test-sms/test-sms-types';
import { StartupConfigError } from './startup-config-error';

export function describeStartupFailure(error: unknown): string {
  if (error instanceof StartupConfigError) {
    return error.message;
  }
  if (error instanceof TestSmsStartupError) {
    return `Startup failed (${error.code}).`;
  }
  return `Startup failed (${safeErrorCode(error)}).`;
}
