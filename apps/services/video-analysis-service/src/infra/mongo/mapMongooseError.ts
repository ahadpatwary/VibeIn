import { AppError, DuplicateKeyError, ExternalServiceError } from '../../core/errors';

const TRANSIENT_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongooseServerSelectionError',
  'MongoNotConnectedError',
  'MongoPoolClearedError',
  'MongoTopologyClosedError',
]);

const hasLabel = (err: Error, label: string): boolean => {
  const fn = (err as { hasErrorLabel?: (l: string) => boolean }).hasErrorLabel;
  return typeof fn === 'function' && fn.call(err, label);
};

/** Translates driver/mongoose errors into our hierarchy so callers never see library internals. */
export function mapMongooseError(err: unknown, context: Record<string, unknown> = {}): AppError {
  if (err instanceof AppError) return err;
  if (!(err instanceof Error)) {
    return new ExternalServiceError('mongo', String(err), { retryable: false, context });
  }
  if ((err as { code?: number }).code === 11000) {
    return new DuplicateKeyError(err.message, { cause: err, context });
  }
  const transient =
    TRANSIENT_NAMES.has(err.name) ||
    hasLabel(err, 'TransientTransactionError') ||
    hasLabel(err, 'UnknownTransactionCommitResult') ||
    hasLabel(err, 'RetryableWriteError');
  return new ExternalServiceError('mongo', err.message, { retryable: transient, cause: err, context });
}
