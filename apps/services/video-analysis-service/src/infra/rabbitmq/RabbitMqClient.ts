import { connect, type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import { ExternalServiceError, errorMessage } from '../../core/errors';
import type { Logger } from '../../core/logger/logger';
import { RETRY } from '../../core/retry/policies';
import { withRetry } from '../../core/retry/withRetry';

export interface ConsumerRegistration {
  queue: string;
  /** Handler owns ack/nack. It receives the live channel so it stays correct across reconnects. */
  handle: (msg: ConsumeMessage, channel: Channel) => Promise<void>;
}

@injectable()
export class RabbitMqClient {
  private conn: ChannelModel | null = null;
  private pub: ConfirmChannel | null = null;
  private sub: Channel | null = null;
  private connecting: Promise<void> | null = null;
  private closing = false;
  private readonly consumers: ConsumerRegistration[] = [];
  private readonly publishQueues = new Set<string>();

  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly log: Logger,
  ) {}

  registerConsumer(reg: ConsumerRegistration): void {
    this.consumers.push(reg);
  }

  declarePublishQueue(queue: string): void {
    this.publishQueues.add(queue);
  }

  async start(): Promise<void> {
    await this.connect();
  }

  isReady(): boolean {
    return this.conn !== null && this.pub !== null && this.sub !== null;
  }

  /** Publisher confirms + persistent messages. Retries transient failures with backoff. */
  async publish(queue: string, body: unknown, meta: { messageId: string; type: string }): Promise<void> {
    await withRetry(
      async () => {
        const ch = this.pub;
        if (!ch) throw new ExternalServiceError('rabbitmq', 'publisher channel unavailable', { retryable: true });
        try {
          await new Promise<void>((resolve, reject) => {
            ch.sendToQueue(
              queue,
              Buffer.from(JSON.stringify(body)),
              { persistent: true, contentType: 'application/json', messageId: meta.messageId, type: meta.type, timestamp: Date.now() },
              (err) => (err ? reject(err) : resolve()),
            );
          });
        } catch (err) {
          throw new ExternalServiceError('rabbitmq', errorMessage(err), { retryable: true, cause: err });
        }
      },
      {
        name: 'rabbit.publish',
        policy: RETRY.rabbitPublish,
        onRetry: (i) => this.log.warn({ attempt: i.attempt, delayMs: i.delayMs, err: i.error }, 'rabbit publish retry'),
      },
    );
  }

  async stop(): Promise<void> {
    this.closing = true;
    for (const closable of [this.sub, this.pub]) {
      try {
        await closable?.close();
      } catch {
        /* already closed */
      }
    }
    try {
      await this.conn?.close();
    } catch {
      /* already closed */
    }
    this.conn = this.pub = this.sub = null;
  }

  private connect(): Promise<void> {
    this.connecting ??= withRetry(() => this.connectOnce(), {
      name: 'rabbit.connect',
      policy: RETRY.rabbitConnect,
      shouldRetry: () => !this.closing,
      onRetry: (i) => this.log.warn({ attempt: i.attempt, delayMs: i.delayMs, err: i.error }, 'rabbit connect retry'),
    }).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOnce(): Promise<void> {
    let conn: ChannelModel | undefined;
    try {
      conn = await connect(this.env.RABBITMQ_URL);
      const opened = conn;
      opened.on('error', (err: unknown) => this.log.error({ err }, 'rabbit connection error'));
      opened.on('close', () => {
        this.conn = this.pub = this.sub = null;
        if (this.closing) return;
        this.log.warn('rabbit connection closed, reconnecting');
        this.connect().catch((err: unknown) => this.log.error({ err }, 'rabbit reconnect gave up'));
      });

      const pub = await opened.createConfirmChannel();
      const sub = await opened.createChannel();
      pub.on('error', (err: unknown) => this.log.error({ err }, 'rabbit publish channel error'));
      sub.on('error', (err: unknown) => this.log.error({ err }, 'rabbit consume channel error'));
      await sub.prefetch(this.env.RABBITMQ_PREFETCH);

      for (const q of this.publishQueues) await pub.assertQueue(q, { durable: true });

      for (const c of this.consumers) {
        // Poison messages end up in "<queue>.dlq" instead of looping forever.
        await sub.assertQueue(`${c.queue}.dlq`, { durable: true });
        await sub.assertQueue(c.queue, {
          durable: true,
          arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': `${c.queue}.dlq` },
        });
        await sub.consume(c.queue, (msg) => {
          if (!msg) return;
          c.handle(msg, sub).catch((err: unknown) => {
            this.log.error({ err, queue: c.queue }, 'consumer handler crashed');
            try {
              sub.nack(msg, false, false);
            } catch {
              /* channel gone: broker will redeliver */
            }
          });
        });
      }

      this.conn = opened;
      this.pub = pub;
      this.sub = sub;
      this.log.info('rabbitmq ready');
    } catch (err) {
      try {
        await conn?.close();
      } catch {
        /* ignore */
      }
      throw new ExternalServiceError('rabbitmq', errorMessage(err), { retryable: true, cause: err });
    }
  }
}
