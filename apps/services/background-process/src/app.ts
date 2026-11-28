import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from './core/logger/logger';
import { createErrorHandler } from './http/middlewares/error-handler';
import { notFoundHandler } from './http/middlewares/not-found';
import { createHealthRouter, type HealthDeps } from './http/routes/health.routes';

export interface AppDeps extends HealthDeps {
  logger: Logger;
}

/** The HTTP surface of the host: health probes today, admin/metrics endpoints tomorrow. */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));

  app.use('/health', createHealthRouter(deps));

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));
  return app;
}
