import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import { AppError, TransientError, classifyError } from '../../core/errors';
import type { Logger } from '../../core/logger/logger';
import { InboxRepository } from './inbox.repository';

export interface InboxParams {
  /** Logical consumer name (one inbox namespace per worker). */
  consumer: string;
  /** Stable identity of the event; the same event redelivered must produce the same key. */
  dedupeKey: string;
  payload?: unknown;
}

export interface InboxWorkContext {
  attempt: number;
}

export type InboxOutcome<T> = { status: 'executed'; result: T } | { status: 'duplicate'; previous: 'completed' | 'dead' };

/**
 * Inbox pattern: run `work` at most once per event, even though SQS delivers at-least-once.
 * The lease is renewed while `work` runs, so a long job is never "stolen" by another worker.
 */
@injectable()
export class InboxService {
  private readonly instanceId = randomUUID();

  constructor(
    @inject(InboxRepository) private readonly repository: InboxRepository,
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async execute<T>(params: InboxParams, work: (ctx: InboxWorkContext) => Promise<T>): Promise<InboxOutcome<T>> {
    const { consumer, dedupeKey, payload } = params;
    const leaseMs = this.env.INBOX_LEASE_SECONDS * 1_000;
    const retentionMs = this.env.INBOX_RETENTION_DAYS * 86_400_000;
    const lockOwner = `${this.instanceId}:${randomUUID()}`;

    const acquired = await this.repository.acquire({ consumer, dedupeKey, payload, lockOwner, leaseMs });

    if (acquired.kind === 'duplicate') {
      return { status: 'duplicate', previous: acquired.status };
    }
    if (acquired.kind === 'locked') {
      // Someone else is processing it right now. Don't ack: SQS will redeliver after the visibility timeout.
      throw new TransientError('Event is being processed by another worker', { code: 'INBOX_LOCKED', context: { consumer } });
    }

    const { id, attempt } = acquired;
    const renewer = setInterval(() => {
      this.repository
        .renewLease(id, lockOwner, leaseMs)
        .then((owned) => {
          if (!owned) this.logger.warn({ consumer, id }, 'inbox lease lost; another worker may have taken over');
        })
        .catch((err) => this.logger.warn({ err, consumer, id }, 'failed to renew inbox lease'));
    }, Math.max(1_000, leaseMs / 3));
    renewer.unref();

    try {
      let result: T;
      try {
        result = await work({ attempt });
      } catch (err) {
        await this.recordFailure(id, lockOwner, err, retentionMs);
        throw err;
      }
      // If this write fails the lease simply expires and a redelivery re-runs idempotent work.
      const owned = await this.repository.markCompleted(id, lockOwner, result, retentionMs);
      if (!owned) this.logger.warn({ consumer, id }, 'completed without owning the inbox row (lease was lost)');
      return { status: 'executed', result };
    } finally {
      clearInterval(renewer);
    }
  }

  private async recordFailure(id: string, lockOwner: string, err: unknown, retentionMs: number): Promise<void> {
    const error = { message: err instanceof Error ? err.message : String(err), code: err instanceof AppError ? err.code : undefined };
    try {
      if (classifyError(err) === 'permanent') await this.repository.markDead(id, lockOwner, error, retentionMs);
      else await this.repository.markFailed(id, lockOwner, error);
    } catch (recordErr) {
      this.logger.error({ err: recordErr, id }, 'failed to record inbox failure; lease will expire on its own');
    }
  }
}
