import OpenAI, { toFile } from 'openai';
import { inject, injectable } from 'tsyringe';
import type { Env } from '../../config/env';
import { TOKENS } from '../../config/tokens';
import type { Segment } from '../../modules/analysis/domain/types';
import { mapOpenAiError } from './mapOpenAiError';

@injectable()
export class WhisperClient {
  private readonly client: OpenAI;

  constructor(@inject(TOKENS.Env) private readonly env: Env) {
    this.client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0, timeout: 120_000 }); // retries owned by withRetry
  }

  /** Returns segments relative to the start of `audio`. Segment granularity keeps punctuation (word mode does not). */
  async transcribe(audio: Buffer, signal?: AbortSignal): Promise<Segment[]> {
    try {
      const file = await toFile(audio, 'chunk.mp3', { type: 'audio/mpeg' });
      const res = await this.client.audio.transcriptions.create(
        {
          file,
          model: this.env.WHISPER_MODEL,
          response_format: 'verbose_json',
          timestamp_granularities: ['segment'],
          ...(this.env.WHISPER_LANGUAGE ? { language: this.env.WHISPER_LANGUAGE } : {}),
        },
        signal ? { signal } : undefined,
      );
      return (res.segments ?? [])
        // Whisper hallucinates text ("Thank you for watching") over silence: drop confident-silence segments.
        .filter((s) => !(s.no_speech_prob > 0.6 && s.avg_logprob < -1))
        .map((s) => ({ text: s.text, start: s.start, end: s.end }));
    } catch (err) {
      throw mapOpenAiError(err, 'whisper', { bytes: audio.length });
    }
  }
}
