import type { Boundary } from './history-turn-boundaries.js';

type TurnTimes = { start: number; report: number | null };

export function deliverableTurnTimeline(boundaries: readonly Pick<Boundary, 'from' | 'result'>[]): TurnTimes[] {
  return boundaries.map(({ from, result }) => ({
    start: Date.parse(from), report: result ? Date.parse(result.at) : null,
  }));
}

/**
 * A version belongs to the turn in progress when it was added. The gap after a report
 * belongs to the upcoming turn, or to the slot after the last turn if no turn has started.
 * The returned index is zero-based; timeline.length denotes that last slot.
 */
export function deliverableTurnAt(timeline: readonly TurnTimes[], at: string): number | null {
  const time = Date.parse(at);
  if (!timeline.length || !Number.isFinite(time) || time < timeline[0]!.start) return null;
  let low = 0, high = timeline.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (timeline[middle]!.start <= time) low = middle + 1;
    else high = middle;
  }
  const report = timeline[low - 1]!.report;
  return report !== null && time > report ? low : low - 1;
}
