/** What one accepted task took, by day, week and month: whether the work gets cheaper and faster, and by which models. */
import { addAnalysisDays, type AnalysisBucket, type AnalysisDays, type AnalysisHead, type AnalysisTasksCostView } from '@alpacawork/contract/analysis';
import { buckets, bucketStart } from './calendar.js';
import type { RunFigures } from './compared-work.js';
import { weeksOf } from './compare-views.js';
import { acceptanceOf, coreAiMs, coreTokens, withoutCorrection } from './core-metrics.js';
import { accumulatorAt, metricsStart } from './daily-metrics.js';
import type { FactLaunch, Unit } from './facts.js';
import { median } from './rules.js';
import { usageIdentity } from './usage-axes.js';

/** `shares`: the part of its cost each model took; null when it has no cost to share. */
export type TaskFigures = { good: boolean; cost: number | null; aiMs: number; tokens: number; shares: ReadonlyMap<string, number> | null };
type PerTask = AnalysisTasksCostView['perTask'];

/** `runs`: those that worked on it until its acceptance. */
export function taskFigures(unit: Unit, runs: readonly FactLaunch[], figures: RunFigures): TaskFigures {
  const cost = figures.total(runs), { firstTokens, laterTokens } = coreTokens(unit), shares = new Map<string, number>();
  if (cost) for (const run of runs) {
    const part = figures.cost(run)! / cost, { name } = usageIdentity(run, figures.reading.models);
    if (part) shares.set(name, (shares.get(name) ?? 0) + part);
  }
  return { good: withoutCorrection(acceptanceOf(unit)), cost, aiMs: coreAiMs(unit), tokens: firstTokens + laterTokens, shares: cost ? shares : null };
}

/** The days each point of the trend counts. */
export function trendDays({ period, firstDay }: Pick<AnalysisHead, 'period' | 'firstDay'>, bucket: AnalysisBucket): (AnalysisDays & { complete: boolean })[] {
  if (bucket === 'day') return buckets(period.from, period.to, 'day')
    .map(({ to }) => ({ from: addAnalysisDays(to, -6), to }))
    .map(days => ({ ...days, complete: firstDay !== null && firstDay <= days.from }));
  if (bucket === 'week') return weeksOf(period, Infinity)
    .map(days => ({ ...days, complete: firstDay !== null && firstDay <= days.from }));
  const last = bucketStart(period.to, 'month'), before = bucketStart(addAnalysisDays(last, -1), 'month'), first = bucketStart(period.from, 'month');
  return buckets(first < before ? first : before, period.to, 'month')
    .map(month => ({ ...month, complete: month.complete && firstDay !== null && firstDay <= month.from }));
}

/** The first day the trend or the previous period counts. */
export const perTaskStart = (head: AnalysisHead) =>
  [metricsStart(head), ...(['week', 'month'] as const).map(bucket => trendDays(head, bucket)[0]!.from)].sort()[0]!;

export function perTaskTrend(head: AnalysisHead, accepted: ReadonlyMap<string, readonly TaskFigures[]>): PerTask {
  const names = new Map<string, number>();
  const counted = (bucket: AnalysisBucket) => trendDays(head, bucket).map(days => {
    const tasks: TaskFigures[] = [], models = new Map<string, number>();
    for (let day = days.from; day <= days.to; day = addAnalysisDays(day, 1)) tasks.push(...accepted.get(day) ?? []);
    const shared = tasks.flatMap(({ shares }) => shares ?? []);
    for (const shares of shared) for (const [model, share] of shares) {
      accumulatorAt(names, model, () => names.size);
      models.set(model, (models.get(model) ?? 0) + share / shared.length);
    }
    return { days, tasks, models: shared.length ? models : null };
  });
  const points = { day: counted('day'), week: counted('week'), month: counted('month') };
  const written = (bucket: AnalysisBucket) => points[bucket].map(({ days, tasks, models }): PerTask['day'][number] => ({
    ...days, accepted: tasks.length, unpriced: tasks.filter(({ cost }) => cost === null).length, withoutCorrection: tasks.filter(({ good }) => good).length,
    cost: median(tasks.flatMap(({ cost }) => cost ?? [])), aiMs: median(tasks.map(({ aiMs }) => aiMs)), tokens: median(tasks.map(({ tokens }) => tokens)),
    models: models && [...names.keys()].map(model => models.get(model) ?? 0),
  }));
  return { models: [...names.keys()], day: written('day'), week: written('week'), month: written('month') };
}
