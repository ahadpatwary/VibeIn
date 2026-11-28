import { tmpdir } from 'node:os';
import { z } from 'zod';
import { csvFromEnv, parseEnv } from '../../config/env-helpers';

const schema = z.object({
  FASTSTART_QUEUE_URL: z.string().min(1),
  /** Videos processed in parallel by this process. Each one needs temp disk space equal to its size. */
  FASTSTART_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(1),
  /** Must exceed the longest expected job between two heartbeats; the heartbeat extends it while working. */
  FASTSTART_VISIBILITY_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(43_200).default(300),
  FASTSTART_ALLOWED_EXTENSIONS: csvFromEnv('mp4,m4v,mov,m4a'),

  FASTSTART_FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FASTSTART_FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(2 * 60 * 60 * 1_000),
  /** In-process retries for transient FFmpeg failures (network drops while reading from S3). */
  FASTSTART_FFMPEG_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  FASTSTART_PRESIGN_EXPIRES_SECONDS: z.coerce.number().int().min(60).max(604_800).default(3 * 60 * 60),

  FASTSTART_TMP_DIR: z.string().min(1).default(tmpdir()),
  FASTSTART_UPLOAD_PART_SIZE_MB: z.coerce.number().int().min(5).max(512).default(16),
  FASTSTART_UPLOAD_QUEUE_SIZE: z.coerce.number().int().min(1).max(16).default(4),
});

export interface FaststartConfig {
  queueUrl: string;
  concurrency: number;
  visibilityTimeoutSeconds: number;
  allowedExtensions: string[];
  ffmpegPath: string;
  ffmpegTimeoutMs: number;
  ffmpegMaxRetries: number;
  presignExpiresSeconds: number;
  tmpDir: string;
  uploadPartSizeBytes: number;
  uploadQueueSize: number;
}

export function loadFaststartConfig(source: NodeJS.ProcessEnv = process.env): FaststartConfig {
  const env = parseEnv(schema, source, 'faststart worker');
  return {
    queueUrl: env.FASTSTART_QUEUE_URL,
    concurrency: env.FASTSTART_CONCURRENCY,
    visibilityTimeoutSeconds: env.FASTSTART_VISIBILITY_TIMEOUT_SECONDS,
    allowedExtensions: env.FASTSTART_ALLOWED_EXTENSIONS.map((e) => e.replace(/^\./, '').toLowerCase()),
    ffmpegPath: env.FASTSTART_FFMPEG_PATH,
    ffmpegTimeoutMs: env.FASTSTART_FFMPEG_TIMEOUT_MS,
    ffmpegMaxRetries: env.FASTSTART_FFMPEG_MAX_RETRIES,
    presignExpiresSeconds: env.FASTSTART_PRESIGN_EXPIRES_SECONDS,
    tmpDir: env.FASTSTART_TMP_DIR,
    uploadPartSizeBytes: env.FASTSTART_UPLOAD_PART_SIZE_MB * 1024 * 1024,
    uploadQueueSize: env.FASTSTART_UPLOAD_QUEUE_SIZE,
  };
}
