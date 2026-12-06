/**
 * Plan usage limits an agent's account is under, in one shape for every adapter. Each adapter translates its provider's
 * own report into `limitWindow`; the server keeps the latest per adapter, and the screen reads only this shape.
 */
import { z } from 'zod';
import { builtinAdapterIdSchema } from './agent-adapters.js';
import { AGENT_CHECK_MS } from './server-settings.js';

export const LIMIT_KINDS = ['session', 'weekly', 'monthly', 'other'] as const;
export const limitWindowSchema = z.object({
  /** What the window is to the reader: a 5-hour session, a week, a month, or another length (`minutes`). */
  kind: z.enum(LIMIT_KINDS),
  /** The window's length when the provider says it. */
  minutes: z.number().int().positive().nullable(),
  /** The model a window applies to alone ("Fable"), or the family whose model IDs begin with it and a hyphen ("Gemini" for
   *  `gemini-4-neon`); null for the whole account. */
  model: z.string().min(1).max(64).nullable(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.iso.datetime({ offset: true }).nullable(),
}).strict();
export type LimitWindow = z.infer<typeof limitWindowSchema>;
/** The signed-in account as the agent names it (an email, a login); null when it says none. */
const accountSchema = z.string().min(1).max(256).nullable();
/** How long a bridge's `--limits` waits on each call to its CLI before killing it: short enough that the bridge answers,
 * and removes what it made, before the server stops it at `AGENT_CHECK_MS`. */
export const LIMITS_CALL_MS = AGENT_CHECK_MS - 2_000;
/** What one read of an agent gives: its windows and whose they are. A bridge's `--limits` prints it as one JSON line. */
export const limitsReportSchema = z.object({ windows: z.array(limitWindowSchema), account: accountSchema }).strict();
export type LimitsReport = z.infer<typeof limitsReportSchema>;

export const agentLimitsSchema = z.object({
  adapter: builtinAdapterIdSchema,
  /** ok: read at `observedAt` (a later failed read keeps it); unsupported: the agent reports no limits; unavailable: never read (signed out, no executable…). */
  state: z.enum(['ok', 'unsupported', 'unavailable']),
  windows: z.array(limitWindowSchema),
  account: accountSchema,
  observedAt: z.iso.datetime({ offset: true }).nullable(),
  /** When the latest read failed, so the windows are the older ones read at `observedAt`; null when the latest read gave them. */
  failedAt: z.iso.datetime({ offset: true }).nullable(),
}).strict();
export type AgentLimits = z.infer<typeof agentLimitsSchema>;
/** One row of the stack tasks run on: the kind of agent and the model the row launches, if it names one. */
export const limitsStackRowSchema = z.object({ adapter: builtinAdapterIdSchema, model: z.string().min(1).nullable() }).strict();
export type LimitsStackRow = z.infer<typeof limitsStackRowSchema>;
export const agentLimitsResponseSchema = z.object({
  /** In the order the screen lists them: the task stack's agents, each where it first stands (the stack lists every enabled one). */
  agents: z.array(agentLimitsSchema),
  /** The rows tasks run on, in order, enabled agents only: a task falls to the next row when one's limit is spent. */
  stack: z.array(limitsStackRowSchema),
}).strict();
export type AgentLimitsResponse = z.infer<typeof agentLimitsResponseSchema>;

const MINUTE_KINDS: [number, LimitWindow['kind']][] = [[300, 'session'], [10_080, 'weekly']];
/** Calendar months vary from 28 to 31 days. */
const isMonth = (minutes: number) => minutes >= 28 * 1440 && minutes <= 31 * 1440;

export const limitWindowKind = (minutes: number | null): LimitWindow['kind'] => minutes === null ? 'other'
  : MINUTE_KINDS.find(([length]) => length === minutes)?.[1] ?? (isMonth(minutes) ? 'monthly' : 'other');

export const isLimitSpent = (usedPercent: number): boolean => usedPercent >= 100;

/** The exact reset instant, when known and still ahead. */
export function futureLimitResetAt(resetsAt: string | null, now: number): number | null {
  if (resetsAt === null) return null;
  const at = Date.parse(resetsAt);
  return at > now ? at : null;
}

/** A reading stays current until its known reset time. */
export const isLimitWindowCurrent = ({ resetsAt }: Pick<LimitWindow, 'resetsAt'>, now: number): boolean =>
  resetsAt === null || futureLimitResetAt(resetsAt, now) !== null;

export const isLimitWindowHolding = (window: LimitWindow, now: number): boolean =>
  isLimitSpent(window.usedPercent) && isLimitWindowCurrent(window, now);

/** One provider window, from the facts every provider gives in some form; null when they do not make a valid one. */
export function limitWindow(input: { minutes?: number | null; kind?: LimitWindow['kind']; model?: string | null;
  usedPercent: unknown; resetsAt?: unknown }): LimitWindow | null {
  const minutes = typeof input.minutes === 'number' && Number.isSafeInteger(input.minutes) && input.minutes > 0 ? input.minutes : null;
  const kind = input.kind ?? limitWindowKind(minutes);
  const percent = typeof input.usedPercent === 'number' && Number.isFinite(input.usedPercent)
    ? Math.min(100, Math.max(0, input.usedPercent)) : null;
  if (percent === null) return null;
  const parsed = limitWindowSchema.safeParse({ kind, minutes, model: input.model || null,
    usedPercent: percent, resetsAt: resetTime(input.resetsAt) });
  return parsed.success ? parsed.data : null;
}

/** Providers give a reset as epoch seconds or as an ISO time. */
export function resetTime(value: unknown): string | null {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value * 1000
    : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) return null;
  const iso = new Date(ms).toISOString();
  // A year past 9999 prints with a sign, which no reader takes as a time: drop the time, not what it came with.
  return isoTime.safeParse(iso).success ? iso : null;
}
const MAX_DATE_MS = 8.64e15;
const isoTime = z.iso.datetime({ offset: true });
