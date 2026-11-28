import { isTransient } from '../errors/classify';
import { backoffDelay } from './backoff';
import { sleep } from './sleep';

export interface RetryOptions {
  /** Additional attempts after the first one (retries: 2 => up to 3 attempts). */
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Defaults to retrying only transient errors. */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onRetry?: (info: { err: unknown; attempt: number; delayMs: number }) => void;
  /** Aborting stops further retries and cuts the current backoff short. */
  signal?: AbortSignal;
}

export const DEFAULT_RETRY: Pick<RetryOptions, 'retries' | 'baseDelayMs' | 'maxDelayMs'> = {
  retries: 3,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
};

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, options: Partial<RetryOptions> = {}): Promise<T> {
  const opts = { ...DEFAULT_RETRY, ...options };
  const shouldRetry = opts.shouldRetry ?? ((err: unknown) => isTransient(err));

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt > opts.retries || opts.signal?.aborted || !shouldRetry(err, attempt)) throw err;
      const delayMs = backoffDelay(attempt, opts.baseDelayMs, opts.maxDelayMs);
      opts.onRetry?.({ err, attempt, delayMs });
      await sleep(delayMs, opts.signal);
      if (opts.signal?.aborted) throw err;
    }
  }
}
