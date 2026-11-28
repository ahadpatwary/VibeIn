import type { DependencyContainer } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import type { Env } from '../../config/env';
import type { Logger } from '../../core/logger/logger';
import { buildSqsConsumerConfig } from '../../infrastructure/sqs/sqs-consumer.config';
import type { Worker, WorkerModule } from '../worker';
import { loadFaststartConfig } from './faststart.config';
import { FaststartWorker } from './faststart.worker';

export const faststartModule: WorkerModule = {
  name: 'faststart',

  create(parent: DependencyContainer): Worker {
    // Fails fast (at boot) when this worker's configuration is invalid.
    const config = loadFaststartConfig();
    const env = parent.resolve<Env>(TOKENS.Env);

    // Child container: everything below sees these worker-scoped bindings, other workers never do.
    const container = parent.createChildContainer();
    container.register(TOKENS.FaststartConfig, { useValue: config });
    container.register(TOKENS.Logger, { useValue: parent.resolve<Logger>(TOKENS.Logger).child({ worker: 'faststart' }) });
    container.register(TOKENS.SqsConsumerConfig, {
      useValue: buildSqsConsumerConfig(env, {
        queueUrl: config.queueUrl,
        concurrency: config.concurrency,
        visibilityTimeoutSeconds: config.visibilityTimeoutSeconds,
      }),
    });

    return container.resolve(FaststartWorker);
  },
};
