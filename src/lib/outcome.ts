import { z } from 'zod';
import type { DebateOutcome } from './types';

/**
 * The synthesis model is free to return anything, and the dashboard renders
 * every field directly. Anything that is not the exact expected shape is
 * coerced here, so a malformed report can never crash the UI — neither when it
 * is generated nor when an older, already-persisted report is read back.
 */
export const OutcomeSchema = z.object({
  reachedConsensus: z.boolean().catch(false),
  headline: z.string().catch(''),
  summary: z.string().catch(''),
  consensusStatement: z.string().optional().catch(undefined),
  agreements: z.array(z.string()).catch([]),
  conflicts: z
    .array(
      z.object({
        point: z.string().catch(''),
        positions: z
          .array(
            z.object({
              agentName: z.string().catch(''),
              stance: z.string().catch(''),
              evidence: z.string().catch(''),
            })
          )
          .catch([]),
      })
    )
    .catch([]),
  keyEvidence: z
    .array(
      z.object({
        claim: z.string().catch(''),
        sourceTitle: z.string().catch(''),
        sourceUrl: z.string().catch(''),
      })
    )
    .catch([]),
  nextSteps: z.array(z.string()).catch([]),
});

/** Builds a render-safe outcome from raw model output. */
export function normalizeOutcome(
  raw: unknown,
  fallbackTitle: string,
  generatedAt = new Date().toISOString()
): DebateOutcome {
  const parsed = OutcomeSchema.safeParse(raw);
  const data = parsed.success ? parsed.data : null;

  return {
    reachedConsensus: Boolean(data?.reachedConsensus),
    headline: data?.headline.trim() || fallbackTitle,
    summary: data?.summary.trim() || 'Discussion concluded.',
    consensusStatement: data?.consensusStatement?.trim() || undefined,
    agreements: data?.agreements ?? [],
    conflicts: data?.conflicts ?? [],
    keyEvidence: data?.keyEvidence ?? [],
    nextSteps: data?.nextSteps ?? [],
    generatedAt,
  };
}

/**
 * Repairs an outcome that was persisted before this validation existed.
 * Returns undefined when the stored value is beyond repair, so the UI simply
 * shows "no report yet" instead of crashing.
 */
export function sanitizeStoredOutcome(raw: unknown): DebateOutcome | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const stored = raw as { generatedAt?: unknown };
  const generatedAt =
    typeof stored.generatedAt === 'string' && stored.generatedAt
      ? stored.generatedAt
      : new Date().toISOString();
  return normalizeOutcome(raw, 'Discussion concluded.', generatedAt);
}
