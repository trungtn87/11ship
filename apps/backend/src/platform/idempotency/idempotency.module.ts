import { Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { StartupConfigError } from '../config/startup-config-error';
import { Keyring } from '../crypto/keyring';
import { TransactionManager } from '../transaction/transaction-manager';
import { TransactionModule } from '../transaction/transaction.module';
import { IdempotencyCleanup } from './idempotency-cleanup';
import { IdempotencyCleanupRuntime } from './idempotency-cleanup-runtime';
import { IdempotencyExecutor } from './idempotency-executor';

export function requireKeyring(config: AppConfig): Keyring {
  if (config.crypto === undefined) {
    throw new StartupConfigError(['CRYPTO_KEYRING', 'CRYPTO_ACTIVE_KEY_ID']);
  }
  return config.crypto;
}

@Module({
  imports: [TransactionModule],
  providers: [
    {
      provide: IdempotencyExecutor,
      inject: [TransactionManager, APP_CONFIG],
      useFactory: (manager: TransactionManager, config: AppConfig) =>
        new IdempotencyExecutor(manager, requireKeyring(config), config.idempotency),
    },
    {
      provide: IdempotencyCleanup,
      inject: [TransactionManager],
      useFactory: (manager: TransactionManager) => new IdempotencyCleanup(manager),
    },
    IdempotencyCleanupRuntime,
  ],
  exports: [IdempotencyExecutor, IdempotencyCleanup],
})
export class IdempotencyModule {}
