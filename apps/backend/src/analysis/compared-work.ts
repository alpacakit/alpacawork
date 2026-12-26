/** Accepted work with what it can be compared by: who made it, its size, the skills read, its checks and its cost. */
import type { DatabaseSync } from 'node:sqlite';
import type { AnalysisWorkSize } from '@alpacawork/contract/analysis-place';
import { runUsageTokens } from '@alpacawork/contract';
import { runIdOf } from '@alpacawork/contract/run';
import { talliesSkillReads } from '../agents/adapters/tally.js';
import { acceptedLaunches, type AcceptedUnit } from './accepted-selection.js';
import { judgmentPattern, type CheckRecord, type Judgment } from './check-metrics.js';
import { workSize } from './comparison.js';
import { acceptanceOf, coreAiMs, withoutCorrection } from './core-metrics.js';
import { accumulatorAt } from './daily-metrics.js';
import type { AnalysisFacts, FactLaunch } from './facts.js';
import { runCost, totalCost, usageUnrecorded, usedTokens, type RatesOf } from './run-cost.js';
import type { Slices } from './slices.js';
import { usageIdentity, modelKeyOf } from './usage-axes.js';

export type RunReading = {
  models: ReadonlyMap<string, string>;
  ratesOf: RatesOf;
  /** The skills a Run read; null when its record does not tell. */
  skillsOf: (run: string) => readonly string[] | null;
  /** The Runs that judged a review item, with how many verdicts each sent. */
  verdictsBy: ReadonlyMap<string, number>;
};

export type UnitIdentity = { task: string; title: string; requestedAt: number; day: string };
/** One piece of work compared: a whole accepted task or, under one check, one item of it. */
export type Work = {
  unit: UnitIdentity; good: boolean; cost: number | null; tokens: number; unrecorded: boolean; size: AnalysisWorkSize | null; aiMs: number;
  /** The top folders of the checks it was judged by. */
  folders: ReadonlySet<string>;
  /** The model that made it; null when no Run made anything. */
  maker: string | null;
  skills: ReadonlySet<string>;
  /** Whether every making Run's record tells which skills it read. */
  skillsKnown: boolean;
};
export type WorkUnit = Work & { items: readonly WorkItem[]; runs: ReadonlyMap<string, FactLaunch> };
export type WorkItem = Work & {
  key: string; label: string; folder: string | null; review: boolean; task: string; judged: readonly Judgment[]; ng: number; regressed: number; repeated: number;
  /** What fixing it cost; 0 when it never got NG. */
  rework: number;
};

const verdictsBy = new WeakMap<AnalysisFacts, ReadonlyMap<string, number>>();
/** The Runs that sent verdicts on review items, with how many each sent: the whole log is read once for the same facts. */
export function readVerdictsBy(db: DatabaseSync, facts: AnalysisFacts): ReadonlyMap<string, number> {
  let read = verdictsBy.get(facts);
  if (!read) verdictsBy.set(facts, read = new Map(db.prepare(`SELECT e.run_id AS run,count(*) AS verdicts FROM checklist_events a
    JOIN checklist_events e ON e.task_id=a.task_id AND e.item=a.item AND e.kind IN ('ok','ng') AND e.run_id IS NOT NULL
    WHERE a.kind='added' AND a.detail->>'$.how'='review' GROUP BY e.run_id`).all()
    .map(row => [runIdOf(Number(row.run))!, Number(row.verdicts)])));
  return read;
}

/** Tells a Run that judged review items. An owner can send NG on one without having reviewed it. */
export const judgedBy = (verdictsBy: ReadonlyMap<string, number>) => (run: FactLaunch) => run.role !== 'owner' && verdictsBy.has(run.id);

/** The Runs of the model and effort that wrote the most among those that did not judge, the one that wrote the most first. */
export function makerRuns(runs: readonly FactLaunch[], judges: (run: FactLaunch) => boolean, models: ReadonlyMap<string, string>) {
  const groups = new Map<string, { model: string; runs: FactLaunch[]; written: number }>(), written = (run: FactLaunch) => runUsageTokens(run)?.output || 1;
  for (const run of runs) if (!judges(run)) {
    const model = madeWith(run, models), group = accumulatorAt(groups, model, () => ({ model, runs: [], written: 0 }));
    group.runs.push(run);
    group.written += written(run);
  }
  const [most] = [...groups.values()].sort((a, b) => b.written - a.written || a.model.localeCompare(b.model, 'en'));
  return most ? most.runs.sort((a, b) => written(b) - written(a)) : [];
}
function madeWith(run: FactLaunch, models: ReadonlyMap<string, string>) {
  const { name, effort } = usageIdentity(run, models);
  return modelKeyOf(name, effort).label;
}

