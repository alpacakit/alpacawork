/**
 * How full an agent's conversation is against its model's context window, in one shape for every adapter. Each adapter
 * translates what its agent reports into a `ContextUpdate`; the Run's activity keeps the merged latest (`AgentContext`),
 * and the screen reads only that.
 */
import { z } from 'zod';

const tokens = z.number().int().nonnegative().safe();
const limit = tokens.positive();
export const compactionMetrics = {
  durationMs: tokens.optional(),
  cumulativeDroppedTokens: tokens.optional(),
  messagesSummarized: tokens.optional(),
};
export const compactionObservationSchema = z.strictObject({
  beforeTokens: tokens.nullable(), afterTokens: tokens.nullable(),
  reportedWindowTokens: limit.nullable().optional(),
  /** When reported, an automatic provider event cannot complete a requested compaction. */
  automatic: z.boolean().optional(), ...compactionMetrics,
});
export type CompactionObservation = z.infer<typeof compactionObservationSchema>;
/**
 * How full a Run's conversation is, as its agent last said. Keep its own reported window with the reading, since
 * another invocation of the same model can report a different window.
 */
export const agentContextSchema = z.object({
  /** The main conversation's last model call: input, cache reads and writes, and output. Null while unknown (just after a compaction). */
  usedTokens: tokens.nullable(),
  /** The latest figure is a compaction's own, not a model call's. */
  compacted: z.boolean(),
  observedAt: z.iso.datetime({ offset: true }),
  /** Null when the model changed within the Run and its new window has yet to be read. */
  reportedWindowTokens: limit.nullable().optional(),
}).strict();
export type AgentContext = z.infer<typeof agentContextSchema>;
/**
 * What one observation says: the fill, the model's window when the agent names it, and with a compaction, how full the
 * conversation was before it when the agent says so (`compactedFrom`; else the last fill read stands for it). A field
 * an observation leaves out keeps its last value.
 */
const fillSchema = agentContextSchema.omit({ reportedWindowTokens: true });
export const contextUpdateSchema = fillSchema.omit({ observedAt: true }).extend({ windowTokens: limit.nullable(), compactedFrom: tokens,
  /** The current turn reports its window later, or has just finished reporting it. */
  windowPending: z.boolean(),
  /** No later reading can describe this turn's compactions. */
  turnEnded: z.literal(true),
  compactionDetails: compactionObservationSchema.omit({ beforeTokens: true, afterTokens: true }) }).partial().strict();
export type ContextUpdate = z.infer<typeof contextUpdateSchema>;

/** Merge what the agent says, clearing the reported window when the agent changes models without naming a new one. */
export function mergeContext(previous: AgentContext | null, update: ContextUpdate, observedAt: string): AgentContext {
  const prior = update.windowTokens === null ? null : previous;
  const { usedTokens = prior?.usedTokens ?? null, compacted = prior?.compacted ?? false,
    windowTokens = prior?.reportedWindowTokens } = update;
  return { usedTokens, compacted, observedAt, ...(windowTokens === undefined ? {} : { reportedWindowTokens: windowTokens }) };
}

/** One model's context window, as a person writes it, as an agent reported it, or as shipped. */
export const modelContextSchema = z.object({ window: limit.optional() }).strict();
export type ModelContext = z.infer<typeof modelContextSchema>;
/** A model's key in each record: the chosen candidate, or `-` when none was chosen. */
export const modelKey = (model: string | null | undefined): string => model || '-';

/** Where a resolved limit came from, in the order they are looked at: what a person wrote wins over what the agent said. */
export const CONTEXT_SOURCES = ['setting', 'reported', 'default'] as const;
export type ContextSource = (typeof CONTEXT_SOURCES)[number];
export type ContextLimits = { windowTokens: number | null; windowFrom: ContextSource | null };

/** The one place a model's window is decided. */
export function resolveContextLimits(layers: Partial<Record<ContextSource, ModelContext | undefined>>): ContextLimits {
  for (const source of CONTEXT_SOURCES) {
    const value = layers[source]?.window;
    if (value !== undefined) return { windowTokens: value, windowFrom: source };
  }
  return { windowTokens: null, windowFrom: null };
}

/** A working Run's fill as the screen reads it: the Run's own figure with its model's resolved limits. */
export const contextViewSchema = fillSchema.extend({
  windowTokens: limit.nullable(), windowFrom: z.enum(CONTEXT_SOURCES).nullable(),
}).strict();
export type ContextView = z.infer<typeof contextViewSchema>;
export const contextUsageSchema = contextViewSchema.pick({ usedTokens: true, windowTokens: true });
export type ContextUsage = z.infer<typeof contextUsageSchema>;

/** Percent of the window used: only when both are known, never above 100. */
export function contextPercent(context: ContextUsage): number | null {
  const { usedTokens, windowTokens } = context;
  return usedTokens === null || windowTokens === null ? null : Math.min(100, usedTokens / windowTokens * 100);
}

const percent = z.number().int().min(0).max(100);
export const conversationBoundaryPolicySchema = z.strictObject({
  tokens, percent, floorTokens: tokens, floorPercent: percent,
});
export type ConversationBoundaryPolicy = z.infer<typeof conversationBoundaryPolicySchema>;

type BoundaryTerm = { tokens: number; source: 'tokens' | 'percent' };

const smallerTerm = (primary: BoundaryTerm | null, secondary: BoundaryTerm | null): BoundaryTerm | null =>
  primary && secondary ? (primary.tokens <= secondary.tokens ? primary : secondary) : primary ?? secondary;

const largerTerm = (primary: BoundaryTerm | null, secondary: BoundaryTerm | null): BoundaryTerm | null =>
  primary && secondary ? (primary.tokens >= secondary.tokens ? primary : secondary) : primary ?? secondary;

/**
 * The first whole token at the compaction boundary, or null when no enabled limit can be measured.
 * Formula: min(tokens, max(window * percent, min(floorTokens, window * floorPercent))).
 * Each enabled term keeps its own unit (`tokens` or `percent`); ties prefer `tokens` in `min` and `percent` in `max`.
 */
export function conversationBoundary(policy: ConversationBoundaryPolicy, windowTokens: number | null, usedTokens: number | null = null) {
  const cap: BoundaryTerm | null = policy.tokens > 0 ? { tokens: policy.tokens, source: 'tokens' } : null;
  const share: BoundaryTerm | null = windowTokens !== null && policy.percent > 0
    ? { tokens: Math.ceil(windowTokens * policy.percent / 100), source: 'percent' } : null;
  const floor: BoundaryTerm | null = windowTokens !== null && policy.floorTokens > 0 && policy.floorPercent > 0
    ? smallerTerm(
      { tokens: policy.floorTokens, source: 'tokens' },
      { tokens: Math.ceil(windowTokens * policy.floorPercent / 100), source: 'percent' },
    ) : null;
  const boundary = smallerTerm(cap, largerTerm(share, floor));
  return boundary === null ? null : { ...boundary, reached: usedTokens === null ? null : usedTokens >= boundary.tokens };
}

/** The disjoint counters of one model call summed; null when one is missing. */
export function callTokens(...counts: unknown[]): number | null {
  return counts.every(count => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
    ? (counts as number[]).reduce((total, count) => total + count, 0) : null;
}
