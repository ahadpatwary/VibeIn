import { spawn } from 'node:child_process';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import { PermanentError, TransientError } from '../../core/errors';
import type { Logger } from '../../core/logger/logger';
import type { FaststartConfig } from './faststart.config';

export interface FfmpegRunOptions {
  /** Presigned S3 GET URL. FFmpeg reads it with HTTP range requests; nothing is downloaded up front. */
  inputUrl: string;
  outputPath: string;
  outputFormat: 'mp4' | 'mov';
  timeoutMs: number;
  signal?: AbortSignal;
}

const STDERR_TAIL_BYTES = 16 * 1024;

// Network hiccups and server side problems: worth retrying.
const TRANSIENT_PATTERNS = [
  /connection (reset|refused|timed out)/i,
  /server returned 5\d\d/i,
  /server returned 429/i,
  /input\/output error/i,
  /i\/o error/i,
  /timed out/i,
  /temporary failure/i,
  /end of file/i,
];

// The input itself is broken: retrying cannot help.
const PERMANENT_PATTERNS = [
  /moov atom not found/i,
  /invalid data found when processing input/i,
  /does not contain any stream/i,
  /server returned 404/i,
  /could not find tag for codec/i,
  /unsupported codec/i,
];

/** Strips presigned-URL credentials from anything that may reach logs or error messages. */
export const redactUrls = (text: string, inputUrl?: string): string => {
  let out = inputUrl ? text.split(inputUrl).join('[presigned-url]') : text;
  out = out.replace(/https?:\/\/[^\s'"]*X-Amz-[^\s'"]*/gi, '[presigned-url]');
  return out;
};

@injectable()
export class FfmpegRunner {
  constructor(
    @inject(TOKENS.FaststartConfig) private readonly config: FaststartConfig,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  /**
   * Stream-copies (no re-encode) the remote input into `outputPath` with the moov atom moved to the front.
   *
   * Memory stays flat: FFmpeg streams the input over HTTP. Disk: `-movflags +faststart` needs a seekable
   * output (it rewrites the file once the moov size is known), so the result is staged in a temp file.
   */
  buildArgs(options: FfmpegRunOptions): string[] {
    return [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-loglevel',
      'warning',
      // --- input options (apply to the -i below) ---
      '-rw_timeout',
      '30000000', // 30s I/O timeout (microseconds)
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '5',
      '-multiple_requests',
      '1', // keep-alive across the ranged requests
      '-i',
      options.inputUrl,
      // --- output options ---
      '-map',
      '0:v?',
      '-map',
      '0:a?',
      '-dn',
      '-sn',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      '-threads',
      '1',
      '-f',
      options.outputFormat,
      '-y',
      options.outputPath,
    ];
  }

  run(options: FfmpegRunOptions): Promise<void> {
    const startedAt = Date.now();

    return new Promise<void>((resolve, reject) => {
      if (options.signal?.aborted) return reject(abortError());

      // No shell: arguments are passed as an array, so keys/URLs can never be interpreted by a shell.
      const child = spawn(this.config.ffmpegPath, this.buildArgs(options), { stdio: ['ignore', 'ignore', 'pipe'] });

      let stderrTail = '';
      let timedOut = false;
      let aborted = false;
      let killTimer: NodeJS.Timeout | undefined;

      child.stderr.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_BYTES);
      });

      const terminate = () => {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      };

      const timeout = setTimeout(() => {
        timedOut = true;
        terminate();
      }, options.timeoutMs);

      const onAbort = () => {
        aborted = true;
        terminate();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      child.once('error', (cause) => {
        cleanup();
        // Typically ENOENT (ffmpeg not installed): a deployment problem, not a property of the message.
        reject(new Error(`Failed to start ffmpeg (${this.config.ffmpegPath}): ${cause.message}`, { cause }));
      });

      child.once('close', (code, signal) => {
        cleanup();
        const stderr = redactUrls(stderrTail.trim(), options.inputUrl);

        if (code === 0) {
          this.logger.debug({ durationMs: Date.now() - startedAt }, 'ffmpeg finished');
          return resolve();
        }
        if (aborted) return reject(abortError());
        if (timedOut) {
          return reject(new TransientError(`ffmpeg timed out after ${options.timeoutMs}ms`, { code: 'FFMPEG_TIMEOUT' }));
        }

        const context = { exitCode: code, signal, stderr };
        const message = `ffmpeg exited with ${code ?? signal}`;
        if (TRANSIENT_PATTERNS.some((p) => p.test(stderr))) {
          return reject(new TransientError(message, { code: 'FFMPEG_TRANSIENT', context }));
        }
        if (PERMANENT_PATTERNS.some((p) => p.test(stderr))) {
          return reject(new PermanentError(message, { code: 'FFMPEG_INVALID_INPUT', context }));
        }
        // Unknown failure (e.g. OOM kill): leave it to SQS redelivery and ultimately the DLQ.
        reject(new Error(`${message}: ${stderr.slice(-500)}`));
      });
    });
  }
}

const abortError = (): Error => Object.assign(new Error('ffmpeg aborted'), { name: 'AbortError' });
