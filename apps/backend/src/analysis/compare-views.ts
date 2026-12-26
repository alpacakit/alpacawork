/** The rows of `analysis compare` by model, reviewer, skill and check: what each group of the selected work came to. */
import { addAnalysisDays, type AnalysisDays } from '@alpacawork/contract/analysis';
import type { AnalysisCheckOrder, AnalysisCompareDetail, AnalysisCompareInput, AnalysisCompareRow, AnalysisCompareSide,
  AnalysisCompareWork } from '@alpacawork/contract/analysis-compare';
import { countedVerdicts, type AcceptedCheck } from './check-metrics.js';
import { costTag, qualityTag, relativeCost, type sizeMedians } from './comparison.js';
import { accumulatorAt } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import type { RunFigures, Work, WorkItem, WorkUnit } from './compared-work.js';
import { median, SHARE_MINIMUM } from './rules.js';

type Medians = ReturnType<typeof sizeMedians>;
type Detail<By extends AnalysisCompareDetail['by']> = Extract<AnalysisCompareDetail, { by: By }>;
const isItem = (work: Work): work is WorkItem => 'judged' in work;
const sum = (values: Iterable<number>) => { let total = 0; for (const value of values) total += value; return total; };
const good = (work: readonly Work[]) => ({ good: sum(work.map(each => Number(each.good))), count: work.length });
const costs = (work: readonly Work[]) => work.flatMap(each => each.cost === null ? [] : [each.cost]);
const byName = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key, 'en', { numeric: true });

export function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string | null) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== null) accumulatorAt(groups, key, () => []).push(item);
  }
  return groups;
}

/** The work the filters leave: whole tasks, or the items of the check they are compared under. */
export function selectWork(units: readonly WorkUnit[], input: AnalysisCompareInput): readonly Work[] {
  const all: readonly Work[] = input.check === undefined ? units : units.flatMap(unit => unit.items.filter(item => item.key === input.check));
  return all.filter(matches(input));
}
export const selectItems = (units: readonly WorkUnit[], input: AnalysisCompareInput) =>
  units.flatMap(unit => unit.items).filter(item => (input.check === undefined || item.key === input.check) && matches(input)(item));
function matches({ size, folder, model, skill, since }: AnalysisCompareInput) {
  const from = since === undefined ? -Infinity : Date.parse(since);
  return (work: Work) => (size === undefined || work.size === size) && (folder === undefined || work.folders.has(folder)) &&
    (model === undefined || work.maker === model) && (skill === undefined || work.skills.has(skill)) && work.unit.requestedAt >= from;
}

function sideOf(work: readonly Work[], medians: Medians): AnalysisCompareSide {
  const priced = work.filter(each => each.cost !== null);
  return { ...good(work), cost: median(costs(priced)), priced: priced.length, tokens: median(priced.map(each => each.tokens)), ...relativeCost(work, medians), aiMs: median(work.map(each => each.aiMs)) };
}
const workRow = (work: Work): AnalysisCompareWork =>
  ({ task: work.unit.task, title: work.unit.title, good: work.good, cost: work.cost, ng: isItem(work) ? work.ng : null });

export function byMaker(work: readonly Work[], units: ReadonlyMap<string, WorkUnit>, figures: RunFigures, medians: Medians,
  usual: string | null, input: Pick<AnalysisCompareInput, 'base' | 'check'>, ruleChange: string | null) {
  const groups = groupBy(work, each => each.maker);
  const base = groups.get(input.base ?? usual ?? '') ? input.base ?? usual : null, against = base === null ? null : groups.get(base)!;
  const rows = [...groups].map(([key, made]): AnalysisCompareRow<'model'> => {
    const later = ruleChange === null ? null : made.filter(each => each.unit.requestedAt >= Date.parse(ruleChange));
    const compared = against && key !== base;
    return { key, ...sideOf(made, medians), totalCost: sum(costs(made)),
      ownCost: input.check !== undefined ? null
        : sum(made.flatMap(each => each.cost === null ? [] : [...units.get(each.unit.task)!.runs.values()])
          .map(run => figures.modelOf(run) === key ? figures.cost(run) ?? 0 : 0)),
      sinceRuleChange: later && { ...good(later), cost: median(costs(later)) },
      quality: compared ? qualityTag(good(against), good(made)) : null, costDifference: compared ? costTag(against, made) : null };
  });
  return { base, rows: rows.sort((a, b) => b.count - a.count || byName(a, b)) };
}

