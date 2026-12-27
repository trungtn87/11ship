import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { SettingState, SystemSettingsRepository } from './system-settings-repository';
import { OTP_PASSWORD_RESET_ENABLED, OTP_REGISTRATION_ENABLED, SystemSettingKey } from './system-settings-constants';

@Injectable()
export class SystemSettingsReader {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly repository: SystemSettingsRepository,
  ) {}

  isEnabled(key: SystemSettingKey): Promise<boolean> {
    return this.transactions.withTransaction((context) => this.repository.readOne(context, key));
  }

  isEnabledIn(context: TransactionContext, key: SystemSettingKey): Promise<boolean> {
    return this.repository.readOne(context, key);
  }

  async stateIn(context: TransactionContext, key: SystemSettingKey): Promise<SettingState> {
    const [state] = await this.repository.readAll(context, [key]);
    return state as SettingState;
  }

  sharedStateIn(context: TransactionContext, key: SystemSettingKey): Promise<SettingState> {
    return this.repository.readSharedState(context, key);
  }

  registrationOtpRequired(): Promise<boolean> {
    return this.isEnabled(OTP_REGISTRATION_ENABLED);
  }

  passwordResetOtpEnabled(): Promise<boolean> {
    return this.isEnabled(OTP_PASSWORD_RESET_ENABLED);
  }
}
