export type ExternalService = 'mongo' | 's3' | 'ffmpeg' | 'whisper' | 'llm' | 'rabbitmq';

export interface AppErrorOptions {
  cause?: unknown;
  context?: Record<string, unknown>;
}

/** Base class for every error we raise on purpose. `retryable` drives withRetry and job-level handling. */
export abstract class AppError extends Error {
  abstract readonly code: string;
  abstract readonly retryable: boolean;
  readonly context: Record<string, unknown>;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.context = options.context ?? {};
  }
}

/** A dependency (DB, S3, ffmpeg, OpenAI...) failed. `retryable` says whether trying again can help. */
export class ExternalServiceError extends AppError {
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    readonly service: ExternalService,
    message: string,
    options: AppErrorOptions & { retryable: boolean },
  ) {
    super(message, options);
    this.retryable = options.retryable;
    this.code = `${service.toUpperCase()}_${options.retryable ? 'TRANSIENT' : 'FATAL'}`;
  }
}

export class DuplicateKeyError extends AppError {
  readonly code = 'DUPLICATE_KEY';
  readonly retryable = false;
}

export class ValidationError extends AppError {
  readonly code = 'VALIDATION_FAILED';
  readonly retryable = false;
}

/** A broken invariant (e.g. no forward progress). A bug or corrupt input, never worth retrying. */
export class InvariantError extends AppError {
  readonly code = 'INVARIANT_VIOLATED';
  readonly retryable = false;
}

/** This worker no longer owns the job (lease expired or taken over). Must stop touching the job. */
export class LeaseLostError extends AppError {
  readonly code = 'LEASE_LOST';
  readonly retryable = false;
  constructor(videoId: string) {
    super(`Lease lost for video ${videoId}`, { context: { videoId } });
  }
}

/** Work was cancelled on purpose (graceful shutdown). */
export class JobAbortedError extends AppError {
  readonly code = 'JOB_ABORTED';
  readonly retryable = false;
}

export const isRetryable = (err: unknown): boolean => err instanceof AppError && err.retryable;

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
