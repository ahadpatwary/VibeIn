/** DI tokens for everything that is not a concrete class. */
export const TOKENS = {
  Env: Symbol('Env'),
  Logger: Symbol('Logger'),
  SqsClient: Symbol('SqsClient'),
  S3Client: Symbol('S3Client'),
  Workers: Symbol('Workers'),
  // Scoped per worker (registered in the worker's child container)
  SqsConsumerConfig: Symbol('SqsConsumerConfig'),
  FaststartConfig: Symbol('FaststartConfig'),
} as const;
