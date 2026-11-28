import mongoose from 'mongoose';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import type { Logger } from '../../core/logger/logger';

@injectable()
export class MongoConnection {
  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async connect(): Promise<void> {
    const { connection } = mongoose;
    connection.on('disconnected', () => this.logger.warn('MongoDB disconnected'));
    connection.on('reconnected', () => this.logger.info('MongoDB reconnected'));
    connection.on('error', (err) => this.logger.error({ err }, 'MongoDB connection error'));

    await mongoose.connect(this.env.MONGODB_URI, {
      maxPoolSize: this.env.MONGODB_MAX_POOL_SIZE,
      serverSelectionTimeoutMS: 10_000,
      socketTimeoutMS: 45_000,
      appName: this.env.SERVICE_NAME,
    });

    // The inbox relies on its unique index for correctness, so make sure every
    // registered model's indexes exist BEFORE any worker starts consuming.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    this.logger.info('MongoDB connected');
  }

  isReady(): boolean {
    return mongoose.connection.readyState === 1;
  }

  async disconnect(): Promise<void> {
    await mongoose.disconnect();
  }
}
