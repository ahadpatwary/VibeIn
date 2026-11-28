import { isRetryable } from '../errors';

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  factor?: number;
}

export interface RetryInfo {
  name: string;
  attempt: number;
  delayMs: number;
  error: unknown;
}

export interface RetryOptions {
  name: string;
  policy: RetryPolicy;
  signal?: AbortSignal;
  shouldRetry?: (err: unknown) => boolean;
  onRetry?: (info: RetryInfo) => void;
}

/** Equal-jitter exponential backoff: half fixed, half random. Avoids both thundering herds and near-zero waits. */
export function computeBackoff(attempt: number, policy: RetryPolicy): number {
  const exp = Math.min(policy.maxDelayMs, policy.baseDelayMs * (policy.factor ?? 2) ** (attempt - 1));
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

/** Resolves after `ms`; rejects with `signal.reason` if aborted first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs `fn`, retrying only errors that are explicitly retryable (AppError.retryable).
 * Unknown errors are NOT retried: they are more likely bugs than blips.
 */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const shouldRetry = opts.shouldRetry ?? isRetryable;
  for (let attempt = 1; ; attempt++) {
    opts.signal?.throwIfAborted();
    try {
      return await fn(attempt);
    } catch (error) {
      if (!shouldRetry(error) || attempt >= opts.policy.maxAttempts) throw error;
      const delayMs = computeBackoff(attempt, opts.policy);
      opts.onRetry?.({ name: opts.name, attempt, delayMs, error });
      await sleep(delayMs, opts.signal);
    }
  }
}
