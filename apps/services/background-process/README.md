# workers

One Express application that hosts any number of background workers.
Today it ships one: **faststart**, which moves the MP4 `moov` atom to the front of videos uploaded to S3.

```
S3 (multipart upload completes) -> SQS -> faststart worker -> inbox (Mongo) -> FFmpeg (HTTP range reads) -> S3
```

## Run

```bash
cp .env.example .env        # fill in MONGODB_URI, AWS_REGION, FASTSTART_QUEUE_URL
npm install
npm run dev                 # development (tsx watch)
npm run build && npm start  # production
npm test                    # unit tests
```

Needs `ffmpeg` on the PATH (the Dockerfile installs it). AWS credentials come from the default provider chain (IAM role in production).

## Choosing which workers run

`WORKERS=faststart` (comma separated). The same image can be deployed several times with different `WORKERS`
values and scaled independently. Health endpoints: `GET /health/live`, `GET /health/ready` (503 if Mongo is down, a worker is not running, or shutdown has started).

## Structure

```
src/
  main.ts / bootstrap.ts      entrypoint, graceful shutdown (SIGTERM/SIGINT)
  app.ts                      Express app (helmet, health, error handling)
  config/                     env validation (zod), DI tokens, composition root (container.ts)
  core/                       errors (transient/permanent), retry+backoff, logger, sleep, range reader
  infrastructure/
    aws/                      S3/SQS clients, S3 range reader
    database/                 Mongoose connection
    inbox/                    inbox model, repository, service (idempotency + leases)
    sqs/                      generic production SqsConsumer
  workers/
    worker.ts, sqs-worker.ts  Worker / WorkerModule contracts, SqsWorker base class
    worker-manager.ts         starts/stops/reports all workers
    registry.ts               list of available workers
    faststart/                config, s3-event parser, mp4 layout, ffmpeg runner, service, handler, module
```

## Adding another worker

1. Create `src/workers/<name>/` with a config, a handler (use `InboxService.execute`), a class extending `SqsWorker`, and a module exporting a `WorkerModule` (copy `faststart.module.ts`).
2. Add the module to `src/workers/registry.ts`.
3. Set `WORKERS=faststart,<name>`.

## How it behaves

- **Polling:** long polling (20s) + a minimum gap between poll cycles + idle backoff on empty receives + exponential backoff with jitter on errors. An empty queue never causes a hot loop.
- **Inbox:** each S3 event gets a stable dedupe key (bucket, key, version, sequencer). A unique index in Mongo guarantees one row per event; completed events are skipped, failed ones are taken over, running ones are protected by a lease that is renewed while the job runs.
- **Retries:** transient errors (network, 5xx, throttling, FFmpeg I/O) are retried in-process with backoff; if still failing the message is left in SQS and redelivered after the visibility timeout (configure a DLQ with `maxReceiveCount`). Permanent errors (corrupt file, missing object, malformed message) are not retried: recorded as `dead` in the inbox and the message is deleted.
- **Visibility heartbeat:** the visibility timeout is extended while a message is being processed, so long videos are not redelivered mid-job.
- **FFmpeg:** reads the object through a presigned URL with HTTP range requests, `-c copy` (no re-encode) and `-movflags +faststart`. The video is never loaded into memory. Note: `+faststart` needs a seekable output, so the result is staged on local disk (`FASTSTART_TMP_DIR`, needs free space about the size of the largest video x concurrency) and then uploaded back with a multipart upload.
- **Safe overwrite:** the layout is checked first (already-faststart files are skipped), the output is verified before upload, and the upload uses `If-Match` on the original ETag, so a newer upload is never overwritten. The output carries `x-amz-meta-faststart: true` so the worker never reprocesses its own result.
- **Shutdown:** SIGTERM stops polling, in-flight jobs get `SHUTDOWN_TIMEOUT_MS` to finish, leftovers are aborted and their messages released immediately.

## AWS setup checklist

- S3 event notification: `s3:ObjectCreated:*` to the SQS queue (this includes `CompleteMultipartUpload`).
- Scope the notification to the upload prefix, or rely on the faststart marker (the worker's own overwrite triggers one more event, which is skipped as `already_marked`).
- Queue: DLQ with `maxReceiveCount` (e.g. 5); queue visibility timeout >= `FASTSTART_VISIBILITY_TIMEOUT_SECONDS`.
- IAM: `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility`; `s3:GetObject`, `s3:PutObject`, `s3:GetObjectTagging`, `s3:PutObjectTagging` (if the bucket uses tags), plus `s3:GetObjectVersion` on versioned buckets.
- Mongo: the inbox collection is `inbox_messages`; indexes are created at startup.
