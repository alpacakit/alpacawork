import { OUTPUT_WINDOW_SECONDS, type RunOutput } from '@alpacawork/contract/run';
import type { ModelOutputEvent } from '../agents/adapters/types.js';

type Call = { from: number; to: number; tokens: number };
const oldestSecond = (second: number) => second - OUTPUT_WINDOW_SECONDS + 1;

/** The latest second an end was read in, and the latest before that one. */
class ReadSeconds {
  private latest = -1;
  private earlier = -1;

  read(second: number): void {
    if (second <= this.latest) return;
    this.earlier = this.latest;
    this.latest = second;
  }

  /** The latest end read before `second`, or -1. */
  before(second: number): number {
    return this.latest < second ? this.latest : this.earlier;
  }
}

/** One Run's display projection, updated only by observations from its stdout reader. */
export class OutputLedger {
  private readonly buckets = new Map<number, number>();
  private readonly calls = new Map<string, Call>();
  private turnStarted: number | null = null;
  private readonly callEnds = new ReadSeconds();
  private readonly toolEnds = new ReadSeconds();
  private lastActivity = -1;
  private measured = false;
  private cutoff = 0;

  observe(event: ModelOutputEvent, second: number): boolean {
    if (event.kind === 'turn_started') {
      this.turnStarted ??= second;
      return false;
    }
    if (event.kind === 'turn_ended') {
      this.turnStarted = null;
      this.calls.clear();
      return false;
    }

    const previous = event.id === undefined ? undefined : this.calls.get(event.id);
    if (previous?.tokens === event.tokens) return false;
    // The agent may say when the call ended; it cannot have ended after we read it.
    const readEnd = event.endedSecond === undefined ? second : Math.min(second, event.endedSecond);
    const to = Math.max(readEnd, previous?.to ?? readEnd);
    // A tool's end moves the start only where the count comes before the call's own tools: after them, the tool that
    // just ended is this call's, and starting there would squeeze the whole call into that second. Only ends read before
    // the count's own second bound it: an agent can hold its updates back and send several calls and tools at once, and
    // what came with the count says nothing of when the call began. Counts read together so share one span.
    const start = event.startedSecond
      ?? Math.max(this.turnStarted ?? -1, this.callEnds.before(to), event.followsTools ? -1 : this.toolEnds.before(to));
    // A call longer than the window keeps its whole span, so its recent seconds hold only their own share. A bridge's
    // span is inferred, so a wait that no event ends counts in it, as does the call's own tool when its count follows it.
    const from = previous?.from ?? Math.max(0, Math.min(to, start < 0 ? oldestSecond(to) : start));
    const next = { from, to, tokens: event.tokens };

    this.prune(to);
    if (previous) this.apply(previous, -1);
    this.apply(next, 1);
    if (event.id !== undefined) this.calls.set(event.id, next);
    this.callEnds.read(to);
    this.lastActivity = Math.max(this.lastActivity, to);
    this.measured = true;
    return true;
  }

  tool(second: number, ended: boolean): void {
    if (ended) this.toolEnds.read(second);
    this.lastActivity = Math.max(this.lastActivity, second);
  }

  snapshot(second: number): RunOutput | undefined {
    if (!this.measured) return undefined;
    this.prune(second);
    return { buckets: [...this.buckets].sort(([a], [b]) => a - b), lastActivityAt: this.lastActivity };
  }

  discard(): boolean {
    if (!this.measured) return false;
    this.measured = false;
    this.buckets.clear();
    this.calls.clear();
    return true;
  }

  private prune(second: number): void {
    const cutoff = oldestSecond(second);
    if (cutoff <= this.cutoff) return;
    this.cutoff = cutoff;
    for (const bucket of this.buckets.keys()) if (bucket < cutoff) this.buckets.delete(bucket);
  }

  /**
   * Integer shares sum to the source count, including when it does not divide evenly. A count smaller than its call's
   * seconds takes only the latest of them: a gap inside a call would read as time between calls, and the speed would
   * make up its seconds from older output.
   */
  private apply(call: Call, direction: 1 | -1): void {
    const from = Math.max(call.from, call.to - call.tokens + 1);
    const seconds = call.to - from + 1;
    const base = Math.floor(call.tokens / seconds), remainder = call.tokens % seconds;
    for (let second = Math.max(from, this.cutoff); second <= call.to; second++) {
      const offset = second - from;
      const extra = Math.floor((offset + 1) * remainder / seconds) - Math.floor(offset * remainder / seconds);
      const next = (this.buckets.get(second) ?? 0) + direction * (base + extra);
      if (next) this.buckets.set(second, next);
      else this.buckets.delete(second);
    }
  }
}
