import type { Segment } from './types';

const SENTENCE_END = /[.?!।]["')\]]*$/;

export interface Selection {
  segments: Segment[];
  newEnd: number;
}

/**
 * Pure, deterministic overlap handling (kept out of the LLM on purpose).
 *
 * - `raw` segments are relative to the chunk; they are shifted to the video timeline.
 * - A segment already committed in a previous chunk (midpoint <= lastEnd) is dropped.
 * - If the chunk ends mid-sentence, the trailing segment is held back: the next window starts at the
 *   new checkpoint, so it is transcribed again from its real beginning.
 * - Silence advances the checkpoint to the window end so we never loop forever.
 * - If holding back would commit nothing (one giant unpunctuated segment), commit it anyway.
 */
export function selectCommittable(
  raw: Segment[],
  windowStart: number,
  lastEnd: number,
  windowEnd: number,
  isLast: boolean,
): Selection {
  const abs = raw
    .map((s) => ({ text: s.text.trim(), start: s.start + windowStart, end: s.end + windowStart }))
    .filter((s) => s.text.length > 0);
  const fresh = abs.filter((s) => (s.start + s.end) / 2 > lastEnd);
  if (fresh.length === 0) return { segments: [], newEnd: windowEnd };

  let keep = fresh;
  const tail = fresh[fresh.length - 1];
  if (!isLast && tail && !SENTENCE_END.test(tail.text)) keep = fresh.slice(0, -1);
  if (keep.length === 0) keep = fresh;

  const last = keep[keep.length - 1];
  return { segments: keep, newEnd: last ? last.end : windowEnd };
}
