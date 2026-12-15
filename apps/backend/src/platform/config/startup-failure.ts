import { safeErrorCode } from '../common/safe-error';
import { TestSmsStartupError } from '../../integrations/test-sms/test-sms-types';
import { StartupConfigError } from './startup-config-error';
import { StartupDatabaseError } from './startup-database-error';

export function describeStartupFailure(error: unknown): string {
  if (error instanceof StartupConfigError || error instanceof StartupDatabaseError) {
    return error.message;
  }
  if (error instanceof TestSmsStartupError) {
    return `Startup failed (${error.code}).`;
  }
  return `Startup failed (${safeErrorCode(error)}).`;
}
