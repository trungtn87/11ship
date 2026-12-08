import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ComplaintRepository } from './complaint-repository';
import { FeedbackRecorder } from './feedback-recorder';
import { FeedbackReportReader } from './feedback-report-reader';
import { ReviewRepository } from './review-repository';

@Module({
  imports: [AuditModule, OutboxModule],
  providers: [ReviewRepository, ComplaintRepository, FeedbackRecorder, FeedbackReportReader],
  exports: [ReviewRepository, ComplaintRepository, FeedbackRecorder, FeedbackReportReader],
})
export class FeedbackReadModule {}
