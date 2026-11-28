import { PermanentError } from '../../core/errors';
import type { RangeReader } from '../../core/io/range-reader';

export interface Mp4Layout {
  /** true when the moov atom precedes the mdat atom (progressive / "fast start" layout). */
  faststart: boolean;
  moovOffset: number;
  mdatOffset?: number;
}

const MAX_TOP_LEVEL_BOXES = 256;

/**
 * Walks the top-level MP4/MOV boxes using tiny ranged reads (16 bytes per box), skipping
 * over `mdat` by offset, so even a 10 GB file costs a handful of small requests.
 */
export async function inspectMp4Layout(reader: RangeReader): Promise<Mp4Layout> {
  let offset = 0;
  let mdatOffset: number | undefined;

  for (let i = 0; i < MAX_TOP_LEVEL_BOXES && offset < reader.size; i++) {
    const header = await reader.read(offset, 16);
    if (header.length < 8) break;

    let boxSize = header.readUInt32BE(0);
    const type = header.toString('latin1', 4, 8);

    if (boxSize === 1) {
      if (header.length < 16) break;
      boxSize = Number(header.readBigUInt64BE(8)); // 64-bit "largesize"
    } else if (boxSize === 0) {
      boxSize = reader.size - offset; // box extends to end of file
    }
    if (boxSize < 8) {
      throw new PermanentError('Invalid MP4 box size; file is corrupt or not an MP4/MOV', {
        code: 'INVALID_MP4',
        context: { offset, type, boxSize },
      });
    }

    if (type === 'moov') return { faststart: mdatOffset === undefined, moovOffset: offset, mdatOffset };
    if (type === 'mdat' && mdatOffset === undefined) mdatOffset = offset;

    offset += boxSize;
  }

  throw new PermanentError('No moov atom found; file is not a complete MP4/MOV', { code: 'MOOV_NOT_FOUND' });
}