export const workRows = (work: readonly Work[]) =>
  [...work].sort((a, b) => Number(a.good) - Number(b.good) || (b.cost ?? 0) - (a.cost ?? 0)).map(workRow);

type Verdict = { item: WorkItem; ok: boolean; first: boolean; run: FactLaunch; next: { ok: boolean; run: FactLaunch } | null };
/** Every verdict a reviewing Run sent on the review items, with the reviewer's next one on the same item. */
export function* reviewVerdicts(items: readonly WorkItem[], units: ReadonlyMap<string, WorkUnit>, figures: RunFigures): Generator<Verdict> {
  for (const item of items) {
    if (!item.review) continue;
    const { runs } = units.get(item.unit.task)!;
    const reviewed = item.judged.flatMap(({ run: id, ok }, index) => {
      const run = id === null ? undefined : runs.get(id);
      return run && figures.judges(run) ? [{ ok, first: index === 0, run }] : [];
    });
    for (const [index, { ok, first, run }] of reviewed.entries()) yield { item, ok, first, run, next: reviewed[index + 1] ?? null };
  }
}

export function byReviewer(verdicts: readonly Verdict[], figures: RunFigures) {
  const rows = [...groupBy(verdicts, verdict => figures.modelOf(verdict.run))].map(([key, sent]): AnalysisCompareRow<'reviewer'> => {
    const first = sent.filter(verdict => verdict.first), ok = sent.filter(verdict => verdict.ok), again = ok.filter(verdict => verdict.next);
    return { key, verdicts: sent.length, firstVerdicts: first.length, firstNg: first.filter(verdict => !verdict.ok).length,
      ok: ok.length, rechecked: again.length,
      recheckedByAnother: again.filter(({ next }) => figures.modelOf(next!.run) !== key).length,
      recheckedNg: again.filter(({ next }) => !next!.ok).length,
      cost: median(sent.flatMap(({ run }) => {
        const cost = figures.cost(run);
        return cost === null ? [] : [cost / figures.reading.verdictsBy.get(run.id)!];
      })) };
  });
  return rows.sort((a, b) => b.verdicts - a.verdicts || byName(a, b));
}

export const recheckedNgRows = (verdicts: readonly Verdict[], figures: RunFigures, model: string) =>
  [...groupBy(verdicts.filter(({ run, ok, next }) => ok && next && !next.ok && figures.modelOf(run) === model), ({ item }) => item.unit.task)]
    .map(([, found]) => ({ task: found[0]!.item.unit.task, title: found[0]!.item.unit.title,
      checks: [...groupBy(found, ({ item }) => item.key)].map(([key, of]) => ({ key, label: of[0]!.item.label, folder: of[0]!.item.folder, count: of.length })) }));

