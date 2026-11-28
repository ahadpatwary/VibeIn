import { describe, expect, it } from 'vitest';
import { BufferRangeReader } from '../src/core/io/range-reader';
import { PermanentError } from '../src/core/errors';
import { inspectMp4Layout } from '../src/workers/faststart/mp4-layout';

const box = (type: string, payloadSize: number): Buffer => {
  const b = Buffer.alloc(8 + payloadSize);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, 'latin1');
  return b;
};

describe('inspectMp4Layout', () => {
  it('detects moov at the end (needs processing)', async () => {
    const file = Buffer.concat([box('ftyp', 16), box('mdat', 5000), box('moov', 300)]);
    const layout = await inspectMp4Layout(new BufferRangeReader(file));
    expect(layout.faststart).toBe(false);
    expect(layout.moovOffset).toBe(24 + 5008);
    expect(layout.mdatOffset).toBe(24);
  });

  it('detects moov before mdat (already faststart)', async () => {
    const file = Buffer.concat([box('ftyp', 16), box('free', 8), box('moov', 300), box('mdat', 5000)]);
    const layout = await inspectMp4Layout(new BufferRangeReader(file));
    expect(layout.faststart).toBe(true);
  });

  it('supports 64-bit box sizes (largesize)', async () => {
    const big = Buffer.alloc(16 + 100);
    big.writeUInt32BE(1, 0);
    big.write('mdat', 4, 'latin1');
    big.writeBigUInt64BE(BigInt(big.length), 8);
    const file = Buffer.concat([box('ftyp', 16), big, box('moov', 50)]);
    expect((await inspectMp4Layout(new BufferRangeReader(file))).faststart).toBe(false);
  });

  it('throws a permanent error when there is no moov atom', async () => {
    const file = Buffer.concat([box('ftyp', 16), box('mdat', 100)]);
    await expect(inspectMp4Layout(new BufferRangeReader(file))).rejects.toBeInstanceOf(PermanentError);
  });

  it('throws a permanent error for garbage input', async () => {
    const file = Buffer.alloc(64, 0xff);
    await expect(inspectMp4Layout(new BufferRangeReader(file))).rejects.toBeInstanceOf(PermanentError);
  });
});
