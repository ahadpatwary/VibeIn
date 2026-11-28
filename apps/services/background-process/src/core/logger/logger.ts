import pino, { type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

export interface LoggerOptions {
  level: string;
  serviceName: string;
  pretty: boolean;
}

export function createLogger({ level, serviceName, pretty }: LoggerOptions): Logger {
  return pino({
    level,
    base: { service: serviceName },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: ['presignedUrl', '*.presignedUrl', 'inputUrl', '*.inputUrl'], censor: '[redacted]' },
    transport: pretty ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
  });
}
