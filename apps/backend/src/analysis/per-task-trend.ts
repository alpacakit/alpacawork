/** What one accepted task took, by day, week and month: whether the work gets cheaper and faster, and by which models. */
import { addAnalysisDays, type AnalysisBucket, type AnalysisHead, type AnalysisTasksCostView } from '@alpacawork/contract/analysis';
import type { RunFigures } from './compared-work.js';
import { acceptanceOf, coreAiMs, coreTokens, withoutCorrection } from './core-metrics.js';
import { accumulatorAt, metricsStart } from './daily-metrics.js';
import type { FactLaunch, Unit } from './facts.js';
import { median } from './rules.js';
import { trendDays, trendStart } from './trend-days.js';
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

/** The days whose accepted tasks each point counts: for a day, the seven days to it, since few are accepted in one. */
const acceptedDays = (head: Pick<AnalysisHead, 'period' | 'firstDay'>, bucket: AnalysisBucket) => bucket !== 'day' ? trendDays(head, bucket)
  : trendDays(head, 'day').map(({ to }) => { const from = addAnalysisDays(to, -6); return { from, to, complete: head.firstDay !== null && head.firstDay <= from }; });

/** The first day the trend or the previous period counts. */
export const perTaskStart = (head: AnalysisHead) => [metricsStart(head), trendStart(head)].sort()[0]!;

export function perTaskTrend(head: AnalysisHead, accepted: ReadonlyMap<string, readonly TaskFigures[]>): PerTask {
  const names = new Map<string, number>();
  const counted = (bucket: AnalysisBucket) => acceptedDays(head, bucket).map(days => {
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
    ...days, accepted: tasks.length, withoutCorrection: tasks.filter(({ good }) => good).length,
    cost: median(tasks.flatMap(({ cost }) => cost ?? [])), aiMs: median(tasks.map(({ aiMs }) => aiMs)), tokens: median(tasks.map(({ tokens }) => tokens)),
    models: models && [...names.keys()].map(model => models.get(model) ?? 0),
  }));
  return { models: [...names.keys()], day: written('day'), week: written('week'), month: written('month') };
}