/** Work whose record does not tell which skills were read is on neither side. */
function bySkillUse<T extends Work>(work: readonly T[], skill: string) {
  return { used: work.filter(each => each.skillsKnown && each.skills.has(skill)), unused: work.filter(each => each.skillsKnown && !each.skills.has(skill)) };
}
const skillCounts = (work: readonly Work[]) => {
  const counts = new Map<string, number>();
  for (const each of work) if (each.skillsKnown) for (const skill of each.skills) counts.set(skill, (counts.get(skill) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || byName(a, b));
};
/** Skills, those with the most work on both sides first; `render` makes one row, so that only the rows sent are compared. */
export function bySkill(work: readonly Work[], medians: Medians) {
  const told = work.filter(each => each.skillsKnown).length, both = (count: number) => Math.min(count, told - count);
  return { keys: skillCounts(work).sort((a, b) => both(b.count) - both(a.count)).map(({ key }) => key), render: (key: string): AnalysisCompareRow<'skill'> => {
    const { used, unused } = bySkillUse(work, key);
    return { key, used: sideOf(used, medians), unused: sideOf(unused, medians),
      quality: qualityTag(good(unused), good(used)), costDifference: costTag(unused, used) };
  } };
}
const SAME_MODEL_ROWS = 8;
export function skillDetail(work: readonly Work[], skill: string, medians: Medians): Detail<'skill'> {
  const { used, unused } = bySkillUse(work, skill), without = groupBy(unused, each => each.maker);
  const models = [...groupBy(used, each => each.maker)].flatMap(([model, made]) => {
    const other = without.get(model);
    return other ? [{ model, made, other, fewer: Math.min(made.length, other.length) }] : [];
  }).sort((a, b) => b.fewer - a.fewer || a.model.localeCompare(b.model, 'en')).slice(0, SAME_MODEL_ROWS);
  return { by: 'skill', models: models.map(({ model, made, other }) => ({ model, used: sideOf(made, medians), unused: sideOf(other, medians),
    quality: qualityTag(good(other), good(made)) })) };
}

const WEEKS_SHOWN = 8;
/** Whole weeks back from the period's last day: those it holds, and always the last two, so that a share has one to be read against. */
export function weeksOf(period: AnalysisDays, most = WEEKS_SHOWN) {
  const weeks: AnalysisDays[] = [];
  for (let to = period.to; weeks.length < most; to = addAnalysisDays(weeks[0]!.from, -1)) {
    const from = addAnalysisDays(to, -6);
    if (weeks.length >= 2 && from < period.from) break;
    weeks.unshift({ from, to });
  }
  return weeks;
}

const firstNg = (items: readonly WorkItem[]) => ({ judged: items.length, firstNg: items.length - good(items).good });
const reworkOf = (items: readonly WorkItem[]) => items.filter(item => item.ng).map(item => item.rework);
/**
 * Only checks kept for reuse: one written for a single task has nothing to be compared with. `earlier`: the items of the
 * days before the period that its weeks reach back to; they count in the weeks alone.
 */
export function byCheck(items: readonly WorkItem[], earlier: readonly WorkItem[], weeks: readonly AnalysisDays[], order: AnalysisCheckOrder) {
  const before = groupBy(earlier, item => item.key);
  const rows = [...groupBy(items, item => item.key.includes(':') ? null : item.key)].map(([key, judged]): AnalysisCompareRow<'check'> => {
    const latest = judged.reduce((a, b) => b.judged[0]!.at > a.judged[0]!.at ? b : a), rework = reworkOf(judged);
    return { key, label: latest.label, folder: latest.folder, ...firstNg(judged), ng: sum(judged.map(item => item.ng)),
      mostNg: Math.max(...judged.map(item => item.ng)), regressed: sum(judged.map(item => item.regressed)),
      repeated: sum(judged.map(item => item.repeated)),
      rework: { total: sum(rework), median: median(rework) },
      weeks: weeks.map(week => ({ ...week, ...firstNg([...before.get(key) ?? [], ...judged].filter(({ unit }) => unit.day >= week.from && unit.day <= week.to)) })) };
  });
  const value = { firstNg: (row: AnalysisCompareRow<'check'>) => row.firstNg, regressed: (row: AnalysisCompareRow<'check'>) => row.regressed,
    repeated: (row: AnalysisCompareRow<'check'>) => row.repeated, rework: (row: AnalysisCompareRow<'check'>) => row.rework.total,
    // A share of a few is mostly chance: those come after the others.
    share: (row: AnalysisCompareRow<'check'>) => row.firstNg / row.judged - Number(row.judged < SHARE_MINIMUM) }[order];
  return rows.sort((a, b) => value(b) - value(a) || b.firstNg - a.firstNg || byName(a, b));
}

const MODELS_SHOWN = 6, SKILLS_SHOWN = 6, COSTLY_SHOWN = 6;
export function checkDetailOf(items: readonly WorkItem[], units: ReadonlyMap<string, WorkUnit>, figures: RunFigures,
  recorded: readonly AcceptedCheck[], firstOnly: boolean) {
  const most = <T extends { judged: number }>(rows: T[]) => rows.sort((a, b) => b.judged - a.judged).slice(0, MODELS_SHOWN);
  const first = [...reviewVerdicts(items, units, figures)].filter(verdict => verdict.first);
  const byTask = new Map(items.map(item => [item.task, item]));
  const notes = recorded.flatMap(check => {
    const item = byTask.get(check.task);
    if (!item) return [];
    const { runs } = units.get(item.unit.task)!;
    return countedVerdicts(check).flatMap(({ event }, index) => {
      if (event.kind !== 'ng' || firstOnly && index) return [];
      const run = event.run === null ? undefined : runs.get(event.run);
      return [{ task: item.task, title: item.unit.title, at: event.at, run: event.run,
        note: event.detail.note ?? null, maker: item.maker, reviewer: run && figures.judges(run) ? figures.modelOf(run) : null, first: index === 0 }];
    });
  }).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  return {
    pass: recorded.at(-1)?.item.pass ?? null,
    makers: most([...groupBy(items, item => item.maker)].map(([model, made]) => ({ model, ...firstNg(made), rework: median(reworkOf(made)) }))),
    reviewers: most([...groupBy(first, verdict => figures.modelOf(verdict.run))].map(([model, sent]) =>
      ({ model, judged: sent.length, firstNg: sent.filter(verdict => !verdict.ok).length }))),
    skills: skillCounts(items).map(({ key }) => ({ skill: key, ...bySkillUse(items, key) }))
      .filter(({ used, unused }) => Math.min(used.length, unused.length) >= SHARE_MINIMUM)
      .sort((a, b) => Math.min(b.used.length, b.unused.length) - Math.min(a.used.length, a.unused.length)).slice(0, SKILLS_SHOWN)
      .map(({ skill, used, unused }) => ({ skill, used: firstNg(used), unused: firstNg(unused), quality: qualityTag(good(unused), good(used)) })),
    costly: items.filter(item => item.rework > 0).sort((a, b) => b.rework - a.rework).slice(0, COSTLY_SHOWN)
      .map(item => ({ task: item.task, title: item.unit.title, ng: item.ng, cost: item.rework })),
    notes,
  };
}

const makerOf = (unit: WorkUnit) => unit.maker === null ? [] : [unit.maker];
function countBy(units: readonly WorkUnit[], keys: (unit: WorkUnit) => Iterable<string>) {
  const counts = new Map<string, number>();
  for (const unit of units) for (const key of keys(unit)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, label: key, count })).sort((a, b) => b.count - a.count || byName(a, b));
}
/** The model that made the most of the period's tasks. */
export const usualMaker = (units: readonly WorkUnit[]) => countBy(units, makerOf)[0]?.key ?? null;

/** What each filter can be set to, with how many of the period's tasks it holds; a check, with its items, as every count of one is. */
export function choicesOf(units: readonly WorkUnit[], sizes: readonly string[]) {
  const items = new Map(units.flatMap(unit => unit.items.map(item => [item.key, item] as const)));
  return {
    sizes: sizes.map(size => ({ key: size, label: size, count: units.filter(unit => unit.size === size).length })),
    folders: countBy(units, unit => unit.folders),
    checks: countBy(units, unit => unit.items.flatMap(item => item.key.includes(':') ? [] : [item.key])).map(row => {
      const { label, folder } = items.get(row.key)!;
      return { ...row, label, folder };
    }),
    models: countBy(units, makerOf),
    skills: countBy(units, unit => unit.skillsKnown ? unit.skills : []),
  };
}
