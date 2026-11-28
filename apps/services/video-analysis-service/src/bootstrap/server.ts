import express, { type ErrorRequestHandler, type Express } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../core/errors';
import type { Logger } from '../core/logger/logger';
import type { MongooseClient } from '../infra/mongo/MongooseClient';
import type { RabbitMqClient } from '../infra/rabbitmq/RabbitMqClient';
import { buildAnalysisRouter } from '../modules/analysis/http/analysis.routes';
import type { JobRepository } from '../modules/analysis/repositories/JobRepository';

export interface ServerDeps {
  log: Logger;
  jobs: JobRepository;
  mongo: MongooseClient;
  rabbit: RabbitMqClient;
}

export function createServer({ log, jobs, mongo, rabbit }: ServerDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health/live', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/health/ready', (_req, res) => {
    const checks = { mongo: mongo.isReady(), rabbitmq: rabbit.isReady() };
    res.status(checks.mongo && checks.rabbitmq ? 200 : 503).json(checks);
  });

  app.use('/v1/analysis', buildAnalysisRouter(jobs));

  app.use((_req, res) => void res.status(404).json({ error: 'NOT_FOUND' }));

  // Express 5 forwards rejected async handlers here. Never leak internals to clients.
  const onError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'VALIDATION_FAILED', issues: err.issues.map((i) => ({ path: i.path, message: i.message })) });
      return;
    }
    if (err instanceof AppError) {
      log.error({ err }, 'request failed');
      res.status(err.retryable ? 503 : 500).json({ error: err.code });
      return;
    }
    log.error({ err }, 'unexpected request error');
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  };
  app.use(onError);

  return app;
}
