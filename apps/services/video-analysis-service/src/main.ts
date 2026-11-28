import 'reflect-metadata';
import type { Server } from 'node:http';
import { container } from 'tsyringe';
import { registerDependencies } from './bootstrap/container';
import { createServer } from './bootstrap/server';
import { loadEnv } from './config/env';
import { TOKENS } from './config/tokens';
import { createLogger } from './core/logger/logger';
import type { MongooseClient } from './infra/mongo/MongooseClient';
import type { RabbitMqClient } from './infra/rabbitmq/RabbitMqClient';
import type { VideoEventConsumer } from './modules/analysis/consumer/VideoEventConsumer';
import type { JobRepository } from './modules/analysis/repositories/JobRepository';
import type { JobWorker } from './modules/analysis/worker/JobWorker';
import type { OutboxRelay } from './modules/outbox/OutboxRelay';

async function main(): Promise<void> {
  const env = loadEnv();
  const log = createLogger(env.LOG_LEVEL, env.NODE_ENV !== 'production');
  registerDependencies(env, log);

  const mongo = container.resolve<MongooseClient>(TOKENS.MongoClient);
  const rabbit = container.resolve<RabbitMqClient>(TOKENS.RabbitMq);
  const jobs = container.resolve<JobRepository>(TOKENS.JobRepository);
  const worker = container.resolve<JobWorker>(TOKENS.JobWorker);
  const relay = container.resolve<OutboxRelay>(TOKENS.OutboxRelay);
  const consumer = container.resolve<VideoEventConsumer>(TOKENS.VideoEventConsumer);

  await mongo.connect();
  consumer.register(); // registrations must precede rabbit.start()
  await rabbit.start();
  worker.start();
  relay.start();

  const server: Server = createServer({ log, jobs, mongo, rabbit }).listen(env.PORT, () =>
    log.info({ port: env.PORT }, 'http server listening'),
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      log.error('graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, 30_000);
    force.unref();
    try {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await worker.stop(); // aborts in-flight job and releases its lease
      await relay.stop();
      await rabbit.stop();
      await mongo.disconnect();
      log.info('shutdown complete');
      process.exit(0);
    } catch (err) {
      log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => {
    log.fatal({ err }, 'unhandledRejection');
    void shutdown('unhandledRejection');
  });
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'uncaughtException');
    void shutdown('uncaughtException');
  });
}

main().catch((err: unknown) => {
  console.error('fatal startup error', err);
  process.exit(1);
});
