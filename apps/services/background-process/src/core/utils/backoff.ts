/**
 * Exponential backoff with "equal jitter": half of the delay is fixed,
 * half is random. Avoids thundering herds while keeping a sane lower bound.
 *
 * @param attempt 1-based attempt number (1 => ~base)
 */
export const backoffDelay = (attempt: number, baseMs: number, maxMs: number): number => {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(exp / 2 + Math.random() * (exp / 2));
};
