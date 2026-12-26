/** `analysis compare`: accepted work of the period put side by side by one thing that can be chosen. */
import type { DatabaseSync } from 'node:sqlite';
import type { AnalysisCompareBy, AnalysisCompareChoices, AnalysisCompareInput, AnalysisCompareView } from '@alpacawork/contract/analysis-compare';
import { addAnalysisDays, ANALYSIS_WORK_SIZES } from '@alpacawork/contract/analysis-place';
import type { AnalysisDays, AnalysisHead } from '@alpacawork/contract/analysis';
import type { Caller } from '@alpacawork/contract/command-access';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { canReadModelRule } from '../control/authorize.js';
import { readModelVersions } from '../control/model-rules.js';
import { projectsAbove } from '../control/task-store.js';
import { acceptedMembers, type AcceptedUnit } from './accepted-selection.js';
import { readAcceptedChecks } from './check-metrics.js';
import { sizeMedians } from './comparison.js';
import { comparedUnits, readVerdictsBy, RunFigures, type RunReading, type Work } from './compared-work.js';
import { readRules, ruleChangesOf, ruleDetail, ruleRows } from './compare-rules.js';
import { byCheck, byMaker, byReviewer, bySkill, checkDetailOf, choicesOf, recheckedNgRows, reviewVerdicts, selectItems,
  selectWork, skillDetail, usualMaker, weeksOf, workRows } from './compare-views.js';
import type { AnalysisFacts, FactLaunch } from './facts.js';
import { pageBytes, pageOf } from './paging.js';
import { readRates, usageUnrecorded } from './run-cost.js';
import { savedSkills } from './run-skills.js';
import type { Slices } from './slices.js';

export type ComparedScope = {
  head: AnalysisHead; now: number; facts: AnalysisFacts;
  accepted: readonly (AcceptedUnit & { day: string })[];
  /** The work accepted on other days than the period's. */
  acceptedOn: (days: AnalysisDays) => Promise<ComparedScope['accepted']>;
  /** The Runs started in the period, with the top task each belongs to. */
  launches: readonly { run: FactLaunch; root: string }[];
  allows: (project: string) => boolean; date: (time: number) => string;
} & Pick<RunReading, 'models'>;

const RULE_CHANGES_SHOWN = 5;

export async function runFigures(db: DatabaseSync, root: string, facts: AnalysisFacts, models: RunReading['models']) {
  return new RunFigures({ models, skillsOf: savedSkills(db), verdictsBy: readVerdictsBy(db, facts), ratesOf: await readRates(root) });
}

/** The rules of the projects counted, and those above them that apply there too, as far as the reader may read them. */
function readableRules(db: DatabaseSync, caller: Caller, { head, facts, allows }: ComparedScope) {
  const projects = [...facts.nodes.values()].flatMap(node => node.kind === 'project' && allows(node.id) ? [node.id] : []);
  return readModelVersions(db, { ids: new Set(head.project === null ? projects : [...projects, ...projectsAbove(db, head.project)]), global: true })
    .filter(version => canReadModelRule(db, caller, version.key));
}

export async function readCompareChoices(db: DatabaseSync, root: string, caller: Caller, scope: ComparedScope, slices: Slices): Promise<AnalysisCompareChoices> {
  const units = await comparedUnits(scope.accepted, scope.facts, await runFigures(db, root, scope.facts, scope.models), slices);
  return { head: scope.head, ...choicesOf(units, ANALYSIS_WORK_SIZES),
    ruleChanges: ruleChangesOf(readableRules(db, caller, scope), scope.date).slice(0, RULE_CHANGES_SHOWN) };
}

