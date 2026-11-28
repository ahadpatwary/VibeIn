import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExternalServiceError, ValidationError } from '../errors';
import { withRetry } from './withRetry';

const fast = { maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 2 };
const transient = () => new ExternalServiceError('s3', 'boom', { retryable: true });

test('retries retryable errors until success', async () => {
  let calls = 0;
  const out = await withRetry(
    async () => {
      if (++calls < 3) throw transient();
      return 'ok';
    },
    { name: 't', policy: fast },
  );
  assert.equal(out, 'ok');
  assert.equal(calls, 3);
});

test('does not retry non-retryable or unknown errors', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => { calls++; throw new ValidationError('bad'); }, { name: 't', policy: fast }),
    ValidationError,
  );
  await assert.rejects(
    withRetry(async () => { calls++; throw new TypeError('bug'); }, { name: 't', policy: fast }),
    TypeError,
  );
  assert.equal(calls, 2);
});

test('gives up after maxAttempts and rethrows the last error', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => { calls++; throw transient(); }, { name: 't', policy: fast }),
    ExternalServiceError,
  );
  assert.equal(calls, 4);
});

test('stops immediately when the signal is aborted', async () => {
  const ac = new AbortController();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        ac.abort(new Error('stop'));
        throw transient();
      },
      { name: 't', policy: { maxAttempts: 5, baseDelayMs: 50, maxDelayMs: 50 }, signal: ac.signal },
    ),
    /stop/,
  );
  assert.equal(calls, 1);
});
