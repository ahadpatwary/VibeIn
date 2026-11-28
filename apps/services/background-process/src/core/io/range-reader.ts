import { open } from 'node:fs/promises';

/** Random-access, read-only view of a blob (S3 object, local file, buffer). */
export interface RangeReader {
  readonly size: number;
  /** Reads up to `length` bytes at `offset`. Returns fewer bytes at EOF. */
  read(offset: number, length: number): Promise<Buffer>;
}

export class BufferRangeReader implements RangeReader {
  constructor(private readonly buffer: Buffer) {}

  get size(): number {
    return this.buffer.length;
  }

  async read(offset: number, length: number): Promise<Buffer> {
    return this.buffer.subarray(offset, Math.min(offset + length, this.buffer.length));
  }
}

export class FileRangeReader implements RangeReader {
  private constructor(
    private readonly path: string,
    readonly size: number,
  ) {}

  static async open(path: string): Promise<FileRangeReader> {
    const handle = await open(path, 'r');
    try {
      return new FileRangeReader(path, (await handle.stat()).size);
    } finally {
      await handle.close();
    }
  }

  async read(offset: number, length: number): Promise<Buffer> {
    const handle = await open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(length, Math.max(0, this.size - offset)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
}
