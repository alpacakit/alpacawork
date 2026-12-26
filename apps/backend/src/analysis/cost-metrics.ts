/** What the period's work cost at public prices: the accepted tasks one by one, and every Run by its model. */
import { addAnalysisDays, analysisTokenParts, analysisTokenTotal, countAnalysisDays, type AnalysisHead, type AnalysisTasksCostView, type AnalysisUsageCostView } from '@alpacawork/contract/analysis';
import { runUsageTokens } from '@alpacawork/contract';
import { acceptedLaunches, type AcceptedUnit } from './accepted-selection.js';
import { inDays } from './calendar.js';
import type { RunFigures } from './compared-work.js';
import { accumulatorAt } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import { perTaskTrend, taskFigures, type TaskFigures } from './per-task-trend.js';
import { median } from './rules.js';
import { usageUnrecorded } from './run-cost.js';
import type { Slices } from './slices.js';
import { usageIdentity } from './usage-axes.js';

type Role = ReturnType<RunFigures['roleOf']>;
const noRoles = (): Record<Role, number> => ({ owner: 0, worker: 0, reviewer: 0 });
const emptyDay = () => ({ accepted: 0, unpriced: 0, unrecorded: 0, tasks: [] as TaskFigures[], roles: noRoles() });
type Day = ReturnType<typeof emptyDay>;

function summed(days: Iterable<Day>) {
  const total = emptyDay();
  for (const day of days) {
    total.accepted += day.accepted; total.unpriced += day.unpriced; total.unrecorded += day.unrecorded; total.tasks.push(...day.tasks);
    for (const role of Object.keys(day.roles) as Role[]) total.roles[role] += day.roles[role];
  }
  const { tasks, ...counts } = total;
  return { ...counts, median: median(tasks.flatMap(({ cost }) => cost ?? [])) };
}

/** `accepted`: the tasks accepted from the first day the trend or the previous period needs (`perTaskStart`). */
export async function acceptedCosts(head: AnalysisHead, accepted: readonly (AcceptedUnit & { day: string })[], figures: RunFigures,
  slices: Slices): Promise<AnalysisTasksCostView> {
  const days = new Map<string, Day>();
  for (const each of accepted) {
    const counted = accumulatorAt(days, each.day, emptyDay), runs = acceptedLaunches(each), task = taskFigures(each.unit, runs, figures);
    counted.accepted++;
    counted.tasks.push(task);
    counted.unrecorded += Number(figures.unrecorded(runs));
    // A task with an unpriced Run is left out whole: a part of its cost would read as all of it.
    if (task.cost === null) counted.unpriced++;
    else for (const run of runs) counted.roles[figures.roleOf(run)] += figures.cost(run)!;
    if (slices.due) await slices.pause();
  }
  const within = (range: AnalysisHead['previous']) => range && summed([...days].flatMap(([day, counted]) => inDays(day, range) ? [counted] : []));
  return { head, counts: { value: within(head.period)!, previous: within(head.previous) },
    daily: Array.from({ length: countAnalysisDays(head.period.from, head.period.to) }, (_, at) => {
      const day = addAnalysisDays(head.period.from, at), value = days.get(day);
      return { day, ...summed(value ? [value] : []) };
    }),
    aiMsMedian: median([...days].flatMap(([day, { tasks }]) => inDays(day, head.period) ? tasks.map(({ aiMs }) => aiMs) : [])),
    perTask: perTaskTrend(head, new Map([...days].map(([day, { tasks }]) => [day, tasks]))) };
}

const TASKS_SHOWN = 6, WEEKS_SHOWN = 8;
type Part = { roles: Record<Role, number>; total: number };
const newPart = (): Part => ({ roles: noRoles(), total: 0 });
const add = (part: Part, role: Role, cost: number) => { part.roles[role] += cost; part.total += cost; };
const byTotal = (a: Part, b: Part) => b.total - a.total;

export async function modelCosts(head: AnalysisHead, launches: Iterable<{ day: string; root: string; run: FactLaunch }>, figures: RunFigures,
  titleOf: (task: string) => string, slices: Slices): Promise<Omit<AnalysisUsageCostView, 'totals'>> {
  const models = new Map<string, Part & { efforts: Map<string | null, Part>; tasks: Map<string, Part>; weeks: Map<string, number> }>();
  const used = new Map<string, { total: number; tasks: Set<string>; daily: number[] }>(), length = countAnalysisDays(head.period.from, head.period.to);
  let unpriced = 0, unrecorded = 0;
  const { to } = head.period, weekOf = (day: string) => {
    const back = Math.floor((Date.parse(to) - Date.parse(day)) / (7 * 86_400_000));
    return addAnalysisDays(to, -7 * back);
  };
  for (const { day, root, run } of launches) {
    const cost = figures.cost(run), tokens = analysisTokenTotal(analysisTokenParts(runUsageTokens(run)));
    if (tokens) {
      const model = accumulatorAt(used, usageIdentity(run, figures.reading.models).name, () => ({ total: 0, tasks: new Set(), daily: Array<number>(length).fill(0) }));
      model.total += tokens;
      model.tasks.add(root);
      model.daily[countAnalysisDays(head.period.from, day) - 1]! += tokens;
    }
    if (usageUnrecorded(run)) unrecorded++;
    if (cost === null) unpriced++;
    else if (cost > 0) {
      const role = figures.roleOf(run), { name, effort } = usageIdentity(run, figures.reading.models);
      const model = accumulatorAt(models, name, () => ({ ...newPart(), efforts: new Map(), tasks: new Map(), weeks: new Map() })), week = weekOf(day);
      add(model, role, cost);
      add(accumulatorAt(model.efforts, effort, newPart), role, cost);
      add(accumulatorAt(model.tasks, root, newPart), role, cost);
      model.weeks.set(week, (model.weeks.get(week) ?? 0) + cost);
    }
    if (slices.due) await slices.pause();
  }
  const ends = [...new Set([...models.values()].flatMap(model => [...model.weeks.keys()]))].sort().slice(-WEEKS_SHOWN);
  const rows = [...models].map(([model, part]) => ({ model, ...part })).sort(byTotal);
  return { head, unpriced, unrecorded, total: rows.reduce((sum, { total }) => sum + total, 0),
    weeks: ends.map(end => {
      const from = addAnalysisDays(end, -6);
      return { from: from < head.period.from ? head.period.from : from, to: end };
    }),
    models: rows.map(({ model, roles, total, efforts, tasks, weeks }) => ({ model, roles, total, weeks: ends.map(end => weeks.get(end) ?? 0),
      efforts: [...efforts].map(([effort, part]) => ({ effort, ...part })).sort(byTotal),
      tasks: [...tasks].map(([task, part]) => ({ task, title: titleOf(task), ...part })).sort(byTotal).slice(0, TASKS_SHOWN) })),
    tokens: { total: [...used.values()].reduce((sum, { total }) => sum + total, 0),
      models: [...used].map(([model, { total, tasks, daily }]) => ({ model, total, tasks: tasks.size, daily })).sort((a, b) => b.total - a.total) } };
}
