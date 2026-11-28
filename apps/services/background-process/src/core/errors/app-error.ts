/**
 * - transient: retrying (now or later) can succeed (network, 5xx, lock contention)
 * - permanent: retrying can never succeed (corrupt input, object deleted)
 * - unknown:   not classified; treated as "retry later" so the message ends in the DLQ
 */
export type ErrorKind = 'transient' | 'permanent' | 'unknown';

export interface AppErrorOptions {
  code?: string;
  cause?: unknown;
  context?: Record<string, unknown>;
}

export abstract class AppError extends Error {
  abstract readonly kind: ErrorKind;
  readonly code: string;
  readonly context?: Record<string, unknown>;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.code = options.code ?? 'APP_ERROR';
    this.context = options.context;
  }
}

export class TransientError extends AppError {
  readonly kind = 'transient' as const;
}

export class PermanentError extends AppError {
  readonly kind = 'permanent' as const;
}
