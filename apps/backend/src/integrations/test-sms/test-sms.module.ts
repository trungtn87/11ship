import { DynamicModule, Module, OnApplicationShutdown } from '@nestjs/common';

export interface StoppableRuntime {
  stop(): Promise<void>;
}

export const TEST_SMS_LIFECYCLE = Symbol('TEST_SMS_LIFECYCLE');

class TestSmsLifecycle implements OnApplicationShutdown {
  readonly #runtime: StoppableRuntime;

  constructor(runtime: StoppableRuntime) {
    this.#runtime = runtime;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#runtime.stop();
  }
}

@Module({})
export class TestSmsModule {
  static register(runtime: StoppableRuntime): DynamicModule {
    return {
      module: TestSmsModule,
      providers: [{ provide: TEST_SMS_LIFECYCLE, useFactory: () => new TestSmsLifecycle(runtime) }],
    };
  }
}
