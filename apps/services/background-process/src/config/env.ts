import { z } from 'zod';
import { boolFromEnv, csvFromEnv, parseEnv } from './env-helpers';

/**
 * Shared / infrastructure settings only.
 * Worker specific settings live next to the worker (see workers/faststart/faststart.config.ts)
 * so adding a worker never touches this file.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('express-workers'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  MONGODB_URI: z.string().min(1),
  MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).default(10),

  AWS_REGION: z.string().min(1),
  S3_FORCE_PATH_STYLE: boolFromEnv(false),

  /** Which workers this process runs, e.g. WORKERS=faststart,thumbnail */
  WORKERS: csvFromEnv('faststart'),

  // SQS polling behaviour (shared by all consumers)
  SQS_WAIT_TIME_SECONDS: z.coerce.number().int().min(0).max(20).default(20),
  SQS_MIN_POLL_INTERVAL_MS: z.coerce.number().int().min(0).default(1_000),
  SQS_IDLE_BACKOFF_BASE_MS: z.coerce.number().int().min(0).default(1_000),
  SQS_IDLE_BACKOFF_MAX_MS: z.coerce.number().int().min(0).default(15_000),
  SQS_ERROR_BACKOFF_BASE_MS: z.coerce.number().int().min(0).default(2_000),
  SQS_ERROR_BACKOFF_MAX_MS: z.coerce.number().int().min(0).default(60_000),

  // Inbox pattern
  INBOX_LEASE_SECONDS: z.coerce.number().int().min(10).default(300),
  INBOX_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
});

export type Env = z.output<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => parseEnv(schema, source, 'environment');
