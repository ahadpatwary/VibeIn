import mongoose from 'mongoose';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';
import { RETRY } from '../../core/retry/policies';
import { withRetry } from '../../core/retry/withRetry';
import { ALL_MODELS } from './models';
import { mapMongooseError } from './mapMongooseError';

@injectable()
export class MongooseClient {
  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly log: Logger,
  ) {}

  async connect(): Promise<void> {
    await withRetry(
      async () => {
        try {
          await mongoose.connect(this.env.MONGO_URI, {
            serverSelectionTimeoutMS: 5_000,
            maxPoolSize: 20,
            retryWrites: true,
            w: 'majority',
          });
        } catch (err) {
          throw mapMongooseError(err);
        }
      },
      {
        name: 'mongo.connect',
        policy: RETRY.mongoConnect,
        onRetry: (i) => this.log.warn({ attempt: i.attempt, delayMs: i.delayMs, err: i.error }, 'mongo connect retry'),
      },
    );
    try {
      await Promise.all(ALL_MODELS.map((m) => m.init())); // make sure unique/TTL indexes exist
    } catch (err) {
      throw mapMongooseError(err);
    }
    this.log.info('mongo connected');
  }

  isReady(): boolean {
    return mongoose.connection.readyState === 1;
  }

  async disconnect(): Promise<void> {
    await mongoose.disconnect();
  }
}
