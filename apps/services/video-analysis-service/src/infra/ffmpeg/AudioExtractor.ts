import { spawn } from 'node:child_process';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import { ExternalServiceError, JobAbortedError } from '../../core/errors';
import { S3Service } from '../s3/S3Service';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // OpenAI upload limit
const MAX_STDERR_CHARS = 4_000;

interface ProcResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

const FATAL_STDERR =
  /(HTTP error 4\d\d)|(Server returned 4\d\d)|Invalid data found|moov atom not found|does not contain any stream|Output file is empty|Protocol not found/i;

/** Both ffmpeg and ffprobe read the video straight from S3 via HTTP range requests: nothing is downloaded to disk. */
@injectable()
export class AudioExtractor {
  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.S3) private readonly s3: S3Service,
  ) {}

  async probeDurationSec(sourceKey: string, signal?: AbortSignal): Promise<number> {
    const url = await this.s3.presignSource(sourceKey);
    const res = await this.run(
      this.env.FFPROBE_PATH,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', url],
      60_000,
      1024,
      signal,
    );
    const duration = Number.parseFloat(res.stdout.toString('utf8').trim());
    if (res.code !== 0 || !Number.isFinite(duration) || duration <= 0) {
      throw this.classify(res, 'ffprobe could not read a valid duration', { sourceKey });
    }
    return duration;
  }

  /** Mono 16 kHz 32 kbps MP3 (~1.2 MB per 5 min): tiny, and exactly what speech models need. */
  async extract(sourceKey: string, startSec: number, durationSec: number, signal?: AbortSignal): Promise<Buffer> {
    const url = await this.s3.presignSource(sourceKey);
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-rw_timeout', '30000000',
      '-ss', startSec.toFixed(3), '-t', durationSec.toFixed(3),
      '-i', url,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k',
      '-f', 'mp3', 'pipe:1',
    ];
    const res = await this.run(this.env.FFMPEG_PATH, args, this.env.FFMPEG_TIMEOUT_MS, MAX_AUDIO_BYTES, signal);
    if (res.code !== 0) throw this.classify(res, 'ffmpeg failed', { sourceKey, startSec, durationSec });
    if (res.stdout.length === 0) {
      throw new ExternalServiceError('ffmpeg', 'ffmpeg produced no audio', {
        retryable: false,
        context: { sourceKey, startSec, durationSec },
      });
    }
    return res.stdout;
  }

  private classify(res: ProcResult, message: string, context: Record<string, unknown>): ExternalServiceError {
    const fatal = FATAL_STDERR.test(res.stderr);
    return new ExternalServiceError('ffmpeg', `${message}: ${res.stderr.slice(-300).trim()}`, {
      retryable: !fatal,
      context: { ...context, exitCode: res.code },
    });
  }

  private run(
    cmd: string,
    args: string[],
    timeoutMs: number,
    maxStdoutBytes: number,
    signal?: AbortSignal,
  ): Promise<ProcResult> {
    return new Promise<ProcResult>((resolve, reject) => {
      if (signal?.aborted) return reject(new JobAbortedError('aborted before spawn'));
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let outBytes = 0;
      let stderr = '';
      let settled = false;
      let failure: Error | null = null;

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const kill = (err: Error): void => {
        failure ??= err;
        child.kill('SIGKILL');
      };
      const onAbort = (): void => kill(new JobAbortedError('aborted'));
      const timer = setTimeout(
        () => kill(new ExternalServiceError('ffmpeg', `${cmd} timed out after ${timeoutMs}ms`, { retryable: true })),
        timeoutMs,
      );
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (b: Buffer) => {
        outBytes += b.length;
        if (outBytes > maxStdoutBytes) {
          kill(new ExternalServiceError('ffmpeg', 'output exceeded size limit', { retryable: false }));
          return;
        }
        out.push(b);
      });
      child.stderr.on('data', (b: Buffer) => {
        if (stderr.length < MAX_STDERR_CHARS) stderr += b.toString('utf8');
      });
      child.on('error', (err: NodeJS.ErrnoException) =>
        finish(() =>
          reject(
            new ExternalServiceError('ffmpeg', `failed to spawn ${cmd}: ${err.message}`, {
              retryable: false,
              cause: err,
            }),
          ),
        ),
      );
      child.on('close', (code) =>
        finish(() => (failure ? reject(failure) : resolve({ code, stdout: Buffer.concat(out), stderr }))),
      );
    });
  }
}