export class RunFigures {
  private readonly costs = new Map<string, number | null>();
  private readonly skillsRead = new Map<string, readonly string[] | null>();
  readonly judges: (run: FactLaunch) => boolean;
  constructor(readonly reading: RunReading) { this.judges = judgedBy(reading.verdictsBy); }
  roleOf(run: FactLaunch) { return run.role === 'owner' ? 'owner' : this.judges(run) ? 'reviewer' : 'worker'; }
  modelOf(run: FactLaunch) {
    return madeWith(run, this.reading.models);
  }
  cost(run: FactLaunch) {
    let cost = this.costs.get(run.id);
    if (cost === undefined) this.costs.set(run.id, cost = runCost(run, this.reading.models, this.reading.ratesOf));
    return cost;
  }
  unrecorded(runs: readonly FactLaunch[]) { return runs.some(usageUnrecorded); }
  total(runs: readonly FactLaunch[]) { return totalCost(runs.map(run => this.cost(run))); }
  tokens(runs: readonly FactLaunch[]) { return runs.reduce((sum, run) => sum + usedTokens(run), 0); }
  /** The model that wrote the most among the Runs that did not judge. */
  maker(runs: readonly FactLaunch[]) {
    const [run] = makerRuns(runs, this.judges, this.reading.models);
    return run ? this.modelOf(run) : null;
  }
  private skillsOf(run: FactLaunch) {
    let read = this.skillsRead.get(run.id);
    if (read === undefined) this.skillsRead.set(run.id, read = talliesSkillReads(run.provider) ? this.reading.skillsOf(run.id) : null);
    return read;
  }
  skills(runs: readonly FactLaunch[]) {
    const names = new Set<string>();
    let known = true;
    for (const run of runs) if (!this.judges(run)) {
      const read = this.skillsOf(run);
      if (!read) known = false;
      else for (const name of read) names.add(name);
    }
    return { skills: names, skillsKnown: known };
  }
}

/** When the scope's first check was judged: the size of work accepted before then cannot be told from its checks. */
const checkedSince = new WeakMap<AnalysisFacts, number>();
function firstJudgment(facts: AnalysisFacts) {
  let first = checkedSince.get(facts);
  if (first === undefined) {
    first = Infinity;
    for (const { checks } of facts.process.values()) for (const { judged } of checks)
      if (judged.length) first = Math.min(first, judged[0]!.at);
    checkedSince.set(facts, first);
  }
  return first;
}

const foldersOf = (checks: readonly Pick<CheckRecord, 'category'>[]) =>
  new Set(checks.flatMap(({ category }) => category === null ? [] : [category.split('/')[0]!]));
const runMs = (runs: readonly FactLaunch[], end: number) =>
  runs.reduce((sum, run) => sum + Math.max(0, (run.ended ?? end) - run.started), 0);

export async function comparedUnits(accepted: readonly (AcceptedUnit & { day: string })[], facts: AnalysisFacts, figures: RunFigures,
  slices: Slices): Promise<WorkUnit[]> {
  const units: WorkUnit[] = [], since = firstJudgment(facts);
  for (const each of accepted) {
    const { unit, at, day } = each, runs = acceptedLaunches(each).sort((a, b) => a.started - b.started);
    const records = unit.taskIds.flatMap(task => (facts.process.get(task)?.checks ?? [])
      .flatMap(check => check.excluded ? [] : [{ task, check }]));
    const work: Work = {
      unit: { task: unit.node.id, title: unit.node.title, requestedAt: Date.parse(unit.outcome.requestedAt), day },
      good: withoutCorrection(acceptanceOf(unit)), cost: figures.total(runs), tokens: figures.tokens(runs), unrecorded: figures.unrecorded(runs), aiMs: coreAiMs(unit),
      size: at < since ? null : workSize(records.length), maker: figures.maker(runs), ...figures.skills(runs),
      folders: foldersOf(records.map(({ check }) => check)),
    };
    units.push({ ...work, items: itemsOf(work, runs, records, figures), runs: new Map(runs.map(run => [run.id, run])) });
    if (slices.due) await slices.pause();
  }
  return units;
}

function itemsOf({ unit, size }: Work, launches: readonly FactLaunch[], records: readonly { task: string; check: CheckRecord }[],
  figures: RunFigures): WorkItem[] {
  const byTask = new Map<string, FactLaunch[]>();
  for (const run of launches) accumulatorAt(byTask, run.task, () => []).push(run);
  const items = records.filter(({ check }) => check.judged.length).map(({ task, check }) => {
    const judged = check.judged, last = judged.at(-1)!.at, first = judged[0]!, runs = byTask.get(task) ?? [];
    const until = runs.filter(run => run.started <= last), before = runs.filter(run => run.started <= first.at);
    const failed = judged.find(({ ok }) => !ok);
    const { ng, regressed, repeated } = judgmentPattern(judged);
    return { fixing: failed ? until.filter(run => run.started >= failed.at) : [], item: {
      unit, key: check.key, label: check.label, folder: check.category, review: check.how === 'review', task, judged, ng, regressed, repeated, rework: 0,
      good: first.ok, cost: figures.total(until), tokens: figures.tokens(until), unrecorded: figures.unrecorded(until), size, folders: foldersOf([check]), aiMs: runMs(until, last),
      maker: figures.maker(before), ...figures.skills(before) } satisfies WorkItem };
  });
  // Runs that fixed several checks at once are shared evenly by them, so that the checks' costs add up to what was spent.
  const shared = new Map<string, number>();
  for (const { fixing } of items) for (const run of fixing) shared.set(run.id, (shared.get(run.id) ?? 0) + 1);
  return items.map(({ item, fixing }) => ({ ...item,
    rework: fixing.reduce((sum, run) => sum + (figures.cost(run) ?? 0) / shared.get(run.id)!, 0) }));
}
