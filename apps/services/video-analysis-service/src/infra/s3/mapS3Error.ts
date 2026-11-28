import { AppError, ExternalServiceError } from '../../core/errors';

const FATAL_NAMES = new Set([
  'NoSuchKey',
  'NotFound',
  'NoSuchBucket',
  'AccessDenied',
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'InvalidBucketName',
]);

export function mapS3Error(err: unknown, context: Record<string, unknown> = {}): AppError {
  if (err instanceof AppError) return err;
  const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const status = e.$metadata?.httpStatusCode;
  const fatal =
    (e.name !== undefined && FATAL_NAMES.has(e.name)) ||
    (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429);
  return new ExternalServiceError('s3', e.message ?? 'S3 request failed', {
    retryable: !fatal, // 5xx, throttling, timeouts and network errors (no status) are retryable
    cause: err,
    context: { ...context, status, s3ErrorName: e.name },
  });
}
