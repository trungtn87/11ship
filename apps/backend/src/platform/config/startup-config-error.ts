import { formatInvalidConfigMessage } from './app-config';

export class StartupConfigError extends Error {
  readonly invalid: readonly string[];

  constructor(invalid: readonly string[]) {
    super(formatInvalidConfigMessage(invalid));
    this.name = 'StartupConfigError';
    this.invalid = [...invalid];
  }
}
