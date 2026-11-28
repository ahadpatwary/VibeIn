import { AppError, ExternalServiceError, JobAbortedError } from '../../core/errors';

const NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET']);
const TRANSIENT_NAMES = new Set([
  'APIConnectionError',
  'APIConnectionTimeoutError',
  'TimeoutError',
  'OutputParserException', // model returned malformed structured output: a re-ask usually fixes it
]);
const FATAL_CODES = new Set(['insufficient_quota', 'invalid_api_key', 'model_not_found', 'context_length_exceeded']);

interface ErrLike {
  name?: string;
  message?: string;
  status?: number;
  code?: string;
  response?: { status?: number };
  cause?: ErrLike;
}

/**
 * Shared by the OpenAI SDK (Whisper) and LangChain (LLM), which wraps the SDK's errors.
 * 429 is retryable EXCEPT when it means "out of quota", which no amount of waiting fixes.
 */
export function mapOpenAiError(err: unknown, service: 'whisper' | 'llm', context: Record<string, unknown> = {}): AppError {
  if (err instanceof AppError) return err;
  const e = (err ?? {}) as ErrLike;
  if (e.name === 'APIUserAbortError' || e.name === 'AbortError') return new JobAbortedError('aborted', { cause: err });

  const status = e.status ?? e.response?.status ?? e.cause?.status;
  const code = e.code ?? e.cause?.code;
  let retryable: boolean;
  if (code && FATAL_CODES.has(code)) retryable = false;
  else if (status !== undefined) retryable = status === 408 || status === 409 || status === 429 || status >= 500;
  else
    retryable =
      (e.name !== undefined && TRANSIENT_NAMES.has(e.name)) ||
      (code !== undefined && NETWORK_CODES.has(code)) ||
      /fetch failed|terminated|socket hang up/i.test(e.message ?? '');

  return new ExternalServiceError(service, e.message ?? `${service} request failed`, {
    retryable,
    cause: err,
    context: { ...context, status, code },
  });
}
