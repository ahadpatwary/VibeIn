import type { Message } from '@aws-sdk/client-sqs';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';
import { SqsConsumer, type MessageContext } from '../../infrastructure/sqs/sqs-consumer';
import { SqsWorker } from '../sqs-worker';
import { FaststartHandler, FASTSTART_CONSUMER } from './faststart.handler';

@injectable()
export class FaststartWorker extends SqsWorker {
  readonly name = FASTSTART_CONSUMER;

  constructor(
    @inject(SqsConsumer) consumer: SqsConsumer,
    @inject(FaststartHandler) private readonly handler: FaststartHandler,
    @inject(TOKENS.Logger) logger: Logger,
  ) {
    super(consumer, logger);
  }

  protected handle(message: Message, ctx: MessageContext): Promise<void> {
    return this.handler.handle(message, ctx);
  }
}
