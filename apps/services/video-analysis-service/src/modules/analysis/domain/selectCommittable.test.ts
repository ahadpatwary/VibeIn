import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectCommittable } from './selectCommittable';

const seg = (text: string, start: number, end: number) => ({ text, start, end });

test('drops segments already committed in the overlap (timeline is shifted by windowStart)', () => {
  // window starts at 100s; lastEnd=101 -> first segment (100.2-100.9, midpoint 100.55) is old
  const raw = [seg('Old line.', 0.2, 0.9), seg('New line one.', 2, 4), seg('New line two.', 5, 7)];
  const r = selectCommittable(raw, 100, 101, 400, false);
  assert.deepEqual(r.segments.map((s) => s.text), ['New line one.', 'New line two.']);
  assert.equal(r.newEnd, 107);
  assert.equal(r.segments[0]?.start, 102);
});

test('holds back a trailing incomplete sentence so the next window re-reads it', () => {
  const raw = [seg('Finished sentence.', 1, 3), seg('This one is cut off and', 295, 300)];
  const r = selectCommittable(raw, 0, 0, 300, false);
  assert.deepEqual(r.segments.map((s) => s.text), ['Finished sentence.']);
  assert.equal(r.newEnd, 3);
});

test('keeps the trailing incomplete sentence on the last chunk', () => {
  const raw = [seg('Finished sentence.', 1, 3), seg('No punctuation at the end', 4, 6)];
  const r = selectCommittable(raw, 0, 0, 6, true);
  assert.equal(r.segments.length, 2);
  assert.equal(r.newEnd, 6);
});

test('silence advances the checkpoint to the window end (no infinite loop)', () => {
  const r = selectCommittable([], 100, 100, 400, false);
  assert.deepEqual(r, { segments: [], newEnd: 400 });
});

test('a single unpunctuated segment is committed anyway (no-progress guard)', () => {
  const r = selectCommittable([seg('one huge run on', 1, 299)], 0, 0, 300, false);
  assert.equal(r.segments.length, 1);
  assert.equal(r.newEnd, 299);
});

test('ignores empty/whitespace segments', () => {
  const r = selectCommittable([seg('  ', 1, 2), seg('Hello there.', 3, 4)], 0, 0, 300, false);
  assert.deepEqual(r.segments.map((s) => s.text), ['Hello there.']);
});
