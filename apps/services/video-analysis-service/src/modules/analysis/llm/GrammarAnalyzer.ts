import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import type { Env } from '../../../config/env';
import { TOKENS } from '../../../config/tokens';
import { ExternalServiceError } from '../../../core/errors';
import { mapOpenAiError } from '../../../infra/openai/mapOpenAiError';
import type { AnalyzedLine, Segment } from '../domain/types';

const OutputSchema = z.object({
  lines: z.array(
    z.object({
      index: z.number().int().describe('Index of the input line this result belongs to'),
      improved: z.string().describe('Grammatically corrected version of the line; identical to the input if already correct'),
      explanation: z.string().describe('One short sentence naming what was fixed; empty string if nothing changed'),
    }),
  ),
});

const SYSTEM_PROMPT = `You are a precise English grammar reviewer for spoken-language transcripts.
For EVERY input line return exactly one result with the same index.
- Fix grammar only: tense, agreement, articles, prepositions, word order, wrong word forms.
- Keep the speaker's meaning, vocabulary level and tone. Do not paraphrase or "polish" correct sentences.
- Ignore filler words, repetitions and punctuation-only differences; they are not errors.
- If a line is already correct, return it unchanged with an empty explanation.
- "Previous context" is read-only background; never output results for it.`;

const normalize = (s: string): string =>
  s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();

@injectable()
export class GrammarAnalyzer {
  private readonly structured;

  constructor(@inject(TOKENS.Env) env: Env) {
    const llm = new ChatOpenAI({
      model: env.ANALYSIS_MODEL,
      apiKey: env.OPENAI_API_KEY,
      temperature: 0,
      maxRetries: 0, // retries owned by withRetry
      timeout: 90_000,
    });
    this.structured = llm.withStructuredOutput(OutputSchema, { name: 'grammar_analysis' });
  }

  async analyze(segments: Segment[], tailContext: string, signal?: AbortSignal): Promise<AnalyzedLine[]> {
    const input = segments.map((s, index) => ({ index, text: s.text }));
    let result: z.infer<typeof OutputSchema>;
    try {
      result = await this.structured.invoke(
        [
          new SystemMessage(SYSTEM_PROMPT),
          new HumanMessage(
            `Previous context (read-only):\n${tailContext || '(none)'}\n\nLines to review (JSON):\n${JSON.stringify(input)}`,
          ),
        ],
        signal ? { signal } : undefined,
      );
    } catch (err) {
      throw mapOpenAiError(err, 'llm', { lines: segments.length });
    }
    return this.reconcile(segments, result);
  }

  /** Never trust the model for structure: indexes must be exactly 0..n-1, originals/timestamps come from our data. */
  private reconcile(segments: Segment[], result: z.infer<typeof OutputSchema>): AnalyzedLine[] {
    const byIndex = new Map(result.lines.map((l) => [l.index, l]));
    if (result.lines.length !== segments.length || byIndex.size !== segments.length) {
      throw this.badOutput(segments.length, result.lines.length);
    }
    return segments.map((seg, i) => {
      const line = byIndex.get(i);
      if (!line) throw this.badOutput(segments.length, result.lines.length);
      const improved = line.improved.trim() || seg.text;
      const hasError = normalize(improved) !== normalize(seg.text);
      return {
        start: seg.start,
        end: seg.end,
        original: seg.text,
        improved: hasError ? improved : seg.text,
        hasError,
        explanation: hasError ? line.explanation.trim() : '',
      };
    });
  }

  private badOutput(expected: number, got: number): ExternalServiceError {
    return new ExternalServiceError('llm', `LLM returned ${got} lines, expected ${expected} with matching indexes`, {
      retryable: true, // re-asking usually fixes it
      context: { expected, got },
    });
  }
}
