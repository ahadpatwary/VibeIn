import type { Types } from 'mongoose';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';
import { OutboxModel, type OutboxDoc } from '../../infra/mongo/models';
import { runMongo } from '../../infra/mongo/runMongo';

export type OutboxRecord = OutboxDoc & { _id: Types.ObjectId };

@injectable()
export class OutboxRepository {
  constructor(@inject(TOKENS.Logger) private readonly log: Logger) {}

  /** Claims one due message with a short lease so several relay instances never publish the same row twice at once. */
  claimNext(leaseMs: number): Promise<OutboxRecord | null> {
    const now = new Date();
    return runMongo(this.log, 'outbox.claim', () =>
      OutboxModel.findOneAndUpdate(
        {
          status: 'PENDING',
          nextAttemptAt: { $lte: now },
          $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
        },
        { $set: { lockedUntil: new Date(now.getTime() + leaseMs) }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 }, new: true },
      )
        .lean<OutboxRecord>()
        .exec(),
    );
  }

  async markSent(id: Types.ObjectId): Promise<void> {
    await runMongo(this.log, 'outbox.markSent', () =>
      OutboxModel.updateOne({ _id: id }, { $set: { status: 'SENT', sentAt: new Date(), lockedUntil: null } }),
    );
  }

  async reschedule(id: Types.ObjectId, delayMs: number): Promise<void> {
    await runMongo(this.log, 'outbox.reschedule', () =>
      OutboxModel.updateOne(
        { _id: id },
        { $set: { nextAttemptAt: new Date(Date.now() + delayMs), lockedUntil: null } },
      ),
    );
  }
}
