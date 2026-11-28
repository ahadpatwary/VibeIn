import os from 'node:os';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../../config/env';
import { TOKENS } from '../../../config/tokens';
import { AppError, JobAbortedError, LeaseLostError, errorMessage } from '../../../core/errors';
import type { Logger } from '../../../core/logger/logger';
import { RETRY } from '../../../core/retry/policies';
import { sleep, withRetry, type RetryInfo, type RetryPolicy } from '../../../core/retry/withRetry';
import { AudioExtractor } from '../../../infra/ffmpeg/AudioExtractor';
import { S3Service } from '../../../infra/s3/S3Service';
import { PipelineRunner, type RunnableJob } from '../pipeline/PipelineRunner';
import { JobRepository, type JobRecord } from '../repositories/JobRepository';

/**
 * Claims jobs from MongoDB (not from RabbitMQ), so a multi-hour video never holds an unacked message.
 * Crash safety = lease expiry: if this process dies, another instance reclaims the job and resumes from the checkpoint.
 */
@injectable()
export class JobWorker {
  private running = false;
  private readonly loops: Promise<void>[] = [];
  private readonly stopper = new AbortController();
  private readonly active = new Map<string, AbortController>();
  private readonly idPrefix = `${os.hostname()}:${process.pid}`;

  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly log: Logger,
    @inject(TOKENS.JobRepository) private readonly jobs: JobRepository,
    @inject(TOKENS.PipelineRunner) private readonly runner: PipelineRunner,
    @inject(TOKENS.AudioExtractor) private readonly extractor: AudioExtractor,
    @inject(TOKENS.S3) private readonly s3: S3Service,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    for (let i = 0; i < this.env.WORKER_CONCURRENCY; i++) {
      this.loops.push(this.loop(`${this.idPrefix}#${i}`));
    }
    this.log.info({ concurrency: this.env.WORKER_CONCURRENCY }, 'job worker started');
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopper.abort();
    for (const ac of this.active.values()) ac.abort(new JobAbortedError('worker shutting down'));
    await Promise.allSettled(this.loops);
  }

  private async loop(workerId: string): Promise<void> {
    while (this.running) {
      try {
        const job = await this.jobs.claimNext(workerId, this.env.LEASE_MS);
        if (!job) {
          await sleep(this.env.WORKER_POLL_MS * (0.75 + Math.random() * 0.5), this.stopper.signal).catch(() => undefined);
          continue;
        }
        await this.process(job, workerId);
      } catch (err) {
        // DB down etc. Never let the loop die; the lease protects any half-owned job.
        this.log.error({ err, workerId }, 'worker loop error');
        await sleep(this.env.WORKER_POLL_MS, this.stopper.signal).catch(() => undefined);
      }
    }
  }

  private async process(job: JobRecord, workerId: string): Promise<void> {
    const { videoId } = job;
    const log = this.log.child({ videoId, workerId });
    const ac = new AbortController();
    this.active.set(videoId, ac);

    const heartbeat = setInterval(() => {
      this.jobs
        .heartbeat(videoId, workerId, this.env.LEASE_MS)
        .then((owned) => {
          if (!owned) ac.abort(new LeaseLostError(videoId));
        })
        .catch((err: unknown) => log.warn({ err }, 'heartbeat failed (lease may expire)'));
    }, this.env.HEARTBEAT_MS);

    try {
      const runnable = await this.prepare(job, workerId, ac.signal);
      await this.runner.run(runnable, workerId, ac.signal);
      log.info('job completed');
    } catch (err) {
      await this.handleFailure(job, workerId, ac.signal, err, log);
    } finally {
      clearInterval(heartbeat);
      this.active.delete(videoId);
    }
  }

  /** First run only: verify the source exists and learn the duration (needed to know the last chunk). */
  private async prepare(job: JobRecord, workerId: string, signal: AbortSignal): Promise<RunnableJob> {
    if (job.durationSec !== null && job.durationSec > 0) return { ...job, durationSec: job.durationSec };

    const retry = (name: string, policy: RetryPolicy) => ({
      name,
      policy,
      signal,
      onRetry: (i: RetryInfo) =>
        this.log.warn({ videoId: job.videoId, step: name, attempt: i.attempt, err: i.error }, 'step retry'),
    });
    await withRetry(() => this.s3.assertSourceExists(job.s3Key, signal), retry('s3.head', RETRY.s3));
    const durationSec = await withRetry(
      () => this.extractor.probeDurationSec(job.s3Key, signal),
      retry('ffprobe', RETRY.ffprobe),
    );
    await this.jobs.setDuration(job.videoId, workerId, durationSec);
    return { ...job, durationSec };
  }

  private async handleFailure(
    job: JobRecord,
    workerId: string,
    signal: AbortSignal,
    err: unknown,
    log: Logger,
  ): Promise<void> {
    const { videoId } = job;
    const reason = signal.aborted ? signal.reason : err;

    if (err instanceof LeaseLostError || reason instanceof LeaseLostError) {
      log.warn('lease lost, another worker owns this job now; stopping without touching it');
      return;
    }
    if (reason instanceof JobAbortedError || err instanceof JobAbortedError) {
      log.info('shutdown: releasing lease so another instance can resume');
      await this.jobs.releaseLease(videoId, workerId);
      return;
    }
    if (err instanceof AppError && !err.retryable) {
      log.error({ err }, 'unrecoverable error, marking job FAILED');
      await this.jobs.fail(videoId, workerId, errorMessage(err));
      return;
    }
    // Retryable-but-exhausted, or an unexpected error: count it, back off, try again later.
    const outcome = await this.jobs.recordFailure(videoId, workerId, errorMessage(err), this.env.MAX_JOB_FAILURES);
    log.error({ err, outcome }, outcome === 'failed' ? 'failure limit reached, job FAILED' : 'job failed, will retry later');
  }
}
