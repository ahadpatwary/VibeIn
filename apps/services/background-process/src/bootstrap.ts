import type { Server } from 'node:http';
import { createApp } from './app';
import { buildContainer } from './config/container';
import { loadEnv } from './config/env';
import { TOKENS } from './config/tokens';
import type { Logger } from './core/logger/logger';
import { MongoConnection } from './infrastructure/database/mongo.connection';
import { WorkerManager } from './workers/worker-manager';

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections();
  });

export async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const container = buildContainer(env);
  const logger = container.resolve<Logger>(TOKENS.Logger);
  const mongo = container.resolve(MongoConnection);
  // Resolving the manager builds every configured worker, so bad worker config fails here, before anything starts.
  const workers = container.resolve(WorkerManager);

  let shuttingDown = false;
  let server: Server | undefined;

  const shutdown = async (reason: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, 'Shutting down');

    // Hard stop in case something hangs (the orchestrator would SIGKILL us anyway).
    const force = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, env.SHUTDOWN_TIMEOUT_MS + 15_000);
    force.unref();

    try {
      await workers.stop(env.SHUTDOWN_TIMEOUT_MS); // readiness flips to 503 immediately, in-flight jobs drain
      if (server) await closeServer(server);
      await mongo.disconnect();
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      exitCode = 1;
    }
    logger.info('Shutdown complete');
    process.exit(exitCode);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => {
    logger.fatal({ err }, 'Unhandled promise rejection');
    void shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    void shutdown('uncaughtException', 1);
  });

  await mongo.connect();

  const app = createApp({ logger, mongo, workers });
  server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(env.PORT, () => resolve(s));
    s.once('error', reject);
  });
  logger.info({ port: env.PORT, workers: env.WORKERS }, 'HTTP server listening');

  workers.start((worker, err) => {
    logger.fatal({ err, worker }, 'Worker crashed');
    void shutdown('workerCrash', 1);
  });
}
