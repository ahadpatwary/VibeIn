import mongoose, { type ClientSession } from 'mongoose';
import type { Logger } from '../../core/logger/logger';
import { RETRY } from '../../core/retry/policies';
import { withRetry } from '../../core/retry/withRetry';
import { mapMongooseError } from './mapMongooseError';

/** Runs a DB operation with error translation + retry on transient failures only. */
export function runMongo<T>(log: Logger, name: string, fn: () => Promise<T>): Promise<T> {
  return withRetry(
    async () => {
      try {
        return await fn();
      } catch (err) {
        throw mapMongooseError(err, { op: name });
      }
    },
    {
      name,
      policy: RETRY.mongo,
      onRetry: (i) => log.warn({ op: name, attempt: i.attempt, delayMs: i.delayMs, err: i.error }, 'mongo retry'),
    },
  );
}

/** Multi-document transaction (needs a replica set). The driver itself retries TransientTransactionError. */
export async function withMongoTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(fn, {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });
  } finally {
    await session.endSession();
  }
}
