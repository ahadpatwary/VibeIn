import type { Env } from '../../config/env';

export interface SqsConsumerConfig {
  queueUrl: string;
  waitTimeSeconds: number; // long polling, max 20
  maxMessages: number; // max 10 (equals the worker concurrency)
  visibilityTimeoutSeconds: number; // extended by a heartbeat while a message is processed
  minPollIntervalMs: number; // hard floor between the START of two poll cycles
  idleBackoffBaseMs: number; // empty receive backoff
  idleBackoffMaxMs: number;
  errorBackoffBaseMs: number; // failed poll backoff
  errorBackoffMaxMs: number;
}

export interface WorkerQueueOptions {
  queueUrl: string;
  concurrency: number;
  visibilityTimeoutSeconds: number;
}

export function buildSqsConsumerConfig(env: Env, options: WorkerQueueOptions): SqsConsumerConfig {
  return {
    queueUrl: options.queueUrl,
    waitTimeSeconds: env.SQS_WAIT_TIME_SECONDS,
    maxMessages: Math.min(10, Math.max(1, options.concurrency)),
    visibilityTimeoutSeconds: options.visibilityTimeoutSeconds,
    minPollIntervalMs: env.SQS_MIN_POLL_INTERVAL_MS,
    idleBackoffBaseMs: env.SQS_IDLE_BACKOFF_BASE_MS,
    idleBackoffMaxMs: env.SQS_IDLE_BACKOFF_MAX_MS,
    errorBackoffBaseMs: env.SQS_ERROR_BACKOFF_BASE_MS,
    errorBackoffMaxMs: env.SQS_ERROR_BACKOFF_MAX_MS,
  };
}
