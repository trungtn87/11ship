import { Module } from '@nestjs/common';
import { OutboxWriter } from './outbox-writer';

@Module({
  providers: [
    {
      provide: OutboxWriter,
      useFactory: () => new OutboxWriter(),
    },
  ],
  exports: [OutboxWriter],
})
export class OutboxModule {}
