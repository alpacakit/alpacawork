import { partialTokenCounters, usageObservationId, usageTimestamp, type PartialTokenCounters, type UsageObservation } from '@alpacawork/contract/usage-observations';
import { agentUsageSchema, type AgentUsage, type BridgeEvent } from '@alpacawork/contract/agent-bridge';

/** Validation only. Each provider owns field meaning and scope; absence never means zero. */
export function measuredUsage(scope: AgentUsage['scope'], counters: Record<keyof AgentUsage['counters'], unknown>): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse({ scope, counters });
  return parsed.success ? parsed.data : null;
}
export const usageRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Disjoint native token counters for one instruction; missing counters stay unmeasured. */
export function tokenUsage(value: unknown): AgentUsage | null {
  return measuredUsage('run', nativeTokenCounters(value));
}

/**
 * The Run's model output as a bridge reports it: each call's output tokens, once. A call said again under the same ID is
 * not counted again; a call without an ID is new each time. A missing count says nothing. A zero count still says the
 * agent measures its calls, but leaves the call open: a tool-calling reply can read 0 until its own count arrives.
 * `span` is an interval the count covers, as the agent or the bridge places it: the ledger spreads the count over it.
 */
export type OutputSpan = { startedAt: string; endedAt: string };
/** Both ends, from the agent or the bridge, with a length: one unknown end, or an empty interval, says nothing. */
export function outputSpan(startedAt: unknown, endedAt: unknown): OutputSpan | null {
  const start = usageTimestamp(startedAt), end = usageTimestamp(endedAt);
  return start !== null && end !== null && Date.parse(start) < Date.parse(end) ? { startedAt: start, endedAt: end } : null;
}
export class ModelOutput {
  private readonly counted = new Set<string>();
  report(emit: (event: BridgeEvent) => void, tokens: number | null, id: string | null = null, span: OutputSpan | null = null): void {
    if (tokens === null || id !== null && this.counted.has(id)) return;
    if (id !== null && tokens > 0) this.counted.add(id);
    emit({ type: 'model.output', tokens, ...(span === null ? {} : { span }) });
  }
}


/** Native Messages-style counters already have disjoint input buckets. */
export function nativeTokenCounters(value: unknown): PartialTokenCounters {
  const usage = usageRecord(value);
  return partialTokenCounters({ input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens, output: usage.output_tokens });
}

export class CallUsageReports {
  private sequence = 0;

  report(emit: (event: BridgeEvent) => void, counters: PartialTokenCounters, options: {
    id?: unknown; parentId?: unknown; at?: unknown; final?: boolean; outsideTurn?: boolean;
  } = {}): void {
    const at = usageTimestamp(options.at);
    const final = options.final ?? true;
    const observation: UsageObservation = { unit: 'call', id: usageObservationId(options.id) ?? `call:${++this.sequence}`,
      parentId: usageObservationId(options.parentId), time: at ? { at, source: 'provider', since: null }
        : { at: new Date().toISOString(), source: 'notification', since: null }, counters, final,
      scope: options.outsideTurn ? 'outside' : 'run',
      reason: options.outsideTurn ? 'outside_turn' : !final ? 'incomplete_call' : Object.values(counters).includes(null) ? 'missing_counters' : null,
      stepIds: [] };
    emit({ type: 'usage.observed', observation });
  }
}
