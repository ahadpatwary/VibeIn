import type { Channel, ConsumeMessage } from 'amqplib';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type { Env } from '../../../config/env';
import { TOKENS } from '../../../config/tokens';
import { isRetryable } from '../../../core/errors';
import type { Logger } from '../../../core/logger/logger';
import { RabbitMqClient } from '../../../infra/rabbitmq/RabbitMqClient';
import { JobRepository } from '../repositories/JobRepository';

export const VideoRequestedSchema = z.object({
  eventId: z.string().min(1).optional(),
  videoId: z.string().min(1),
  userId: z.string().min(1),
  s3Key: z.string().min(1),
});

const REQUEUE_DELAY_MS = 5_000;

/**
 * Consumer -> Handler. It only REGISTERS the job (inbox dedupe + job upsert in one transaction) and acks.
 * The long-running work happens in JobWorker, so RabbitMQ's consumer_timeout can never bite.
 */
@injectable()
export class VideoEventConsumer {
  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly log: Logger,
    @inject(TOKENS.RabbitMq) private readonly rabbit: RabbitMqClient,
    @inject(TOKENS.JobRepository) private readonly jobs: JobRepository,
  ) {}

  register(): void {
    this.rabbit.registerConsumer({
      queue: this.env.RABBITMQ_REQUEST_QUEUE,
      handle: (msg, ch) => this.onMessage(msg, ch),
    });
  }

  private async onMessage(msg: ConsumeMessage, ch: Channel): Promise<void> {
    let event: z.infer<typeof VideoRequestedSchema>;
    try {
      event = VideoRequestedSchema.parse(JSON.parse(msg.content.toString('utf8')));
    } catch (err) {
      this.log.warn({ err }, 'invalid video event, sending to DLQ');
      ch.nack(msg, false, false);
      return;
    }

    const messageId =
      typeof msg.properties.messageId === 'string' && msg.properties.messageId
        ? msg.properties.messageId
        : (event.eventId ?? `video:${event.videoId}`);

    try {
      const result = await this.jobs.registerRequest({
        messageId,
        videoId: event.videoId,
        userId: event.userId,
        s3Key: event.s3Key,
      });
      ch.ack(msg);
      this.log.info({ videoId: event.videoId, messageId, result }, 'video event handled');
    } catch (err) {
      if (isRetryable(err)) {
        this.log.warn({ err, videoId: event.videoId }, 'transient error, requeueing after delay');
        setTimeout(() => {
          try {
            ch.nack(msg, false, true);
          } catch {
            /* channel closed: broker redelivers anyway */
          }
        }, REQUEUE_DELAY_MS);
        return;
      }
      this.log.error({ err, videoId: event.videoId }, 'non-retryable error, sending to DLQ');
      ch.nack(msg, false, false);
    }
  }
}
