import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import type { Env } from '../../config/env';

/**
 * Credentials come from the default AWS provider chain (IAM role / env / profile).
 * Custom endpoints (LocalStack, MinIO) work through the standard AWS_ENDPOINT_URL env var.
 */
export function createSqsClient(env: Env): SQSClient {
  return new SQSClient({
    region: env.AWS_REGION,
    maxAttempts: 3,
    // Long polling holds the socket for up to WaitTimeSeconds, so the request timeout must exceed it.
    requestHandler: { connectionTimeout: 5_000, requestTimeout: (env.SQS_WAIT_TIME_SECONDS + 15) * 1_000 },
  });
}

export function createS3Client(env: Env): S3Client {
  return new S3Client({
    region: env.AWS_REGION,
    maxAttempts: 5,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 60_000 },
  });
}
