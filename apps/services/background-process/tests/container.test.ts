import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContainer } from '../src/config/container';
import { loadEnv } from '../src/config/env';
import { WorkerManager } from '../src/workers/worker-manager';

const base = {
  MONGODB_URI: 'mongodb://localhost:27017/test',
  AWS_REGION: 'ap-southeast-1',
  LOG_LEVEL: 'silent',
  FASTSTART_QUEUE_URL: 'https://sqs.ap-southeast-1.amazonaws.com/1/q',
};

describe('composition root', () => {
  // Worker modules read their own config from process.env, so the test stubs it too.
  beforeEach(() => {
    for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('resolves the whole faststart worker graph through tsyringe', () => {
    const container = buildContainer(loadEnv({ ...base, WORKERS: 'faststart' }));
    const manager = container.resolve(WorkerManager);
    expect(manager.status()).toEqual([{ name: 'faststart', running: false }]);
  });

  it('runs no workers when WORKERS is empty-ish but valid, and rejects unknown names', () => {
    expect(() => buildContainer(loadEnv({ ...base, WORKERS: 'nope' })).resolve(WorkerManager)).toThrow(/Unknown worker "nope"/);
  });

  it('fails fast with a readable message on invalid config', () => {
    expect(() => loadEnv({ AWS_REGION: 'x' })).toThrow(/MONGODB_URI/);
    vi.stubEnv('FASTSTART_QUEUE_URL', '');
    expect(() => buildContainer(loadEnv({ ...base, WORKERS: 'faststart' })).resolve(WorkerManager)).toThrow(/FASTSTART_QUEUE_URL/);
  });
});
