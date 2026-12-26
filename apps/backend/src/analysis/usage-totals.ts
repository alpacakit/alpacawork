/** What every Run cost, took and used, by day, week and month. */
import { addAnalysisDays, type AnalysisBucket, type AnalysisHead, type AnalysisUsageCostView } from '@alpacawork/contract/analysis';
import { runUsageMs, runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import type { RunFigures } from './compared-work.js';
import { accumulatorAt } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import { usageUnrecorded } from './run-cost.js';
import type { Slices } from './slices.js';
import { trendDays } from './trend-days.js';

type Totals = AnalysisUsageCostView['totals'];
type Sum = Omit<Totals['day'][number], 'from' | 'to' | 'complete'>;
const none = (): Sum => ({ cost: null, unpriced: 0, unrecorded: 0, runMs: 0, tokens: 0, output: 0, outputMs: 0 });
const add = (sum: Sum, more: Sum) => {
  if (more.cost !== null) sum.cost = (sum.cost ?? 0) + more.cost;
  sum.unpriced += more.unpriced;
  sum.unrecorded += more.unrecorded;
  sum.runMs += more.runMs;
  sum.tokens += more.tokens;
  sum.output += more.output;
  sum.outputMs += more.outputMs;
};

/** What a Run put out and the time it took for it: a Run with no tokens on record says nothing of the speed. */
function runOutput(run: FactLaunch, now: number) {
  const tokens = runUsageTokens(run);
  return tokens ? { output: tokens.output, outputMs: runUsageMs(run, now) } : { output: 0, outputMs: 0 };
}

/** Output tokens for each second these Runs ran, or null where none has tokens on record. */
export function outputSpeed(runs: readonly FactLaunch[], now: number): number | null {
  let output = 0, outputMs = 0;
  for (const run of runs) {
    const put = runOutput(run, now);
    output += put.output; outputMs += put.outputMs;
  }
  return outputMs ? output / outputMs * 1000 : null;
}

/** `launches`: those from the first day the trend counts (`trendStart`). */
export async function usageTotals(head: AnalysisHead, launches: Iterable<{ day: string; run: FactLaunch }>, figures: RunFigures, now: number, slices: Slices): Promise<Totals> {
  const days = new Map<string, Sum>();
  for (const { day, run } of launches) {
    const runMs = runUsageMs(run, now), counters = runUsageTokens(run), tokens = counters ? totalTokenCounters(counters) : 0;
    // A Run that used no tokens costs 0 to the other sums; here it says nothing of the price.
    const cost = tokens ? figures.cost(run) : null;
    add(accumulatorAt(days, day, none), { cost, unpriced: tokens && cost === null ? 1 : 0, unrecorded: usageUnrecorded(run) ? 1 : 0,
      runMs, tokens, ...runOutput(run, now) });
    if (slices.due) await slices.pause();
  }
  const counted = (bucket: AnalysisBucket) => trendDays(head, bucket).map(point => {
    const total = none();
    for (let day = point.from; day <= point.to; day = addAnalysisDays(day, 1)) {
      const sum = days.get(day);
      if (sum) add(total, sum);
    }
    // Today is still going on: alone it is not a day like the others.
    return { ...point, complete: point.complete && (bucket !== 'day' || point.to < head.today), ...total };
  });
  return { day: counted('day'), week: counted('week'), month: counted('month') };
}
