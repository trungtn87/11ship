import { Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../platform/config/app-config';
import { NotificationPushQueue } from './notification-push-queue';
import { NotificationRepository } from './notification-repository';
import { FcmPushProvider, PUSH_PROVIDER, UnconfiguredPushProvider } from './push-provider';

@Module({
  providers: [
    NotificationRepository,
    NotificationPushQueue,
    { provide: PUSH_PROVIDER, inject: [APP_CONFIG], useFactory: (config: AppConfig) => (config.push === undefined ? new UnconfiguredPushProvider() : new FcmPushProvider(config.push)) },
  ],
  exports: [NotificationRepository, NotificationPushQueue, PUSH_PROVIDER],
})
export class NotificationsReadModule {}
