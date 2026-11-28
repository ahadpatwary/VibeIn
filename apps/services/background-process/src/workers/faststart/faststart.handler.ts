import type { Message } from '@aws-sdk/client-sqs';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';
import { InboxService } from '../../infrastructure/inbox/inbox.service';
import type { MessageContext } from '../../infrastructure/sqs/sqs-consumer';
import { FaststartService } from './faststart.service';
import { parseS3Notification, s3EventDedupeKey } from './s3-event';

export const FASTSTART_CONSUMER = 'faststart';

@injectable()
export class FaststartHandler {
  constructor(
    @inject(InboxService) private readonly inbox: InboxService,
    @inject(FaststartService) private readonly service: FaststartService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async handle(message: Message, ctx: MessageContext): Promise<void> {
    // Throws PermanentError for malformed bodies; the consumer drops those.
    const events = parseS3Notification(message.Body ?? '');

    if (events.length === 0) {
      this.logger.info({ messageId: message.MessageId }, 'Ignoring message (S3 test event or not an ObjectCreated event)');
      return;
    }

    // Records are processed one by one. If record N fails transiently, SQS redelivers the whole message and
    // the inbox turns records 1..N-1 into duplicates, so only the unfinished work is redone.
    for (const event of events) {
      const log = this.logger.child({ bucket: event.bucket, key: event.key, receiveCount: ctx.receiveCount });

      const outcome = await this.inbox.execute({ consumer: FASTSTART_CONSUMER, dedupeKey: s3EventDedupeKey(event), payload: event }, () =>
        this.service.process(event, ctx.signal),
      );

      if (outcome.status === 'duplicate') log.info({ previous: outcome.previous }, 'Duplicate event; already handled');
      else if (outcome.result.outcome === 'skipped') log.info({ reason: outcome.result.reason }, 'Nothing to do');
    }
  }
}
