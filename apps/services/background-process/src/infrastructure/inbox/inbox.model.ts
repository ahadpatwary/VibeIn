import { model, models, Schema, type Model } from 'mongoose';

/**
 * processing -> a worker currently owns it (lease in `lockedUntil`)
 * completed  -> done, duplicates are skipped
 * failed     -> last attempt failed with a retryable error, can be taken over immediately
 * dead       -> permanent failure, never retried (kept for inspection until it expires)
 */
export type InboxStatus = 'processing' | 'completed' | 'failed' | 'dead';

export interface InboxMessage {
  consumer: string;
  dedupeKey: string;
  status: InboxStatus;
  attempts: number;
  lockOwner?: string;
  lockedUntil?: Date;
  payload?: unknown;
  result?: unknown;
  lastError?: { message: string; code?: string; at: Date };
  completedAt?: Date;
  expiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const inboxSchema = new Schema<InboxMessage>(
  {
    consumer: { type: String, required: true },
    dedupeKey: { type: String, required: true },
    status: { type: String, enum: ['processing', 'completed', 'failed', 'dead'], required: true },
    attempts: { type: Number, required: true, default: 0 },
    lockOwner: { type: String },
    lockedUntil: { type: Date },
    payload: { type: Schema.Types.Mixed },
    result: { type: Schema.Types.Mixed },
    lastError: { type: new Schema({ message: String, code: String, at: Date }, { _id: false }) },
    completedAt: { type: Date },
    expiresAt: { type: Date },
  },
  { timestamps: true, collection: 'inbox_messages', versionKey: false },
);

// Correctness: only one row per (consumer, event). This is what makes the inbox idempotent.
inboxSchema.index({ consumer: 1, dedupeKey: 1 }, { unique: true });
// Housekeeping: rows with `expiresAt` are deleted by MongoDB's TTL monitor.
inboxSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const InboxMessageModel: Model<InboxMessage> =
  (models.InboxMessage as Model<InboxMessage> | undefined) ?? model<InboxMessage>('InboxMessage', inboxSchema);
