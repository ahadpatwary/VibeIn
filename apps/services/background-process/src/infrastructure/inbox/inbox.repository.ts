import { injectable } from 'tsyringe';
import { withRetry } from '../../core/utils/retry';
import { InboxMessageModel, type InboxStatus } from './inbox.model';

export type AcquireResult =
  | { kind: 'acquired'; id: string; attempt: number }
  | { kind: 'duplicate'; status: Extract<InboxStatus, 'completed' | 'dead'> }
  | { kind: 'locked' };

export interface AcquireParams {
  consumer: string;
  dedupeKey: string;
  payload?: unknown;
  lockOwner: string;
  leaseMs: number;
}

const isDuplicateKeyError = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;

@injectable()
export class InboxRepository {
  /**
   * Claims the event for this worker.
   *  - first time seen           -> insert           => acquired
   *  - failed / lease expired    -> atomic takeover  => acquired
   *  - completed / dead          ->                  => duplicate
   *  - another worker is running ->                  => locked
   */
  async acquire(params: AcquireParams): Promise<AcquireResult> {
    const { consumer, dedupeKey, payload, lockOwner, leaseMs } = params;

    // A TTL deletion can race with the lookup below, so allow a second pass.
    for (let pass = 0; pass < 2; pass++) {
      const lockedUntil = new Date(Date.now() + leaseMs);

      try {
        const doc = await this.retry(() =>
          InboxMessageModel.create({ consumer, dedupeKey, payload, status: 'processing', attempts: 1, lockOwner, lockedUntil }),
        );
        return { kind: 'acquired', id: String(doc._id), attempt: 1 };
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
      }

      const taken = await this.retry(() =>
        InboxMessageModel.findOneAndUpdate(
          {
            consumer,
            dedupeKey,
            $or: [{ status: 'failed' }, { status: 'processing', lockedUntil: { $lt: new Date() } }],
          },
          { $set: { status: 'processing', lockOwner, lockedUntil }, $inc: { attempts: 1 } },
          { new: true },
        ).lean(),
      );
      if (taken) return { kind: 'acquired', id: String(taken._id), attempt: taken.attempts };

      const existing = await this.retry(() => InboxMessageModel.findOne({ consumer, dedupeKey }, { status: 1 }).lean());
      if (!existing) continue;
      if (existing.status === 'completed' || existing.status === 'dead') return { kind: 'duplicate', status: existing.status };
      return { kind: 'locked' };
    }
    return { kind: 'locked' };
  }

  /** Extends the lease. Returns false when we no longer own the row. */
  async renewLease(id: string, lockOwner: string, leaseMs: number): Promise<boolean> {
    const res = await this.retry(() =>
      InboxMessageModel.updateOne({ _id: id, lockOwner, status: 'processing' }, { $set: { lockedUntil: new Date(Date.now() + leaseMs) } }),
    );
    return res.matchedCount === 1;
  }

  async markCompleted(id: string, lockOwner: string, result: unknown, retentionMs: number): Promise<boolean> {
    const now = new Date();
    const res = await this.retry(() =>
      InboxMessageModel.updateOne(
        { _id: id, lockOwner },
        {
          $set: { status: 'completed', result, completedAt: now, expiresAt: new Date(now.getTime() + retentionMs) },
          $unset: { lockOwner: '', lockedUntil: '' },
        },
      ),
    );
    return res.matchedCount === 1;
  }

  /** Retryable failure: release the lock so the next delivery can start right away. */
  async markFailed(id: string, lockOwner: string, error: { message: string; code?: string }): Promise<void> {
    await this.retry(() =>
      InboxMessageModel.updateOne(
        { _id: id, lockOwner },
        { $set: { status: 'failed', lastError: { ...error, at: new Date() } }, $unset: { lockOwner: '', lockedUntil: '' } },
      ),
    );
  }

  /** Permanent failure: never retried, kept for `retentionMs` for inspection. */
  async markDead(id: string, lockOwner: string, error: { message: string; code?: string }, retentionMs: number): Promise<void> {
    const now = new Date();
    await this.retry(() =>
      InboxMessageModel.updateOne(
        { _id: id, lockOwner },
        {
          $set: { status: 'dead', lastError: { ...error, at: now }, expiresAt: new Date(now.getTime() + retentionMs) },
          $unset: { lockOwner: '', lockedUntil: '' },
        },
      ),
    );
  }

  private retry<T>(fn: () => Promise<T>): Promise<T> {
    return withRetry(fn, { retries: 3, baseDelayMs: 200, maxDelayMs: 2_000 });
  }
}
