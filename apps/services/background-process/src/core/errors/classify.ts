import { AppError, type ErrorKind } from './app-error';

interface AwsLikeError {
  name?: string;
  code?: string;
  $retryable?: unknown;
  $metadata?: { httpStatusCode?: number };
}

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ESOCKETTIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const TRANSIENT_AWS_NAMES = new Set([
  'RequestTimeout',
  'RequestTimeoutException',
  'TimeoutError',
  'ThrottlingException',
  'Throttling',
  'SlowDown',
  'ServiceUnavailable',
  'InternalError',
  'RequestLimitExceeded',
  'OverLimit',
  'ConditionalRequestConflict', // S3 409: concurrent conditional write, safe to retry
]);

// Nothing to retry: the object/bucket is gone or in an unreadable storage state.
const PERMANENT_AWS_NAMES = new Set(['NoSuchKey', 'NotFound', 'NoSuchBucket', 'InvalidObjectState']);

const TRANSIENT_MONGO_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongooseServerSelectionError',
  'MongoPoolClearedError',
  'MongoPoolClosedError',
  'MongoTopologyClosedError',
]);

/** Classifies any thrown value. Never throws. */
export function classifyError(err: unknown): ErrorKind {
  if (err instanceof AppError) return err.kind;
  if (typeof err !== 'object' || err === null) return 'unknown';

  const e = err as AwsLikeError & { hasErrorLabel?: (label: string) => boolean };
  const name = e.name ?? '';

  if (name === 'AbortError') return 'transient'; // aborted by shutdown: leave the message for another worker
  if (e.code && NETWORK_CODES.has(e.code)) return 'transient';
  if (TRANSIENT_MONGO_NAMES.has(name)) return 'transient';
  if (typeof e.hasErrorLabel === 'function') {
    if (e.hasErrorLabel('TransientTransactionError') || e.hasErrorLabel('RetryableWriteError')) return 'transient';
  }

  if (e.$metadata || e.$retryable !== undefined) {
    if (PERMANENT_AWS_NAMES.has(name)) return 'permanent';
    const status = e.$metadata?.httpStatusCode;
    if (e.$retryable || TRANSIENT_AWS_NAMES.has(name)) return 'transient';
    if (status !== undefined && (status >= 500 || status === 429 || status === 408)) return 'transient';
    if (status === 404) return 'permanent';
  }

  return 'unknown';
}

export const isTransient = (err: unknown): boolean => classifyError(err) === 'transient';
export const isPermanent = (err: unknown): boolean => classifyError(err) === 'permanent';
