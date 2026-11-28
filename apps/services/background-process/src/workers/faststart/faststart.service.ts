import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat, statfs } from 'node:fs/promises';
import { extname, join } from 'node:path';
import {
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  type HeadObjectCommandOutput,
  type PutObjectCommandInput,
  type S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../../config/tokens';
import { PermanentError, TransientError } from '../../core/errors';
import { FileRangeReader } from '../../core/io/range-reader';
import type { Logger } from '../../core/logger/logger';
import { withRetry } from '../../core/utils/retry';
import { S3RangeReader } from '../../infrastructure/aws/s3-range-reader';
import type { FaststartConfig } from './faststart.config';
import { FfmpegRunner } from './ffmpeg.runner';
import { inspectMp4Layout } from './mp4-layout';
import type { S3ObjectEvent } from './s3-event';

/** User-metadata marker (x-amz-meta-faststart). Stops us from re-processing our own output. */
export const FASTSTART_MARKER = 'faststart';

export type SkipReason = 'unsupported_extension' | 'already_marked' | 'already_faststart' | 'source_changed';

export type FaststartResult =
  | { outcome: 'processed'; sourceBytes: number; outputBytes: number; durationMs: number }
  | { outcome: 'skipped'; reason: SkipReason };

const skipped = (reason: SkipReason): FaststartResult => ({ outcome: 'skipped', reason });

@injectable()
export class FaststartService {
  constructor(
    @inject(TOKENS.S3Client) private readonly s3: S3Client,
    @inject(TOKENS.FaststartConfig) private readonly config: FaststartConfig,
    @inject(FfmpegRunner) private readonly ffmpeg: FfmpegRunner,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  /**
   * Idempotent: running it twice on the same object is harmless (second run is a skip).
   * The object is replaced in place, with all its headers/metadata/tags preserved.
   */
  async process(event: S3ObjectEvent, signal: AbortSignal): Promise<FaststartResult> {
    const startedAt = Date.now();
    const { bucket, key } = event;
    const ext = extname(key).slice(1).toLowerCase();
    const log = this.logger.child({ bucket, key });

    if (!this.config.allowedExtensions.includes(ext)) return skipped('unsupported_extension');

    // Always HEAD the *latest* object. If the event is for an older version, a newer upload exists
    // and its own event will be handled separately.
    const head = await this.retry(signal, () => this.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal }));
    if (event.versionId && head.VersionId && head.VersionId !== event.versionId) return skipped('source_changed');
    if (head.Metadata?.[FASTSTART_MARKER] === 'true') return skipped('already_marked');

    const sourceBytes = head.ContentLength ?? 0;
    if (sourceBytes <= 0) throw new PermanentError('Object is empty', { code: 'EMPTY_OBJECT' });
    const versionId = head.VersionId; // pin all reads to exactly this version when the bucket is versioned

    const layout = await inspectMp4Layout(new S3RangeReader(this.s3, bucket, key, sourceBytes, versionId, signal));
    if (layout.faststart) return skipped('already_faststart');

    await this.assertDiskSpace(sourceBytes);

    const workDir = await mkdtemp(join(this.config.tmpDir, 'faststart-'));
    try {
      const outputPath = join(workDir, `output.${ext}`);

      await withRetry(
        async () => {
          // A fresh presigned URL per attempt, so a retry never fails on an expired signature.
          const inputUrl = await getSignedUrl(this.s3, new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }), {
            expiresIn: this.config.presignExpiresSeconds,
          });
          await this.ffmpeg.run({
            inputUrl,
            outputPath,
            outputFormat: ext === 'mov' ? 'mov' : 'mp4',
            timeoutMs: this.config.ffmpegTimeoutMs,
            signal,
          });
        },
        {
          retries: this.config.ffmpegMaxRetries,
          baseDelayMs: 2_000,
          maxDelayMs: 30_000,
          signal,
          onRetry: ({ err, attempt, delayMs }) => log.warn({ err, attempt, delayMs }, 'ffmpeg failed transiently; retrying'),
        },
      );

      // Verify before we touch the original: moov must now be in front.
      const outputBytes = (await stat(outputPath)).size;
      const outputLayout = await inspectMp4Layout(await FileRangeReader.open(outputPath));
      if (!outputLayout.faststart) throw new Error('Output verification failed: moov atom is not at the front');

      // Did someone upload a new version while we were working? Then our result is stale.
      const latest = await this.retry(signal, () => this.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal }));
      if (latest.ETag !== head.ETag) return skipped('source_changed');

      const replaced = await this.replaceObject(event, head, outputPath, signal);
      if (!replaced) return skipped('source_changed');

      const durationMs = Date.now() - startedAt;
      log.info({ sourceBytes, outputBytes, durationMs }, 'moov atom moved to the front');
      return { outcome: 'processed', sourceBytes, outputBytes, durationMs };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch((err) => log.warn({ err, workDir }, 'failed to clean temp dir'));
    }
  }

  /**
   * Streams the staged file back to S3 (multipart, bounded memory).
   * `IfMatch` makes the write conditional: if the object changed since we read it, S3 rejects it (412)
   * instead of letting us overwrite a newer upload. Returns false in that case.
   */
  private async replaceObject(event: S3ObjectEvent, head: HeadObjectCommandOutput, filePath: string, signal: AbortSignal): Promise<boolean> {
    const { bucket, key } = event;
    const tagging = await this.fetchTagging(bucket, key, head.VersionId, signal);

    try {
      await withRetry(
        async () => {
          const params: PutObjectCommandInput = {
            Bucket: bucket,
            Key: key,
            Body: createReadStream(filePath),
            IfMatch: head.ETag,
            ContentType: head.ContentType,
            CacheControl: head.CacheControl,
            ContentDisposition: head.ContentDisposition,
            ContentEncoding: head.ContentEncoding,
            ContentLanguage: head.ContentLanguage,
            Metadata: { ...head.Metadata, [FASTSTART_MARKER]: 'true' },
            ServerSideEncryption: head.ServerSideEncryption,
            SSEKMSKeyId: head.SSEKMSKeyId,
            StorageClass: head.StorageClass,
            Tagging: tagging,
          };
          const upload = new Upload({
            client: this.s3,
            params,
            partSize: this.config.uploadPartSizeBytes,
            queueSize: this.config.uploadQueueSize,
            leavePartsOnError: false,
          });
          const onAbort = () => void upload.abort();
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            await upload.done();
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
        },
        { retries: 3, baseDelayMs: 1_000, maxDelayMs: 15_000, signal },
      );
      return true;
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 412 || (err as { name?: string }).name === 'PreconditionFailed') return false;
      throw err;
    }
  }

  /** Object tags are not carried over by an overwrite, so we copy them explicitly (best effort). */
  private async fetchTagging(bucket: string, key: string, versionId: string | undefined, signal: AbortSignal): Promise<string | undefined> {
    try {
      const res = await this.retry(signal, () =>
        this.s3.send(new GetObjectTaggingCommand({ Bucket: bucket, Key: key, VersionId: versionId }), { abortSignal: signal }),
      );
      const tags = res.TagSet ?? [];
      if (tags.length === 0) return undefined;
      return tags.map((t) => `${encodeURIComponent(t.Key ?? '')}=${encodeURIComponent(t.Value ?? '')}`).join('&');
    } catch (err) {
      if ((err as { name?: string }).name === 'AccessDenied') {
        this.logger.warn({ bucket, key }, 's3:GetObjectTagging denied; object tags (if any) will not be preserved');
        return undefined;
      }
      throw err;
    }
  }

  /** `-movflags +faststart` stages the full output on local disk; fail early (and retryably) if there is no room. */
  private async assertDiskSpace(requiredBytes: number): Promise<void> {
    const fs = await statfs(this.config.tmpDir);
    const free = fs.bavail * fs.bsize;
    if (free < requiredBytes * 1.1) {
      throw new TransientError('Not enough temp disk space for this video', {
        code: 'INSUFFICIENT_DISK',
        context: { requiredBytes, freeBytes: free, tmpDir: this.config.tmpDir },
      });
    }
  }

  private retry<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    return withRetry(fn, { signal });
  }
}
