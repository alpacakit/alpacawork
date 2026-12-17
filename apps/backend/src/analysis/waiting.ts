import { analysisWaitAges, analysisWaitingValues, type AnalysisWaitingCounts, type AnalysisWaitAgeCounts } from '@alpacawork/contract/analysis';
import { unitWaits, type Unit } from './facts.js';
import type { UserWait } from './rules.js';
import type { Slices } from './slices.js';

const DAY = 86_400_000;
const ageStarts = { under1Day: 0, from1To3Days: DAY, from3To7Days: 3 * DAY, atLeast7Days: 7 * DAY } as const;

const oldestFirst = [...analysisWaitAges].reverse();
export const waitAge = (ms: number) => oldestFirst.find(age => ageStarts[age] <= ms)!;

export function waitAt(waits: readonly UserWait[], at: number) {
  for (let i = waits.length - 1; i >= 0; i--) {
    const wait = waits[i]!;
    if (wait.from <= at) return at < wait.to ? wait : undefined;
  }
  return undefined;
}

type Snapshot = { waitingForUser: AnalysisWaitingCounts; waitAges: AnalysisWaitAgeCounts };

/** Count only at the requested instants. Each interval adds and removes its contribution at the affected points. */
export async function waitingSnapshots(units: readonly Unit[], times: readonly number[], slices: Slices) {
  const points = [...new Set(times)].sort((a, b) => a - b);
  const changes = points.map(() => ({ review: 0, answer: 0, under1Day: 0, from1To3Days: 0, from3To7Days: 0, atLeast7Days: 0 }));
  const firstAtOrAfter = (time: number) => {
    let from = 0, to = points.length;
    while (from < to) {
      const mid = Math.floor((from + to) / 2);
      if (points[mid]! < time) from = mid + 1;
      else to = mid;
    }
    return from;
  };
  const add = (key: typeof analysisWaitingValues[number], from: number, to: number) => {
    if (from >= to) return;
    changes[from]![key]++;
    if (to < points.length) changes[to]![key]--;
  };

  for (const unit of units) {
    for (const wait of unitWaits(unit)) {
      const from = firstAtOrAfter(wait.from), to = firstAtOrAfter(wait.to);
      if (from === to) continue;
      add(wait.kind, from, to);
      let end = to;
      for (const age of oldestFirst) {
        const start = Math.min(end, Math.max(from, firstAtOrAfter(wait.since + ageStarts[age])));
        add(age, start, end);
        end = start;
      }
    }
    if (slices.due) await slices.pause();
  }

  const snapshots = new Map<number, Snapshot>();
  const counts = { review: 0, answer: 0, under1Day: 0, from1To3Days: 0, from3To7Days: 0, atLeast7Days: 0 };
  points.forEach((point, index) => {
    for (const key of analysisWaitingValues) counts[key] += changes[index]![key];
    const { review, answer, ...waitAges } = counts;
    snapshots.set(point, { waitingForUser: { review, answer }, waitAges });
  });
  return snapshots;
}
