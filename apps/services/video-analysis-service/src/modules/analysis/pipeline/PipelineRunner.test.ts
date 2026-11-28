import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pino from 'pino';
import type { Env } from '../../../config/env';
import type { AudioExtractor } from '../../../infra/ffmpeg/AudioExtractor';
import type { WhisperClient } from '../../../infra/openai/WhisperClient';
import type { S3Service } from '../../../infra/s3/S3Service';
import type { CommitInput, Segment } from '../domain/types';
import type { GrammarAnalyzer } from '../llm/GrammarAnalyzer';
import type { JobRepository } from '../repositories/JobRepository';
import { PipelineRunner, type RunnableJob } from './PipelineRunner';

// Fake "speech": sentence k occupies [11k, 11k+6] seconds, so chunk windows regularly cut one in half.
const DURATION = 700;
const sentences = Array.from({ length: 64 }, (_, k) => ({ k, start: 11 * k, end: 11 * k + 6 }));

function fakeWhisperFor(windows: Array<[number, number]>) {
  return {
    async transcribe(audio: Buffer): Promise<Segment[]> {
      const [wStart, wEnd] = windows[Number(audio.toString())] as [number, number];
      const out: Segment[] = [];
      for (const s of sentences) {
        if (s.start >= wStart && s.end <= wEnd) out.push({ text: `Sentence ${s.k}.`, start: s.start - wStart, end: s.end - wStart });
        else if (s.start >= wStart && s.start < wEnd) out.push({ text: `Sentence ${s.k}`, start: s.start - wStart, end: wEnd - wStart }); // cut off
      }
      return out;
    },
  };
}

test('processes a whole video: every sentence exactly once, in order, contiguous commits, last chunk flagged', async () => {
  const windows: Array<[number, number]> = [];
  const extractor = {
    async extract(_key: string, start: number, dur: number): Promise<Buffer> {
      windows.push([start, start + dur]);
      return Buffer.from(String(windows.length - 1));
    },
  };
  const analyzed: string[] = [];
  const analyzer = {
    async analyze(segments: Segment[]) {
      analyzed.push(...segments.map((s) => s.text));
      return segments.map((s) => ({ ...s, original: s.text, improved: s.text, hasError: false, explanation: '' }));
    },
  };
  const commits: CommitInput[] = [];
  const jobs = { async commitChunk(c: CommitInput) { commits.push(c); } };
  const uploads: string[] = [];
  const s3 = { async putGzipJson(key: string) { uploads.push(key); } };

  const runner = new PipelineRunner(
    { CHUNK_SEC: 300, OVERLAP_SEC: 2 } as Env,
    pino({ level: 'silent' }),
    extractor as unknown as AudioExtractor,
    fakeWhisperFor(windows) as unknown as WhisperClient,
    analyzer as unknown as GrammarAnalyzer,
    s3 as unknown as S3Service,
    jobs as unknown as JobRepository,
  );
  const job = {
    videoId: 'v1', userId: 'u1', s3Key: 'videos/v1.mp4', durationSec: DURATION,
    lastProcessedChunkIndex: -1, lastProcessedEndTime: 0, tailContext: '',
  } as unknown as RunnableJob;

  await runner.run(job, 'w1', new AbortController().signal);

  assert.deepEqual(analyzed, sentences.map((s) => `Sentence ${s.k}.`)); // no gaps, no duplicates, no cut-off text
  assert.deepEqual(commits.map((c) => c.chunkIndex), commits.map((_, i) => i));
  assert.equal(commits.filter((c) => c.isLast).length, 1);
  assert.equal(commits.at(-1)?.isLast, true);
  assert.equal(uploads.length, commits.length);
  assert.ok(commits.length >= 3);
});

test('resumes from a checkpoint instead of starting over', async () => {
  const windows: Array<[number, number]> = [];
  const extractor = {
    async extract(_k: string, start: number, dur: number): Promise<Buffer> {
      windows.push([start, start + dur]);
      return Buffer.from(String(windows.length - 1));
    },
  };
  const analyzed: string[] = [];
  const analyzer = {
    async analyze(segments: Segment[]) {
      analyzed.push(...segments.map((s) => s.text));
      return segments.map((s) => ({ ...s, original: s.text, improved: s.text, hasError: false, explanation: '' }));
    },
  };
  const commits: CommitInput[] = [];
  const runner = new PipelineRunner(
    { CHUNK_SEC: 300, OVERLAP_SEC: 2 } as Env,
    pino({ level: 'silent' }),
    extractor as unknown as AudioExtractor,
    fakeWhisperFor(windows) as unknown as WhisperClient,
    analyzer as unknown as GrammarAnalyzer,
    { async putGzipJson() {} } as unknown as S3Service,
    { async commitChunk(c: CommitInput) { commits.push(c); } } as unknown as JobRepository,
  );
  // Pretend chunks 0..1 are committed and sentence 52 (ends 578) was the last one.
  const job = {
    videoId: 'v1', userId: 'u1', s3Key: 'k', durationSec: DURATION,
    lastProcessedChunkIndex: 1, lastProcessedEndTime: 578, tailContext: 'x',
  } as unknown as RunnableJob;

  await runner.run(job, 'w1', new AbortController().signal);

  assert.equal(commits[0]?.chunkIndex, 2);
  assert.equal(windows[0]?.[0], 576); // 578 - 2s overlap
  assert.equal(analyzed[0], 'Sentence 53.');
  assert.equal(analyzed.at(-1), 'Sentence 63.');
});
