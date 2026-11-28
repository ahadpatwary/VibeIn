import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { PermanentError, TransientError } from '../src/core/errors';
import { createLogger } from '../src/core/logger/logger';
import { SqsConsumer } from '../src/infrastructure/sqs/sqs-consumer';
import type { SqsConsumerConfig } from '../src/infrastructure/sqs/sqs-consumer.config';

const logger = createLogger({ level: 'silent', serviceName: 'test', pretty: false });

const config = (over: Partial<SqsConsumerConfig> = {}): SqsConsumerConfig => ({
  queueUrl: 'q',
  waitTimeSeconds: 0,
  maxMessages: 5,
  visibilityTimeoutSeconds: 60,
  minPollIntervalMs: 100,
  idleBackoffBaseMs: 0,
  idleBackoffMaxMs: 0,
  errorBackoffBaseMs: 0,
  errorBackoffMaxMs: 0,
  ...over,
});

/** Fake SQS client: ReceiveMessage returns whatever `receive` yields, everything else is recorded. */
const fakeClient = (receive: () => unknown[] | Error) => {
  const calls: Array<{ name: string; at: number; input: Record<string, unknown> }> = [];
  return {
    calls,
    client: {
      send: vi.fn(async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        const name = command.constructor.name;
        calls.push({ name, at: Date.now(), input: command.input });
        if (name === 'ReceiveMessageCommand') {
          const r = receive();
          if (r instanceof Error) throw r;
          return { Messages: r };
        }
        return {};
      }),
    },
  };
};

const msg = (id: string) => ({ MessageId: id, ReceiptHandle: `rh-${id}`, Body: '{}', Attributes: { ApproximateReceiveCount: '1' } });
const names = (calls: Array<{ name: string }>, n: string) => calls.filter((c) => c.name === n).length;

describe('SqsConsumer polling gap', () => {
  it('never polls faster than minPollIntervalMs on an empty queue', async () => {
    const { client, calls } = fakeClient(() => []);
    const consumer = new SqsConsumer(client as never, config({ minPollIntervalMs: 100 }), logger);
    const done = consumer.start(async () => {});
    await new Promise((r) => setTimeout(r, 650));
    await consumer.stop(1_000);
    await done;

    const polls = calls.filter((c) => c.name === 'ReceiveMessageCommand');
    expect(polls.length).toBeGreaterThanOrEqual(4);
    expect(polls.length).toBeLessThanOrEqual(8); // a hot loop would be thousands
    for (let i = 1; i < polls.length; i++) expect(polls[i]!.at - polls[i - 1]!.at).toBeGreaterThanOrEqual(95);
  });

  it('also enforces the gap when polls fail instantly', async () => {
    const { client, calls } = fakeClient(() => new Error('boom'));
    const consumer = new SqsConsumer(client as never, config({ minPollIntervalMs: 100 }), logger);
    const done = consumer.start(async () => {});
    await new Promise((r) => setTimeout(r, 450));
    await consumer.stop(1_000);
    await done;
    expect(names(calls, 'ReceiveMessageCommand')).toBeLessThanOrEqual(6);
  });

  it('enforces the gap while messages keep flowing', async () => {
    const { client, calls } = fakeClient(() => [msg('a')]);
    const consumer = new SqsConsumer(client as never, config({ minPollIntervalMs: 100 }), logger);
    const done = consumer.start(async () => {});
    await new Promise((r) => setTimeout(r, 450));
    await consumer.stop(1_000);
    await done;
    expect(names(calls, 'ReceiveMessageCommand')).toBeLessThanOrEqual(6);
  });
});

describe('SqsConsumer message outcomes', () => {
  const runOnce = async (handler: () => Promise<void>) => {
    let served = false;
    const { client, calls } = fakeClient(() => (served ? [] : ((served = true), [msg('1')])));
    const consumer = new SqsConsumer(client as never, config({ minPollIntervalMs: 20 }), logger);
    const done = consumer.start(handler);
    await new Promise((r) => setTimeout(r, 120));
    await consumer.stop(1_000);
    await done;
    return calls;
  };

  it('deletes the message on success', async () => {
    expect(names(await runOnce(async () => {}), 'DeleteMessageCommand')).toBe(1);
  });

  it('deletes the message on a permanent failure (retrying cannot help)', async () => {
    const calls = await runOnce(async () => {
      throw new PermanentError('bad');
    });
    expect(names(calls, 'DeleteMessageCommand')).toBe(1);
  });

  it('keeps the message on a transient failure so SQS redelivers it', async () => {
    const calls = await runOnce(async () => {
      throw new TransientError('later');
    });
    expect(names(calls, 'DeleteMessageCommand')).toBe(0);
  });

  it('stop() waits for in-flight work to finish', async () => {
    let finished = false;
    let served = false;
    const { client, calls } = fakeClient(() => (served ? [] : ((served = true), [msg('1')])));
    const consumer = new SqsConsumer(client as never, config({ minPollIntervalMs: 20 }), logger);
    const done = consumer.start(async () => {
      await new Promise((r) => setTimeout(r, 300));
      finished = true;
    });
    await new Promise((r) => setTimeout(r, 60));
    await consumer.stop(5_000);
    await done;
    expect(finished).toBe(true);
    expect(names(calls, 'DeleteMessageCommand')).toBe(1);
  });
});
