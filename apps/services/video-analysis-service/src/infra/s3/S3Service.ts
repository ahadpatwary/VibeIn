import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import { mapS3Error } from './mapS3Error';

@injectable()
export class S3Service {
  private readonly client: S3Client;

  constructor(@inject(TOKENS.Env) private readonly env: Env) {
    this.client = new S3Client({
      region: env.AWS_REGION,
      ...(env.AWS_ENDPOINT_URL ? { endpoint: env.AWS_ENDPOINT_URL, forcePathStyle: true } : {}),
      maxAttempts: 1, // retries are owned by withRetry so budgets stay explicit
    });
  }

  /** Fresh presigned URL per call: hour-long jobs must never reuse one URL. */
  async presignSource(key: string, expiresInSec = 3600): Promise<string> {
    try {
      return await getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.env.S3_SOURCE_BUCKET, Key: key }), {
        expiresIn: expiresInSec,
      });
    } catch (err) {
      throw mapS3Error(err, { key });
    }
  }

  async assertSourceExists(key: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.env.S3_SOURCE_BUCKET, Key: key }),
        signal ? { abortSignal: signal } : undefined,
      );
    } catch (err) {
      throw mapS3Error(err, { key });
    }
  }

  /** Idempotent: same key overwrites, so a replayed chunk after a crash is harmless. */
  async putGzipJson(key: string, body: Buffer, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.env.S3_ANALYSIS_BUCKET,
          Key: key,
          Body: body,
          ContentType: 'application/json',
          ContentEncoding: 'gzip',
        }),
        signal ? { abortSignal: signal } : undefined,
      );
    } catch (err) {
      throw mapS3Error(err, { key });
    }
  }
}
