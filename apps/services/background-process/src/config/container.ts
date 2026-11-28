import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { createLogger, type Logger } from '../core/logger/logger';
import { createS3Client, createSqsClient } from '../infrastructure/aws/aws-clients';
import { MongoConnection } from '../infrastructure/database/mongo.connection';
import { workerRegistry } from '../workers/registry';
import { WorkerManager } from '../workers/worker-manager';
import type { Worker } from '../workers/worker';
import type { Env } from './env';
import { TOKENS } from './tokens';

/**
 * Composition root: the only place that wires concrete implementations together.
 * Classes marked @injectable() that are not registered here are simply constructed on demand.
 */
export function buildContainer(env: Env): DependencyContainer {
  const container = rootContainer.createChildContainer();

  const logger: Logger = createLogger({
    level: env.LOG_LEVEL,
    serviceName: env.SERVICE_NAME,
    pretty: env.NODE_ENV === 'development',
  });

  container.register(TOKENS.Env, { useValue: env });
  container.register(TOKENS.Logger, { useValue: logger });
  container.register(TOKENS.SqsClient, { useValue: createSqsClient(env) });
  container.register(TOKENS.S3Client, { useValue: createS3Client(env) });

  container.registerSingleton(MongoConnection);
  container.registerSingleton(WorkerManager);

  // Workers are created lazily, when WorkerManager is first resolved.
  container.register<Worker[]>(TOKENS.Workers, {
    useFactory: (c) =>
      env.WORKERS.map((name) => {
        const module = workerRegistry.get(name);
        if (!module) {
          throw new Error(`Unknown worker "${name}". Available workers: ${[...workerRegistry.keys()].join(', ')}`);
        }
        return module.create(c);
      }),
  });

  return container;
}
