import { TOKEN_COUNTER_KEYS } from '@alpacawork/contract/run';
import { partialTokenCounters, usageObservationId, type PartialTokenCounters, type UsageObservation } from '@alpacawork/contract/usage-observations';

const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } satisfies PartialTokenCounters;
const unknown = partialTokenCounters({ input: null, cacheRead: null, cacheWrite: null, output: null });

/** Only the selected thread provides a baseline. A resumed thread may replay its earlier total before the turn. */
export class CodexUsageObservations {
  private sequence = 0;
  private previous: { counters: PartialTokenCounters; at: string | null } | null;

  constructor(resuming: boolean) {
    this.previous = resuming ? null : { counters: zero, at: null };
  }

  start(at: string): void {
    if (this.previous?.at === null) this.previous.at = at;
  }

  observe(counters: PartialTokenCounters, scope: 'active' | 'restored' | 'outside_turn' | 'child_thread',
    thread: unknown, at: string): UsageObservation {
    const previous = this.previous;
    if (scope !== 'child_thread') this.previous = { counters, at };
    const baseline = scope === 'active' || scope === 'outside_turn' ? previous : null;
    const delta = baseline ? Object.fromEntries(TOKEN_COUNTER_KEYS.map(key => {
      const before = baseline.counters[key], after = counters[key];
      return [key, before === null || after === null ? null : after - before];
    })) as PartialTokenCounters : unknown;
    const reset = Object.values(delta).some(n => n !== null && n < 0);
    const usage = partialTokenCounters(delta);
    const sourceThread = scope === 'child_thread' ? usageObservationId(thread) : null;
    const key = `notification:${++this.sequence}`;
    // A child thread's notification names the thread itself. It does not attest to the parent thread.
    const id = sourceThread ? usageObservationId(`${sourceThread}:${key}`) ?? key : key;
    return { unit: 'notification', id,
      parentId: null,
      time: { at, source: 'notification', since: baseline?.at && baseline.at <= at ? baseline.at : null },
      counters: usage, final: baseline !== null, scope: scope === 'active' && baseline !== null ? 'run' : 'outside',
      reason: scope !== 'active' ? scope : !previous ? 'baseline_missing' : reset ? 'counter_reset'
        : Object.values(usage).includes(null) ? 'missing_counters' : null, stepIds: [] };
  }
}
