import { z } from 'zod';

/** "true" | "1" | "yes" (case-insensitive) => true. Missing/empty => fallback. */
export const boolFromEnv = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : ['true', '1', 'yes'].includes(v.trim().toLowerCase())));

/** Comma separated list. Missing/empty => fallback list. */
export const csvFromEnv = (fallback: string) =>
  z
    .string()
    .optional()
    .transform((v) =>
      (v === undefined || v.trim() === '' ? fallback : v)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

/** Validates `source` against `schema`, throwing one readable error listing every problem. */
export function parseEnv<S extends z.ZodType>(schema: S, source: NodeJS.ProcessEnv, label: string): z.output<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid ${label} configuration:\n${details}`);
  }
  return result.data;
}
