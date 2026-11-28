import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PermanentError } from '../../core/errors';

export interface S3ObjectEvent {
  eventName: string;
  bucket: string;
  key: string;
  size?: number;
  eTag?: string;
  versionId?: string;
  sequencer?: string;
  eventTime?: string;
}

const recordSchema = z.object({
  eventSource: z.string().optional(),
  eventName: z.string(),
  eventTime: z.string().optional(),
  s3: z.object({
    bucket: z.object({ name: z.string().min(1) }),
    object: z.object({
      key: z.string().min(1),
      size: z.number().optional(),
      eTag: z.string().optional(),
      versionId: z.string().optional(),
      sequencer: z.string().optional(),
    }),
  }),
});

const parseJson = (raw: string, what: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch (cause) {
    throw new PermanentError(`${what} is not valid JSON`, { code: 'INVALID_MESSAGE_BODY', cause });
  }
};

/**
 * Parses an S3 event notification delivered through SQS (directly, or wrapped by SNS).
 * Returns only "ObjectCreated:*" records; S3 test events and other event types yield [].
 * Malformed bodies throw PermanentError: redelivery can never fix them.
 */
export function parseS3Notification(body: string): S3ObjectEvent[] {
  let payload = parseJson(body, 'Message body') as Record<string, unknown> | null;

  // SNS -> SQS envelope
  if (payload && payload.Type === 'Notification' && typeof payload.Message === 'string') {
    payload = parseJson(payload.Message, 'SNS Message') as Record<string, unknown> | null;
  }

  if (!payload || typeof payload !== 'object') {
    throw new PermanentError('Unsupported message payload', { code: 'UNSUPPORTED_MESSAGE' });
  }
  if (payload.Event === 's3:TestEvent') return [];
  if (!Array.isArray(payload.Records)) {
    throw new PermanentError('Message is not an S3 event notification', { code: 'UNSUPPORTED_MESSAGE' });
  }

  const events: S3ObjectEvent[] = [];
  for (const raw of payload.Records) {
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) {
      throw new PermanentError('Invalid S3 event record', { code: 'INVALID_S3_RECORD', context: { issues: parsed.error.issues } });
    }
    const record = parsed.data;
    if (record.eventSource && record.eventSource !== 'aws:s3') continue;
    const eventName = record.eventName.replace(/^s3:/, '');
    if (!eventName.startsWith('ObjectCreated:')) continue;

    events.push({
      eventName,
      bucket: record.s3.bucket.name,
      // S3 URL-encodes keys in notifications ("+" for spaces)
      key: decodeURIComponent(record.s3.object.key.replace(/\+/g, ' ')),
      size: record.s3.object.size,
      eTag: record.s3.object.eTag,
      versionId: record.s3.object.versionId,
      sequencer: record.s3.object.sequencer,
      eventTime: record.eventTime,
    });
  }
  return events;
}

/**
 * Stable identity of one S3 event: a redelivery of the same SQS message (or the same
 * S3 event delivered twice) maps to the same key, a new upload of the same key does not.
 */
export function s3EventDedupeKey(event: S3ObjectEvent): string {
  const identity = [event.bucket, event.key, event.versionId ?? '', event.sequencer ?? event.eTag ?? ''].join('\u0000');
  return createHash('sha256').update(identity).digest('hex');
}
