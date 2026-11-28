import type { Types } from 'mongoose';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../../config/tokens';
import { DuplicateKeyError, LeaseLostError } from '../../../core/errors';
import type { Logger } from '../../../core/logger/logger';
import {
  AnalysisChunkModel,
  AnalysisJobModel,
  InboxModel,
  OutboxModel,
  type AnalysisChunkDoc,
  type AnalysisJobDoc,
} from '../../../infra/mongo/models';
import { runMongo, withMongoTransaction } from '../../../infra/mongo/runMongo';
import type { CommitInput } from '../domain/types';

export type JobRecord = AnalysisJobDoc & { _id: Types.ObjectId };
export type ChunkRecord = AnalysisChunkDoc & { _id: Types.ObjectId };

export interface RegisterInput {
  messageId: string;
  videoId: string;
  userId: string;
  s3Key: string;
}

@injectable()
export class JobRepository {
  constructor(@inject(TOKENS.Logger) private readonly log: Logger) {}

  private run<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return runMongo(this.log, name, fn);
  }

  /** Inbox dedupe + idempotent job creation in one transaction. 'duplicate' means we already saw this message. */
  async registerRequest(input: RegisterInput): Promise<'registered' | 'duplicate'> {
    try {
      await this.run('job.register', () =>
        withMongoTransaction(async (session) => {
          await InboxModel.create([{ messageId: input.messageId }], { session });
          await AnalysisJobModel.updateOne(
            { videoId: input.videoId },
            {
              $setOnInsert: {
                userId: input.userId,
                s3Key: input.s3Key,
                durationSec: null,
                status: 'PENDING',
                lastProcessedChunkIndex: -1,
                lastProcessedEndTime: 0,
                tailContext: '',
                lockedBy: null,
                lockedUntil: null,
                nextRunAt: null,
                failureCount: 0,
                failureReason: null,
              },
            },
            { upsert: true, session },
          );
        }),
      );
      return 'registered';
    } catch (err) {
      if (err instanceof DuplicateKeyError) return 'duplicate';
      throw err;
    }
  }

  /** Atomically takes the oldest runnable job (new, or lease expired = crashed worker) and leases it. */
  async claimNext(workerId: string, leaseMs: number): Promise<JobRecord | null> {
    const now = new Date();
    return this.run('job.claim', () =>
      AnalysisJobModel.findOneAndUpdate(
        {
          status: { $in: ['PENDING', 'IN_PROGRESS'] },
          $and: [
            { $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
            { $or: [{ nextRunAt: null }, { nextRunAt: { $lte: now } }] },
          ],
        },
        { $set: { status: 'IN_PROGRESS', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) } },
        { sort: { createdAt: 1 }, new: true },
      )
        .lean<JobRecord>()
        .exec(),
    );
  }

  /** Extends the lease. Returns false if we no longer own the job. */
  async heartbeat(videoId: string, workerId: string, leaseMs: number): Promise<boolean> {
    const res = await this.run('job.heartbeat', () =>
      AnalysisJobModel.updateOne(
        { videoId, lockedBy: workerId, status: 'IN_PROGRESS' },
        { $set: { lockedUntil: new Date(Date.now() + leaseMs) } },
      ),
    );
    return res.matchedCount === 1;
  }

  async setDuration(videoId: string, workerId: string, durationSec: number): Promise<void> {
    const res = await this.run('job.setDuration', () =>
      AnalysisJobModel.updateOne({ videoId, lockedBy: workerId }, { $set: { durationSec } }),
    );
    if (res.matchedCount === 0) throw new LeaseLostError(videoId);
  }

  /**
   * THE checkpoint. One transaction: chunk row + job checkpoint (+ on the last chunk: COMPLETED + outbox event).
   * The filter enforces both lease ownership and strict chunk ordering.
   */
  async commitChunk(c: CommitInput): Promise<void> {
    await this.run('job.commitChunk', async () => {
      try {
        await this.commitTxn(c);
      } catch (err) {
        // A retried commit whose first attempt actually succeeded must not look like a lost lease.
        if (err instanceof LeaseLostError && (await this.alreadyCommitted(c))) return;
        throw err;
      }
    });
  }

  private commitTxn(c: CommitInput): Promise<void> {
    return withMongoTransaction(async (session) => {
      const res = await AnalysisJobModel.updateOne(
        { videoId: c.videoId, lockedBy: c.workerId, lastProcessedChunkIndex: c.chunkIndex - 1 },
        {
          $set: {
            lastProcessedChunkIndex: c.chunkIndex,
            lastProcessedEndTime: c.newEndTime,
            tailContext: c.tailContext,
            failureCount: 0,
            failureReason: null,
            nextRunAt: null,
            ...(c.isLast ? { status: 'COMPLETED' as const, lockedBy: null, lockedUntil: null } : {}),
          },
        },
        { session },
      );
      if (res.matchedCount === 0) throw new LeaseLostError(c.videoId);

      await AnalysisChunkModel.create(
        [
          {
            videoId: c.videoId,
            chunkIndex: c.chunkIndex,
            startTime: c.startTime,
            endTime: c.newEndTime,
            s3Key: c.s3Key,
            sizeBytes: c.sizeBytes,
            segmentCount: c.segmentCount,
          },
        ],
        { session },
      );

      if (c.isLast) {
        await OutboxModel.create(
          [
            {
              dedupeKey: `${c.videoId}:ANALYSIS_COMPLETED`,
              type: 'ANALYSIS_COMPLETED',
              payload: { videoId: c.videoId, userId: c.userId },
            },
          ],
          { session },
        );
      }
    });
  }

  private async alreadyCommitted(c: CommitInput): Promise<boolean> {
    const [job, chunk] = await Promise.all([
      AnalysisJobModel.findOne({ videoId: c.videoId }, { lastProcessedChunkIndex: 1 }).lean().exec(),
      AnalysisChunkModel.exists({ videoId: c.videoId, chunkIndex: c.chunkIndex }),
    ]);
    return chunk !== null && job !== null && job.lastProcessedChunkIndex >= c.chunkIndex;
  }

  /** Counts a failure. Below the limit: release with backoff. At the limit: FAILED + notify. */
  async recordFailure(videoId: string, workerId: string, reason: string, maxFailures: number): Promise<'retry' | 'failed'> {
    const updated = await this.run('job.recordFailure', () =>
      AnalysisJobModel.findOneAndUpdate(
        { videoId, lockedBy: workerId },
        { $inc: { failureCount: 1 }, $set: { failureReason: reason.slice(0, 1000) } },
        { new: true },
      )
        .lean<JobRecord>()
        .exec(),
    );
    if (!updated) throw new LeaseLostError(videoId);
    if (updated.failureCount >= maxFailures) {
      await this.fail(videoId, workerId, reason);
      return 'failed';
    }
    const delayMs = Math.min(300_000, 15_000 * 2 ** (updated.failureCount - 1));
    await this.run('job.release', () =>
      AnalysisJobModel.updateOne(
        { videoId, lockedBy: workerId },
        { $set: { lockedBy: null, lockedUntil: null, nextRunAt: new Date(Date.now() + delayMs) } },
      ),
    );
    return 'retry';
  }

  /** Terminal failure: status + outbox event atomically. */
  async fail(videoId: string, workerId: string, reason: string): Promise<void> {
    await this.run('job.fail', () =>
      withMongoTransaction(async (session) => {
        const job = await AnalysisJobModel.findOneAndUpdate(
          { videoId, lockedBy: workerId },
          {
            $set: {
              status: 'FAILED',
              lockedBy: null,
              lockedUntil: null,
              nextRunAt: null,
              failureReason: reason.slice(0, 1000),
            },
          },
          { session, new: true },
        )
          .lean<JobRecord>()
          .exec();
        if (!job) throw new LeaseLostError(videoId);
        await OutboxModel.create(
          [
            {
              dedupeKey: `${videoId}:ANALYSIS_FAILED`,
              type: 'ANALYSIS_FAILED',
              payload: { videoId, userId: job.userId, reason: 'PROCESSING_FAILED' },
            },
          ],
          { session },
        );
      }),
    );
  }

  /** Graceful shutdown: give the job back immediately so another instance resumes without waiting for lease expiry. */
  async releaseLease(videoId: string, workerId: string): Promise<void> {
    await this.run('job.releaseLease', () =>
      AnalysisJobModel.updateOne({ videoId, lockedBy: workerId }, { $set: { lockedBy: null, lockedUntil: null } }),
    );
  }

  findByVideoId(videoId: string): Promise<JobRecord | null> {
    return this.run('job.find', () => AnalysisJobModel.findOne({ videoId }).lean<JobRecord>().exec());
  }

  listChunks(videoId: string): Promise<ChunkRecord[]> {
    return this.run('chunk.list', () =>
      AnalysisChunkModel.find({ videoId }).sort({ chunkIndex: 1 }).lean<ChunkRecord[]>().exec(),
    );
  }
}
