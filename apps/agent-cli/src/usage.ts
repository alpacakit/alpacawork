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
  const usage = usageRecord(value);
  return measuredUsage('run', { input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens, output: usage.output_tokens });
}

/**
 * The Run's model output as a bridge reports it: each call's output tokens, once. A call said again under the same ID is
 * not counted again; a call without an ID is new each time. A missing count says nothing. A zero count still says the
 * agent measures its calls, but leaves the call open: a tool-calling reply can read 0 until its own count arrives.
 */
export class ModelOutput {
  private readonly counted = new Set<string>();
  report(emit: (event: BridgeEvent) => void, tokens: number | null, id: string | null = null): void {
    if (tokens === null || id !== null && this.counted.has(id)) return;
    if (id !== null && tokens > 0) this.counted.add(id);
    emit({ type: 'model.output', tokens });
  }
}
