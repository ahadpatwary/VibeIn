import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    PORT: z.coerce.number().int().positive().default(3000),

    MONGO_URI: z.string().min(1),

    RABBITMQ_URL: z.string().min(1),
    RABBITMQ_REQUEST_QUEUE: z.string().min(1).default('video.analysis.requested'),
    RABBITMQ_NOTIFICATION_QUEUE: z.string().min(1).default('video.analysis.notifications'),
    RABBITMQ_PREFETCH: z.coerce.number().int().positive().default(10),

    AWS_REGION: z.string().min(1),
    AWS_ENDPOINT_URL: z.string().url().optional(),
    S3_SOURCE_BUCKET: z.string().min(1),
    S3_ANALYSIS_BUCKET: z.string().min(1),

    OPENAI_API_KEY: z.string().min(1),
    WHISPER_MODEL: z.string().min(1).default('whisper-1'),
    WHISPER_LANGUAGE: z.string().min(2).optional(),
    ANALYSIS_MODEL: z.string().min(1).default('gpt-4o-mini'),

    FFMPEG_PATH: z.string().default('ffmpeg'),
    FFPROBE_PATH: z.string().default('ffprobe'),
    FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),

    CHUNK_SEC: z.coerce.number().int().min(60).max(900).default(300),
    OVERLAP_SEC: z.coerce.number().min(0).max(30).default(2),

    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
    WORKER_POLL_MS: z.coerce.number().int().positive().default(5_000),
    LEASE_MS: z.coerce.number().int().positive().default(60_000),
    HEARTBEAT_MS: z.coerce.number().int().positive().default(15_000),
    MAX_JOB_FAILURES: z.coerce.number().int().positive().default(5),

    OUTBOX_POLL_MS: z.coerce.number().int().positive().default(2_000),
  })
  .refine((e) => e.HEARTBEAT_MS * 2 <= e.LEASE_MS, {
    message: 'HEARTBEAT_MS must be at most half of LEASE_MS',
    path: ['HEARTBEAT_MS'],
  });

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}