export async function readComparison(db: DatabaseSync, root: string, caller: Caller, by: AnalysisCompareBy, input: AnalysisCompareInput,
  scope: ComparedScope, slices: Slices): Promise<AnalysisCompareView> {
  const { head, facts, allows } = scope;
  const figures = await runFigures(db, root, facts, scope.models);
  if (slices.due) await slices.pause();

  const { cursor, key, limit = 20, ...selection } = input;
  const page = <T>(rows: readonly T[], at = cursor, of: readonly unknown[] = []) =>
    pageOf(rows, ['compare', head.project, head.timeZone, head.period, selection, ...of], at, limit, { fits: pageBytes(row => row) });
  // With one chosen, the page is that row alone and the cursor goes through what its detail lists.
  const chosen = <T extends { key: string }>(rows: readonly T[]) => {
    if (key === undefined) return page(rows);
    const row = rows.find(each => each.key === key);
    return { rows: row ? [row] : [], total: rows.length, cursor: null };
  };
  const listed = <T>(rows: readonly T[]) => page(rows, cursor, [key]);

  if (by === 'rule') {
    // Only a size asks for the work itself: the rules are counted by the Runs they chose the AI for.
    const sizes = input.size === undefined ? null
      : new Map((await comparedUnits(scope.accepted, facts, figures, slices)).map(({ unit, size }) => [unit.task, size]));
    const launches = scope.launches.flatMap(({ run, root }) => !sizes || sizes.get(root) === input.size ? [run] : []);
    const reading = { db, now: scope.now, versions: readableRules(db, caller, scope), figures };
    const rules = await readRules(reading, launches, slices), rows = ruleRows(rules, reading), rule = rules.find(each => each.key === key);
    if (key !== undefined && !rule) throw new Problem(PROBLEM_CODE.notFound, `No Run in the period came under the rule ${key}`);
    const detail = rule && ruleDetail(rule, figures, task => facts.nodes.get(task)?.title ?? task);
    return { by, head, counted: { all: launches.length, unpriced: launches.filter(run => figures.cost(run) === null).length,
      unrecorded: launches.filter(usageUnrecorded).length, skillsUnknown: 0 },
      ...chosen(rows), detail: detail ? { by, ...detail, unused: listed(detail.unused) } : null };
  }

  const units = await comparedUnits(scope.accepted, facts, figures, slices), byTask = new Map(units.map(unit => [unit.unit.task, unit]));
  const medians = sizeMedians(units);
  const common = (work: readonly Pick<Work, 'cost' | 'unrecorded' | 'skillsKnown'>[]) => ({ head, counted: {
    all: work.length, unpriced: work.filter(each => each.cost === null).length, unrecorded: work.filter(each => each.unrecorded).length,
    skillsUnknown: work.filter(each => !each.skillsKnown).length } });
  switch (by) {
    case 'model': {
      const [rulesChangedAt = null] = ruleChangesOf(readableRules(db, caller, scope), scope.date);
      const work = selectWork(units, input), { base, rows } = byMaker(work, byTask, figures, medians, usualMaker(units), input, rulesChangedAt);
      return { by, ...common(work), base, rulesChangedAt, ...chosen(rows),
        detail: key === undefined ? null : { by, work: listed(workRows(work.filter(each => each.maker === key))) } };
    }
    case 'reviewer': {
      const items = selectItems(units, input), verdicts = [...reviewVerdicts(items, byTask, figures)];
      return { by, ...common(items), ...chosen(byReviewer(verdicts, figures)),
        detail: key === undefined ? null : { by, recheckedNg: listed(recheckedNgRows(verdicts, figures, key)) } };
    }
    case 'skill': {
      const work = selectWork(units, input), { keys, render } = bySkill(work, medians), paged = chosen(keys.map(key => ({ key })));
      return { by, ...common(work), ...paged, rows: paged.rows.map(row => render(row.key)),
        detail: key === undefined ? null : skillDetail(work, key, medians) };
    }
    case 'check': {
      const items = selectItems(units, input), weeks = weeksOf(head.period), from = weeks[0]!.from;
      const earlier = from >= head.period.from ? []
        : await comparedUnits(await scope.acceptedOn({ from, to: addAnalysisDays(head.period.from, -1) }), facts, figures, slices);
      const rows = byCheck(items, selectItems(earlier, input), weeks, input.order ?? 'firstNg');
      if (key === undefined) return { by, ...common(items), ...page(rows), detail: null };
      const judged = items.filter(item => item.key === key), tasks = await acceptedMembers(scope.accepted, facts, slices);
      const recorded = await readAcceptedChecks(db, tasks, { kind: 'visible', allows, refs: false }, slices, { check: key });
      const { notes, ...rest } = checkDetailOf(judged, byTask, figures, recorded.items, input.firstOnly ?? false);
      return { by, ...common(judged), ...chosen(rows), detail: { by, ...rest, notes: listed(notes) } };
    }
  }
}
