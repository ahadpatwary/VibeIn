import { Router } from 'express';
import type { MongoConnection } from '../../infrastructure/database/mongo.connection';
import type { WorkerManager } from '../../workers/worker-manager';

export interface HealthDeps {
  mongo: MongoConnection;
  workers: WorkerManager;
}

export function createHealthRouter({ mongo, workers }: HealthDeps): Router {
  const router = Router();

  // Liveness: the process is up and the event loop responds. Never depends on external systems,
  // otherwise a Mongo outage would make the orchestrator restart healthy pods.
  router.get('/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Readiness: Mongo connected, all configured workers polling, not shutting down.
  router.get('/ready', (_req, res) => {
    const checks = { mongo: mongo.isReady(), workers: workers.isHealthy() };
    const ready = checks.mongo && checks.workers;
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable', checks, workers: workers.status() });
  });

  return router;
}
