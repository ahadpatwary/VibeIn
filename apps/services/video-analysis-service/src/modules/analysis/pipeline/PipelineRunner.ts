import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../../config/env';
import { TOKENS } from '../../../config/tokens';
import { InvariantError } from '../../../core/errors';
import type { Logger } from '../../../core/logger/logger';
import { RETRY } from '../../../core/retry/policies';
import { withRetry, type RetryInfo, type RetryPolicy } from '../../../core/retry/withRetry';
import { AudioExtractor } from '../../../infra/ffmpeg/AudioExtractor';
import { WhisperClient } from '../../../infra/openai/WhisperClient';
import { S3Service } from '../../../infra/s3/S3Service';
import { selectCommittable } from '../domain/selectCommittable';
import { GrammarAnalyzer } from '../llm/GrammarAnalyzer';
import { JobRepository, type JobRecord } from '../repositories/JobRepository';

const gzipAsync = promisify(gzip);

export type RunnableJob = JobRecord & { durationSec: number };

export const chunkKey = (videoId: string, index: number): string =>
  `analysis/${videoId}/chunk-${String(index).padStart(5, '0')}.json.gz`;

/**
 * Sequential chunk loop. State lives in MongoDB, never in memory: every iteration derives its window from the
 * last committed checkpoint, so a crash at any point resumes from the last durable chunk.
 */
@injectable()
export class PipelineRunner {
  constructor(
    @inject(TOKENS.Env) private readonly env: Env,
    @inject(TOKENS.Logger) private readonly baseLog: Logger,
    @inject(TOKENS.AudioExtractor) private readonly extractor: AudioExtractor,
    @inject(TOKENS.Whisper) private readonly whisper: WhisperClient,
    @inject(TOKENS.GrammarAnalyzer) private readonly analyzer: GrammarAnalyzer,
    @inject(TOKENS.S3) private readonly s3: S3Service,
    @inject(TOKENS.JobRepository) private readonly jobs: JobRepository,
  ) {}

  async run(job: RunnableJob, workerId: string, signal: AbortSignal): Promise<void> {
    const { videoId, userId, durationSec } = job;
    const log = this.baseLog.child({ videoId, workerId });
    const retry = (name: string, policy: RetryPolicy) => ({
      name,
      policy,
      signal,
      onRetry: (i: RetryInfo) => log.warn({ step: name, attempt: i.attempt, delayMs: i.delayMs, err: i.error }, 'step retry'),
    });

    let idx = job.lastProcessedChunkIndex;
    let endTime = job.lastProcessedEndTime;
    let tail = job.tailContext;
    log.info({ resumeFromChunk: idx + 1, endTime, durationSec }, 'pipeline started');

    while (endTime < durationSec) {
      signal.throwIfAborted();
      const t0 = Date.now();
      const chunkIndex = idx + 1;
      const start = Math.max(0, endTime - this.env.OVERLAP_SEC);
      const windowEnd = Math.min(durationSec, start + this.env.CHUNK_SEC);
      const isLast = windowEnd >= durationSec;

      const audio = await withRetry(
        () => this.extractor.extract(job.s3Key, start, windowEnd - start, signal),
        retry('ffmpeg', RETRY.ffmpeg),
      );
      const raw = await withRetry(() => this.whisper.transcribe(audio, signal), retry('whisper', RETRY.whisper));

      const { segments, newEnd } = selectCommittable(raw, start, endTime, windowEnd, isLast);
      if (!isLast && newEnd <= endTime) {
        throw new InvariantError('Chunk made no forward progress', { context: { videoId, chunkIndex, endTime, newEnd } });
      }

      const lines = segments.length
        ? await withRetry(() => this.analyzer.analyze(segments, tail, signal), retry('llm', RETRY.llm))
        : [];

      // S3 first, DB second: a crash in between only re-uploads the same deterministic key.
      const key = chunkKey(videoId, chunkIndex);
      const body = await gzipAsync(Buffer.from(JSON.stringify(lines)));
      await withRetry(() => this.s3.putGzipJson(key, body, signal), retry('s3', RETRY.s3));

      const newTail = segments.length ? segments.slice(-3).map((s) => s.text).join(' ') : tail;
      await this.jobs.commitChunk({
        videoId,
        userId,
        workerId,
        chunkIndex,
        startTime: start,
        newEndTime: newEnd,
        tailContext: newTail,
        s3Key: key,
        sizeBytes: body.length,
        segmentCount: segments.length,
        isLast,
      });

      idx = chunkIndex;
      endTime = newEnd;
      tail = newTail;
      log.info(
        { chunkIndex, start, newEnd, segments: segments.length, bytes: body.length, ms: Date.now() - t0, isLast },
        'chunk committed',
      );
      if (isLast) break;
    }
  }
}
