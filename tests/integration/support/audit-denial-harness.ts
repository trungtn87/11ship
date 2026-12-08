import { Controller, DynamicModule, Get, Inject, Module, Param, Req } from '@nestjs/common';
import { StandaloneAuditRecorder } from '../../../apps/backend/src/platform/audit/standalone-audit-recorder';
import { AppError } from '../../../apps/backend/src/platform/common/app-errors';
import { RequestWithContext } from '../../../apps/backend/src/platform/http/request-context.middleware';
import { TransactionManager } from '../../../apps/backend/src/platform/transaction/transaction-manager';
import { denial } from './audit-outbox-fixtures';
import { IdempotencyHarness, insertItem } from './idempotency-fixtures';

export const DENIAL_HARNESS = Symbol('DENIAL_HARNESS');

export interface DenialHarnessContext {
  readonly harness: IdempotencyHarness;
  readonly manager: TransactionManager;
  readonly recorders: Readonly<Record<string, StandaloneAuditRecorder>>;
}

@Controller('harness/denial')
export class DenialHarnessController {
  constructor(@Inject(DENIAL_HARNESS) private readonly context: DenialHarnessContext) {}

  @Get(':profile/:scope')
  async deny(
    @Param('profile') profile: string,
    @Param('scope') scope: string,
    @Req() request: RequestWithContext,
  ): Promise<never> {
    const { harness, manager, recorders } = this.context;
    const recorder = recorders[profile] as StandaloneAuditRecorder;
    try {
      await manager.withTransaction(async (context) => {
        await insertItem(harness, context, scope);
        throw new AppError('IDEMPOTENCY_KEY_REUSED');
      });
    } catch (original) {
      await recorder.recordBestEffort(denial(request.requestId as string, { action: 'fixture.deny.v1' }));
      throw original;
    }
    throw new Error('unreachable');
  }
}

@Module({})
export class DenialHarnessModule {
  static register(context: DenialHarnessContext): DynamicModule {
    return {
      module: DenialHarnessModule,
      controllers: [DenialHarnessController],
      providers: [{ provide: DENIAL_HARNESS, useValue: context }],
    };
  }
}
