import { container } from 'tsyringe';
import type { Env } from '../config/env';
import { TOKENS } from '../config/tokens';
import type { Logger } from '../core/logger/logger';
import { AudioExtractor } from '../infra/ffmpeg/AudioExtractor';
import { MongooseClient } from '../infra/mongo/MongooseClient';
import { WhisperClient } from '../infra/openai/WhisperClient';
import { RabbitMqClient } from '../infra/rabbitmq/RabbitMqClient';
import { S3Service } from '../infra/s3/S3Service';
import { VideoEventConsumer } from '../modules/analysis/consumer/VideoEventConsumer';
import { GrammarAnalyzer } from '../modules/analysis/llm/GrammarAnalyzer';
import { PipelineRunner } from '../modules/analysis/pipeline/PipelineRunner';
import { JobRepository } from '../modules/analysis/repositories/JobRepository';
import { JobWorker } from '../modules/analysis/worker/JobWorker';
import { OutboxRelay } from '../modules/outbox/OutboxRelay';
import { OutboxRepository } from '../modules/outbox/OutboxRepository';

/** Single composition root. Everything is a singleton resolved through Symbol tokens. */
export function registerDependencies(env: Env, logger: Logger): void {
  container.registerInstance(TOKENS.Env, env);
  container.registerInstance(TOKENS.Logger, logger);

  container.registerSingleton(TOKENS.MongoClient, MongooseClient);
  container.registerSingleton(TOKENS.RabbitMq, RabbitMqClient);
  container.registerSingleton(TOKENS.S3, S3Service);
  container.registerSingleton(TOKENS.AudioExtractor, AudioExtractor);
  container.registerSingleton(TOKENS.Whisper, WhisperClient);
  container.registerSingleton(TOKENS.GrammarAnalyzer, GrammarAnalyzer);
  container.registerSingleton(TOKENS.JobRepository, JobRepository);
  container.registerSingleton(TOKENS.OutboxRepository, OutboxRepository);
  container.registerSingleton(TOKENS.PipelineRunner, PipelineRunner);
  container.registerSingleton(TOKENS.JobWorker, JobWorker);
  container.registerSingleton(TOKENS.VideoEventConsumer, VideoEventConsumer);
  container.registerSingleton(TOKENS.OutboxRelay, OutboxRelay);
}
