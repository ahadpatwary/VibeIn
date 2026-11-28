import { describe, expect, it } from 'vitest';
import { PermanentError } from '../src/core/errors';
import { parseS3Notification, s3EventDedupeKey } from '../src/workers/faststart/s3-event';

const record = (overrides: Record<string, unknown> = {}) => ({
  eventSource: 'aws:s3',
  eventName: 'ObjectCreated:CompleteMultipartUpload',
  eventTime: '2026-11-07T10:00:00.000Z',
  s3: {
    bucket: { name: 'videos' },
    object: { key: 'uploads/my+video%281%29.mp4', size: 1234, eTag: 'abc-2', sequencer: '0055AED6DCD90281E5' },
  },
  ...overrides,
});

describe('parseS3Notification', () => {
  it('parses a direct S3 -> SQS notification and decodes the key', () => {
    const [event] = parseS3Notification(JSON.stringify({ Records: [record()] }));
    expect(event).toMatchObject({ bucket: 'videos', key: 'uploads/my video(1).mp4', size: 1234 });
  });

  it('unwraps an SNS envelope', () => {
    const body = JSON.stringify({ Type: 'Notification', Message: JSON.stringify({ Records: [record()] }) });
    expect(parseS3Notification(body)).toHaveLength(1);
  });

  it('ignores S3 test events and non-create events', () => {
    expect(parseS3Notification(JSON.stringify({ Service: 'Amazon S3', Event: 's3:TestEvent' }))).toEqual([]);
    expect(parseS3Notification(JSON.stringify({ Records: [record({ eventName: 'ObjectRemoved:Delete' })] }))).toEqual([]);
  });

  it('throws PermanentError for malformed bodies', () => {
    expect(() => parseS3Notification('not json')).toThrow(PermanentError);
    expect(() => parseS3Notification(JSON.stringify({ hello: 'world' }))).toThrow(PermanentError);
    expect(() => parseS3Notification(JSON.stringify({ Records: [{ nope: true }] }))).toThrow(PermanentError);
  });
});

describe('s3EventDedupeKey', () => {
  const [a] = parseS3Notification(JSON.stringify({ Records: [record()] }));
  const [same] = parseS3Notification(JSON.stringify({ Records: [record()] }));
  const [other] = parseS3Notification(
    JSON.stringify({ Records: [record({ s3: { bucket: { name: 'videos' }, object: { key: 'uploads/x.mp4', sequencer: 'ZZ' } } })] }),
  );

  it('is stable for a redelivered event and different for a new upload', () => {
    expect(s3EventDedupeKey(a!)).toBe(s3EventDedupeKey(same!));
    expect(s3EventDedupeKey(a!)).not.toBe(s3EventDedupeKey(other!));
  });
});
