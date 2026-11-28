import type { RetryPolicy } from './withRetry';

/** Per-dependency retry budgets. Each step retries on its own, never the whole loop. */
export const RETRY = {
  mongo: { maxAttempts: 5, baseDelayMs: 200, maxDelayMs: 5_000 },
  mongoConnect: { maxAttempts: 10, baseDelayMs: 500, maxDelayMs: 10_000 },
  s3: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 15_000 },
  ffprobe: { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 15_000 },
  ffmpeg: { maxAttempts: 4, baseDelayMs: 2_000, maxDelayMs: 30_000 },
  whisper: { maxAttempts: 5, baseDelayMs: 2_000, maxDelayMs: 60_000 },
  llm: { maxAttempts: 4, baseDelayMs: 2_000, maxDelayMs: 60_000 },
  rabbitPublish: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 10_000 },
  rabbitConnect: { maxAttempts: Number.POSITIVE_INFINITY, baseDelayMs: 1_000, maxDelayMs: 30_000 },
} as const satisfies Record<string, RetryPolicy>;
