import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';
import { computeBackoff, sleep } from '../../core/retry/withRetry';
import { RabbitMqClient } from '../../infra/rabbitmq/RabbitMqClient';
import { OutboxRepository } from './OutboxRepository';

/**
 * Outbox -> RabbitMQ relay (at-least-once). Downstream must dedupe on messageId (= outbox dedupeKey).
 */
@injectable()
export class OutboxRelay {
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private readonly stopper = new AbortController();

  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly log: Logger,
    @inject(TOKENS.OutboxRepository) private readonly outbox: OutboxRepository,
    @inject(TOKENS.RabbitMq) private readonly rabbit: RabbitMqClient,
  ) {
    this.rabbit.declarePublishQueue(this.env.RABBITMQ_NOTIFICATION_QUEUE);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
    this.log.info('outbox relay started');
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopper.abort();
    await this.loopPromise;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let didWork = false;
      try {
        didWork = await this.tick();
      } catch (err) {
        this.log.error({ err }, 'outbox relay error');
      }
      if (!didWork) await sleep(this.env.OUTBOX_POLL_MS, this.stopper.signal).catch(() => undefined);
    }
  }

  private async tick(): Promise<boolean> {
    const msg = await this.outbox.claimNext(30_000);
    if (!msg) return false;
    try {
      await this.rabbit.publish(
        this.env.RABBITMQ_NOTIFICATION_QUEUE,
        { eventType: msg.type, ...msg.payload, occurredAt: msg.createdAt.toISOString() },
        { messageId: msg.dedupeKey, type: msg.type },
      );
      await this.outbox.markSent(msg._id);
      this.log.info({ dedupeKey: msg.dedupeKey, type: msg.type }, 'outbox message published');
    } catch (err) {
      const delayMs = computeBackoff(msg.attempts, { maxAttempts: Infinity, baseDelayMs: 2_000, maxDelayMs: 300_000 });
      this.log.error({ err, dedupeKey: msg.dedupeKey, attempts: msg.attempts, delayMs }, 'outbox publish failed, rescheduled');
      await this.outbox.reschedule(msg._id, delayMs);
    }
    return true;
  }
}
