import { describe, expect, it, vi } from 'vitest';
import { PermanentError, TransientError, classifyError } from '../src/core/errors';
import { withRetry } from '../src/core/utils/retry';

const fast = { baseDelayMs: 1, maxDelayMs: 2 };

describe('withRetry', () => {
  it('retries transient errors until success', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new TransientError('x')).mockRejectedValueOnce(new TransientError('x')).mockResolvedValue('ok');
    await expect(withRetry(fn, { retries: 3, ...fast })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry permanent errors', async () => {
    const fn = vi.fn().mockRejectedValue(new PermanentError('bad input'));
    await expect(withRetry(fn, { retries: 3, ...fast })).rejects.toBeInstanceOf(PermanentError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the configured number of retries', async () => {
    const fn = vi.fn().mockRejectedValue(new TransientError('still down'));
    await expect(withRetry(fn, { retries: 2, ...fast })).rejects.toBeInstanceOf(TransientError);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('stops retrying once the signal is aborted', async () => {
    const controller = new AbortController();
    const fn = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new TransientError('x');
    });
    await expect(withRetry(fn, { retries: 5, ...fast, signal: controller.signal })).rejects.toBeInstanceOf(TransientError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('classifyError', () => {
  it('classifies AWS and network errors', () => {
    expect(classifyError(Object.assign(new Error('x'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }))).toBe('permanent');
    expect(classifyError(Object.assign(new Error('x'), { name: 'InternalError', $metadata: { httpStatusCode: 500 } }))).toBe('transient');
    expect(classifyError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe('transient');
    expect(classifyError(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe('transient');
    expect(classifyError(new Error('boom'))).toBe('unknown');
  });
});
