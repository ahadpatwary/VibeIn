# video-analysis-service

Sequential, resumable pipeline: video (S3, 10-50 GB) -> 5-minute overlapping audio windows (FFmpeg over HTTP range
requests) -> Whisper -> LLM grammar analysis -> gzip JSON in S3 -> checkpoint in MongoDB -> outbox notification.

Express + tsyringe (Symbol tokens) + Zod + Mongoose + amqplib + LangChain (structured output) + pino.

## Flow

```
RabbitMQ video.analysis.requested
   |  VideoEventConsumer: ONE transaction {inbox(messageId) + upsert job(videoId)} -> ack      (seconds)
   v
analysis_jobs (PENDING)
   |  JobWorker: claim job with a lease (+ heartbeat). Crashed worker => lease expires => another instance resumes
   v
PipelineRunner loop (strictly sequential, state only in MongoDB)
   window = [lastProcessedEndTime - OVERLAP, +CHUNK_SEC]
   ffmpeg(range requests) -> mp3 buffer -> Whisper(segments) -> selectCommittable (pure code, trims overlap)
   -> LLM (zod-validated, count/index-checked) -> gzip -> S3 put (deterministic key)
   -> ONE transaction { analysis_chunks insert + job checkpoint [+ COMPLETED + outbox on last chunk] }
   v
OutboxRelay (poller) -> RabbitMQ video.analysis.notifications  (at-least-once, messageId = dedupeKey)
```

## Decisions that differ from the original brief (and why)

| Brief | Here | Why |
|---|---|---|
| Process inside the RabbitMQ consumer, ack at the end | Consumer only registers the job and acks; a DB-driven worker does the work | Hour-long processing would exceed RabbitMQ `consumer_timeout` (default 30 min) and cause redelivery/duplicates |
| Fixed 5-min stride + index | Dynamic window from `lastProcessedEndTime` | A sentence cut at a chunk edge would otherwise lose its beginning. Resume is purely time-based |
| LLM trims the overlap | `selectCommittable()` (pure, unit-tested) | LLM trimming is non-deterministic: duplicates and drops |
| `runningContextSummary` | `tailContext` = last 3 sentences | Rolling summaries drift and cost tokens; grammar needs only local context |
| word timestamps | segment timestamps | Whisper words have no punctuation, so sentences can't be rebuilt; segments are enough |
| fluent-ffmpeg | `child_process.spawn` | fluent-ffmpeg is archived; spawn gives exact kill/timeout/abort control and pipes audio into memory (zero disk) |
| LangGraph | LangChain `withStructuredOutput` only | Linear pipeline; a graph checkpointer would duplicate the DB checkpoint (the source of truth) |
| "4 transactions" on last chunk | 1 transaction with 3 writes | Atomicity is the point |

## Failure semantics

- Every external call retries on its own (`core/retry/policies.ts`) with equal-jitter exponential backoff, and only for
  errors mapped to `retryable: true` (`mapMongooseError`, `mapS3Error`, `mapOpenAiError`, ffmpeg stderr classification).
  Unknown errors are never retried.
- Retries exhausted -> `failureCount++`, release lease, `nextRunAt` backoff (15s doubling, max 5 min).
  `MAX_JOB_FAILURES` reached or non-retryable error -> `FAILED` + `ANALYSIS_FAILED` outbox event. Any committed chunk resets the counter.
- Crash anywhere: S3 upload is idempotent (deterministic key), checkpoint is transactional -> worst case one chunk is redone.
- Lease lost (heartbeat fails / another worker took over): in-flight work aborts, and commits are rejected by the
  `lockedBy` + `lastProcessedChunkIndex` guard, so two workers can never both advance a job.
- Invalid event -> `video.analysis.requested.dlq`. Transient DB error on registration -> requeue after 5 s.
- SIGTERM: stops HTTP, aborts the running chunk, releases the lease (another instance resumes immediately), closes connections.

## Contracts

Input (`video.analysis.requested`): `{ "eventId"?: string, "videoId": string, "userId": string, "s3Key": string }`
(`messageId` AMQP property wins for inbox dedupe, then `eventId`, then `video:<videoId>`).

Output (`video.analysis.notifications`): `{ eventType: "ANALYSIS_COMPLETED" | "ANALYSIS_FAILED", videoId, userId, occurredAt }`
Consumers must dedupe on `messageId`.

S3 chunk: `s3://$S3_ANALYSIS_BUCKET/analysis/<videoId>/chunk-00000.json.gz`, a JSON array of
`{ start, end, original, improved, hasError, explanation }` (seconds on the video timeline).

HTTP: `GET /health/live`, `GET /health/ready`, `GET /v1/analysis/:videoId` (status/progress), `GET /v1/analysis/:videoId/chunks`.

## Run

```bash
cp .env.example .env            # fill OPENAI_API_KEY, buckets, AWS creds (standard AWS env/credentials chain)
docker compose up -d            # MongoDB replica set + RabbitMQ
npm install && npm run dev
npm test && npm run typecheck
```
Needs `ffmpeg`/`ffprobe` on PATH (the Dockerfile installs them). Publish a test event to `video.analysis.requested`
from the RabbitMQ UI (http://localhost:15672).

## Operational notes

- MongoDB must be a replica set (transactions). Queue arguments (DLQ) are fixed at first declaration; change = delete the queue.
- MP4s with the `moov` atom at the end make ffmpeg do extra range requests to start. Re-mux with `-movflags +faststart` upstream.
- Scale out by running more instances (and/or `WORKER_CONCURRENCY`); jobs are leased, never shared. Chunks within one video stay sequential.
- `WHISPER_LANGUAGE` helps accuracy/cost when the language is known. The grammar prompt (`llm/GrammarAnalyzer.ts`) assumes English.

## Verified vs not verified

Verified: strict typecheck, build, 12 unit tests (overlap/resume/no-duplicates logic, retry rules, a full multi-chunk run and a
resume run with fakes), DI wiring (all tokens resolve from compiled output), real ffmpeg/ffprobe over an HTTP range server
(range requests, 404 classified non-retryable, abort).
NOT verified here (no services available): MongoDB transactions against a real replica set, RabbitMQ reconnect behaviour,
live OpenAI/S3 calls. Run the flow once end-to-end against your real services before trusting it with production traffic.
