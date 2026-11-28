import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import { classifyError } from '../../core/errors';
import type { Logger } from '../../core/logger/logger';
import { backoffDelay } from '../../core/utils/backoff';
import { withRetry } from '../../core/utils/retry';
import { sleep } from '../../core/utils/sleep';
import type { SqsConsumerConfig } from './sqs-consumer.config';

export interface MessageContext {
  /** Aborted only when the shutdown grace period is exceeded. Long jobs must honour it. */
  signal: AbortSignal;
  /** ApproximateReceiveCount, 1 on first delivery. */
  receiveCount: number;
}

export type MessageHandler = (message: Message, ctx: MessageContext) => Promise<void>;

type Outcome = 'success' | 'permanent' | 'retry' | 'aborted';

/**
 * Production SQS consumer:
 *  - long polling + minimum gap between polls + idle/error backoff (no hot loop on an empty queue)
 *  - visibility-timeout heartbeat while a message is being processed
 *  - delete only on success (or permanent failure); transient failures are left to SQS redelivery / DLQ
 *  - graceful stop: finish in-flight work, force-abort only after the grace period
 */
@injectable()
export class SqsConsumer {
  private readonly pollController = new AbortController();
  private readonly workController = new AbortController();
  private loop?: Promise<void>;

  constructor(
    @inject(TOKENS.SqsClient) private readonly client: SQSClient,
    @inject(TOKENS.SqsConsumerConfig) private readonly config: SqsConsumerConfig,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  /** Starts the polling loop. The returned promise resolves once the loop has fully stopped. */
  start(handler: MessageHandler): Promise<void> {
    if (this.loop) throw new Error('SqsConsumer already started');
    this.loop = this.run(handler);
    return this.loop;
  }

  /** Stops polling, lets in-flight messages finish for `graceMs`, then aborts whatever is left. */
  async stop(graceMs: number): Promise<void> {
    this.pollController.abort();
    if (!this.loop) return;

    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), graceMs);
    });
    const result = await Promise.race([this.loop.then(() => 'drained' as const), timedOut]);
    clearTimeout(timer);

    if (result === 'timeout') {
      this.logger.warn({ graceMs }, 'Grace period exceeded; aborting in-flight messages');
      this.workController.abort();
      await Promise.race([this.loop, sleep(10_000)]);
    }
  }

  private async run(handler: MessageHandler): Promise<void> {
    const signal = this.pollController.signal;
    let emptyStreak = 0;
    let errorStreak = 0;

    this.logger.info({ queueUrl: this.config.queueUrl, maxMessages: this.config.maxMessages }, 'SQS consumer started');

    while (!signal.aborted) {
      const cycleStartedAt = Date.now();
      let extraDelay = 0;

      try {
        const messages = await this.receive(signal);
        errorStreak = 0;

        if (messages.length === 0) {
          emptyStreak++;
          extraDelay = backoffDelay(emptyStreak, this.config.idleBackoffBaseMs, this.config.idleBackoffMaxMs);
        } else {
          emptyStreak = 0;
          await Promise.all(messages.map((message) => this.processOne(message, handler)));
        }
      } catch (err) {
        if (signal.aborted) break;
        errorStreak++;
        extraDelay = backoffDelay(errorStreak, this.config.errorBackoffBaseMs, this.config.errorBackoffMaxMs);
        this.logger.error({ err, errorStreak, extraDelay }, 'SQS poll cycle failed');
      }

      // Minimum gap guarantee: the start-to-start distance of two cycles is never below
      // minPollIntervalMs; an idle/error backoff wins when it is larger.
      const elapsed = Date.now() - cycleStartedAt;
      const wait = Math.max(this.config.minPollIntervalMs - elapsed, extraDelay);
      if (wait > 0) await sleep(wait, signal);
    }

    this.logger.info('SQS consumer stopped');
  }

  private async receive(signal: AbortSignal): Promise<Message[]> {
    const res = await this.client.send(
      new ReceiveMessageCommand({
        QueueUrl: this.config.queueUrl,
        MaxNumberOfMessages: this.config.maxMessages,
        WaitTimeSeconds: this.config.waitTimeSeconds,
        VisibilityTimeout: this.config.visibilityTimeoutSeconds,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
      { abortSignal: signal },
    );
    return res.Messages ?? [];
  }

  /** Never throws: one bad message must not affect its siblings or the loop. */
  private async processOne(message: Message, handler: MessageHandler): Promise<void> {
    const receiveCount = Number(message.Attributes?.ApproximateReceiveCount ?? 1);
    const log = this.logger.child({ messageId: message.MessageId, receiveCount });
    const stopHeartbeat = this.startHeartbeat(message, log);

    let outcome: Outcome;
    try {
      await handler(message, { signal: this.workController.signal, receiveCount });
      outcome = 'success';
    } catch (err) {
      const kind = classifyError(err);
      if (this.workController.signal.aborted) {
        outcome = 'aborted';
        log.warn({ err }, 'Message processing aborted by shutdown');
      } else if (kind === 'permanent') {
        outcome = 'permanent';
        log.error({ err }, 'Permanent failure; dropping message (kept in the inbox for inspection)');
      } else {
        outcome = 'retry';
        log.error({ err, kind }, 'Message failed; SQS will redeliver it after the visibility timeout');
      }
    } finally {
      stopHeartbeat();
    }

    try {
      if (outcome === 'success' || outcome === 'permanent') await this.deleteMessage(message);
      else if (outcome === 'aborted') await this.changeVisibility(message, 0); // let another worker pick it up now
    } catch (err) {
      // Worst case the message is redelivered; the inbox makes that harmless.
      log.error({ err, outcome }, 'Failed to finalize message in SQS');
    }
  }

  private startHeartbeat(message: Message, log: Logger): () => void {
    const intervalMs = Math.max(1_000, (this.config.visibilityTimeoutSeconds * 1_000) / 2);
    const timer = setInterval(() => {
      this.changeVisibility(message, this.config.visibilityTimeoutSeconds).catch((err) =>
        log.warn({ err }, 'Failed to extend visibility timeout'),
      );
    }, intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  private changeVisibility(message: Message, seconds: number): Promise<unknown> {
    return this.client.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: this.config.queueUrl,
        ReceiptHandle: message.ReceiptHandle,
        VisibilityTimeout: seconds,
      }),
    );
  }

  private deleteMessage(message: Message): Promise<unknown> {
    return withRetry(() =>
      this.client.send(new DeleteMessageCommand({ QueueUrl: this.config.queueUrl, ReceiptHandle: message.ReceiptHandle })),
    );
  }
}
