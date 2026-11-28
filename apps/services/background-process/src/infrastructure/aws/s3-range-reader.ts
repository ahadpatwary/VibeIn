import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { RangeReader } from '../../core/io/range-reader';
import { withRetry } from '../../core/utils/retry';

/** Reads byte ranges of an S3 object. Only the requested bytes ever leave S3. */
export class S3RangeReader implements RangeReader {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly key: string,
    readonly size: number,
    private readonly versionId?: string,
    private readonly signal?: AbortSignal,
  ) {}

  async read(offset: number, length: number): Promise<Buffer> {
    if (offset >= this.size || length <= 0) return Buffer.alloc(0);
    const end = Math.min(offset + length, this.size) - 1;

    return withRetry(
      async () => {
        const res = await this.client.send(
          new GetObjectCommand({
            Bucket: this.bucket,
            Key: this.key,
            VersionId: this.versionId,
            Range: `bytes=${offset}-${end}`,
          }),
          { abortSignal: this.signal },
        );
        if (!res.Body) return Buffer.alloc(0);
        return Buffer.from(await res.Body.transformToByteArray());
      },
      { signal: this.signal },
    );
  }
}
