import type { Message } from '@aws-sdk/client-sqs';
import type { Logger } from '../core/logger/logger';
import type { MessageContext, SqsConsumer } from '../infrastructure/sqs/sqs-consumer';
import type { Worker } from './worker';

/** Base class for every SQS backed worker: subclasses only implement `handle`. */
export abstract class SqsWorker implements Worker {
  abstract readonly name: string;
  private running = false;

  protected constructor(
    private readonly consumer: SqsConsumer,
    protected readonly logger: Logger,
  ) {}

  protected abstract handle(message: Message, ctx: MessageContext): Promise<void>;

  start(onFatal: (err: Error) => void): void {
    if (this.running) return;
    this.running = true;
    this.consumer
      .start((message, ctx) => this.handle(message, ctx))
      .catch((err) => onFatal(err instanceof Error ? err : new Error(String(err))))
      .finally(() => {
        this.running = false;
      });
  }

  async stop(graceMs: number): Promise<void> {
    await this.consumer.stop(graceMs);
  }

  isRunning(): boolean {
    return this.running;
  }
}
