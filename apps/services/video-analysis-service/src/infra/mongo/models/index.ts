import { Schema, model } from 'mongoose';

export type JobStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

/** Parent: one row per video, holds the resume checkpoint and the lease. */
export interface AnalysisJobDoc {
  videoId: string;
  userId: string;
  s3Key: string;
  durationSec: number | null;
  status: JobStatus;
  lastProcessedChunkIndex: number;
  lastProcessedEndTime: number;
  tailContext: string;
  lockedBy: string | null;
  lockedUntil: Date | null;
  nextRunAt: Date | null;
  failureCount: number;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const jobSchema = new Schema<AnalysisJobDoc>(
  {
    videoId: { type: String, required: true },
    userId: { type: String, required: true },
    s3Key: { type: String, required: true },
    durationSec: { type: Number, default: null },
    status: { type: String, enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED'], default: 'PENDING' },
    lastProcessedChunkIndex: { type: Number, default: -1 },
    lastProcessedEndTime: { type: Number, default: 0 },
    tailContext: { type: String, default: '' },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    nextRunAt: { type: Date, default: null },
    failureCount: { type: Number, default: 0 },
    failureReason: { type: String, default: null },
  },
  { timestamps: true, collection: 'analysis_jobs' },
);
jobSchema.index({ videoId: 1 }, { unique: true });
jobSchema.index({ status: 1, nextRunAt: 1, lockedUntil: 1, createdAt: 1 });

export const AnalysisJobModel = model<AnalysisJobDoc>('AnalysisJob', jobSchema);

/** Child (one-to-many): one row per committed chunk, pointing at its gzip JSON in S3. */
export interface AnalysisChunkDoc {
  videoId: string;
  chunkIndex: number;
  startTime: number;
  endTime: number;
  s3Key: string;
  sizeBytes: number;
  segmentCount: number;
  createdAt: Date;
}

const chunkSchema = new Schema<AnalysisChunkDoc>(
  {
    videoId: { type: String, required: true },
    chunkIndex: { type: Number, required: true },
    startTime: { type: Number, required: true },
    endTime: { type: Number, required: true },
    s3Key: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    segmentCount: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'analysis_chunks' },
);
chunkSchema.index({ videoId: 1, chunkIndex: 1 }, { unique: true });

export const AnalysisChunkModel = model<AnalysisChunkDoc>('AnalysisChunk', chunkSchema);

export type OutboxType = 'ANALYSIS_COMPLETED' | 'ANALYSIS_FAILED';

export interface OutboxDoc {
  dedupeKey: string;
  type: OutboxType;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'SENT';
  attempts: number;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  sentAt: Date | null;
  createdAt: Date;
}

const outboxSchema = new Schema<OutboxDoc>(
  {
    dedupeKey: { type: String, required: true },
    type: { type: String, enum: ['ANALYSIS_COMPLETED', 'ANALYSIS_FAILED'], required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['PENDING', 'SENT'], default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date, default: null },
    sentAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'outbox_messages' },
);
outboxSchema.index({ dedupeKey: 1 }, { unique: true });
outboxSchema.index({ status: 1, nextAttemptAt: 1, createdAt: 1 });

export const OutboxModel = model<OutboxDoc>('OutboxMessage', outboxSchema);

export interface InboxDoc {
  messageId: string;
  receivedAt: Date;
}

const inboxSchema = new Schema<InboxDoc>(
  { messageId: { type: String, required: true }, receivedAt: { type: Date, default: () => new Date() } },
  { collection: 'inbox_messages' },
);
inboxSchema.index({ messageId: 1 }, { unique: true });
inboxSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export const InboxModel = model<InboxDoc>('InboxMessage', inboxSchema);

export const ALL_MODELS = [AnalysisJobModel, AnalysisChunkModel, OutboxModel, InboxModel] as const;
