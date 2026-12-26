/** What every Run cost, took and used, by day, week and month. */
import { addAnalysisDays, type AnalysisBucket, type AnalysisHead, type AnalysisUsageCostView } from '@alpacawork/contract/analysis';
import { runUsageMs, runUsageTokens, totalTokenCounters } from '@alpacawork/contract';
import type { RunFigures } from './compared-work.js';
import { accumulatorAt } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import type { Slices } from './slices.js';
import { trendDays } from './trend-days.js';

type Totals = AnalysisUsageCostView['totals'];
type Sum = Omit<Totals['day'][number], 'from' | 'to' | 'complete'>;
const none = (): Sum => ({ cost: null, runMs: 0, tokens: 0, output: 0, outputMs: 0 });
const add = (sum: Sum, more: Sum) => {
  if (more.cost !== null) sum.cost = (sum.cost ?? 0) + more.cost;
  sum.runMs += more.runMs;
  sum.tokens += more.tokens;
  sum.output += more.output;
  sum.outputMs += more.outputMs;
};

/** `launches`: those from the first day the trend counts (`trendStart`). */
export async function usageTotals(head: AnalysisHead, launches: Iterable<{ day: string; run: FactLaunch }>, figures: RunFigures, now: number, slices: Slices): Promise<Totals> {
  const days = new Map<string, Sum>();
  for (const { day, run } of launches) {
    const runMs = runUsageMs(run, now), tokens = runUsageTokens(run);
    add(accumulatorAt(days, day, none), { cost: figures.cost(run), runMs,
      tokens: tokens ? totalTokenCounters(tokens) : 0, output: tokens?.output ?? 0, outputMs: tokens ? runMs : 0 });
    if (slices.due) await slices.pause();
  }
  const counted = (bucket: AnalysisBucket) => trendDays(head, bucket).map(point => {
    const total = none();
    for (let day = point.from; day <= point.to; day = addAnalysisDays(day, 1)) {
      const sum = days.get(day);
      if (sum) add(total, sum);
    }
    return { ...point, ...total };
  });
  return { day: counted('day'), week: counted('week'), month: counted('month') };
}
