import { marketStorageReady } from '../../platform/database/market-storage';
import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NotificationRepository } from '../../notifications/notification-repository';
import { NotificationPushQueue } from '../../notifications/notification-push-queue';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { JsonLogger } from '../../platform/logging/json-logger';
import { TransactionContext as Tx } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

const messages: Record<string, string> = {
  pending: 'Đơn Chợ sắp hết giờ xác nhận. Vui lòng kiểm tra hàng.',
  confirmed: 'Đơn Chợ sắp hết giờ gọi shipper.',
  reprice: 'Đơn Chợ cần bạn xác nhận lại phí giao.',
  expired: 'Đơn Chợ đã hết giờ xử lý. Hàng không còn được giữ.',
  retry: 'Đã dừng tìm tài xế. Người bán có 5 phút để tìm lại.',
  incident: 'Chuyến giao hàng Chợ có sự cố. Vui lòng kiểm tra đơn.',
  cancelled: 'Chuyến giao đã dừng và đơn Chợ đã đóng.',
  completed: 'Tài xế đã giao đơn Chợ thành công.',
};

@Injectable()
export class MarketAlerts implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(
    private readonly transactions: TransactionManager,
    private readonly notifications: NotificationRepository,
    private readonly pushes: NotificationPushQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {}

  onApplicationBootstrap() {
    if (this.config.appEnv === 'test') return;
    this.timer = setInterval(() => void this.tick(), 30000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.sweep();
    } catch (error) {
      this.logger.log('error', 'market_alerts_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.running = false;
    }
  }

  async sweep() {
    return this.transactions.withTransaction(async (tx) => {
      if (!(await marketStorageReady(tx))) return;
      const result = await tx.query<{ id: string; buyer: string; seller: string; version: number; stage: string }>(
        `SELECT o.id,o.buyer,o.seller,o.version,s.stage
        FROM app.market_orders o JOIN app.market_order_state s ON s.id=o.id
        WHERE o.state<>'cancelled' AND (o.alerted_stage IS NULL OR o.alerted_stage IN ('pending','confirmed','reprice','retry'))
          AND (o.state='dispatched' OR o.deadline<=clock_timestamp()+interval '2 minutes')
          AND s.stage IN ('pending','confirmed','reprice','expired','retry','incident','cancelled','completed')
          AND o.alerted_stage IS DISTINCT FROM s.stage
        ORDER BY o.deadline LIMIT 30 FOR UPDATE OF o SKIP LOCKED`,
      );
      for (const row of result.rows) {
        const body = messages[row.stage]!;
        if (!['pending', 'confirmed', 'completed', 'incident', 'cancelled'].includes(row.stage))
          await this.notify(tx, row.buyer, 'buy', row.id, row.version, body, ':' + row.stage);
        if (row.stage !== 'reprice') await this.notify(tx, row.seller, 'sell', row.id, row.version, body, ':' + row.stage);
        await tx.query('UPDATE app.market_orders SET alerted_stage=$2 WHERE id=$1', [row.id, row.stage]);
      }
    });
  }

  async notify(tx: Tx, userId: string, side: 'buy' | 'sell', id: string, version: number, body: string, suffix = '') {
    const config = await this.notifications.readConfig(tx);
    const dedupeKey = `market:${side}:${id}:${version}${suffix}`;
    const result = await this.notifications.insertNotification(tx, {
      notificationId: randomUUID(),
      recipientUserId: userId,
      app: 'FOOD',
      kind: 'ANNOUNCEMENT',
      category: 'ORDERS',
      title: 'Chợ cá nhân 11Food',
      body,
      targetType: 'NONE',
      targetId: null,
      targetVersion: version,
      sourceEventId: null,
      validForMs: null,
      dedupeKey,
      purgeDays: config.purgeDays,
    });
    if (result.created)
      await this.pushes.queue(tx, {
        config,
        notificationId: result.notificationId,
        userId,
        app: 'FOOD',
        category: 'ORDERS',
        pushKey: dedupeKey,
        ttlMs: 600000,
      });
  }
}
