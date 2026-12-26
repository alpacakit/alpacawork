import type { DatabaseSync } from 'node:sqlite';
import { perAcceptedTask, type AnalysisDrilldownView, type AnalysisDrillTask,
  type AnalysisHead, type AnalysisListInput } from '@alpacawork/contract/analysis';
import { acceptedReview, acceptedSendBackCost, sendBackFrequency } from './accepted-work.js';
import { activeCheck, checkPattern, countedVerdicts, readAcceptedChecks, subjectComparisons, verdictRow, type AcceptedCheck,
} from './check-metrics.js';
import { matchesAcceptedTask, type AcceptedTask, type AcceptedUnit } from './accepted-selection.js';
import type { WaitsOf } from './clues.js';
import { acceptanceOf, coreAiMs, coreTokens, withoutCorrection, withoutQuestionsOneSubmission } from './core-metrics.js';
import { hasAnswer, questionResults, recommendationsOf } from './question-metrics.js';
import type { FactLaunch, Unit } from './facts.js';
import { accumulatorAt } from './daily-metrics.js';
import { readAcceptedDeliverables, revisionCategory } from './deliverable-metrics.js';
import type { AnalysisFacts } from './facts.js';
import { failureRows } from './operation-metrics.js';
import { pageBytes, pageOf } from './paging.js';
import type { Slices } from './slices.js';
import { endsOf, orderTasks, searchTasks, type CostOf } from './task-rows.js';

/** A task as a drill-down counts it, before its end and its cost are told (task-rows.ts). */
export type CountedTask = Pick<AnalysisDrillTask, 'task' | 'title' | 'count' | 'tokens' | 'runMs'> & { runs?: FactLaunch[] };
/** What the rows of a list of tasks are read from beside its own counts. */
export type TaskReading = { unitOf: (task: string) => Unit | undefined; costOf: CostOf };

const rowSelection = ({ cursor: _cursor, limit: _limit, from: _from, to: _to, period: _period, end: _end,
  timeZone: _timeZone, project: _project, ...filters }: AnalysisListInput) => Object.entries(filters).sort();

export const drillPage = <T>(head: AnalysisHead, input: AnalysisListInput, rows: readonly T[], key: (row: T) => string | number) =>
  drillPageOf(head, input, rows, key, row => row);
function drillPageOf<T, Row>(head: AnalysisHead, input: AnalysisListInput, rows: readonly T[], key: (row: T) => string | number, render: (row: T) => Row) {
  const page = pageOf(rows, [head.project, head.timeZone, head.period, rowSelection(input), rows.map(key)],
    input.cursor, input.limit ?? 20, { fits: pageBytes(render) });
  return { head, source: input.source!, ...page, rows: page.rows.map(render) };
}

type Root = (task: string) => string;
type TaskTitle = (task: string) => string;
export function accumulateTask(rows: Map<string, CountedTask>, task: string, title: TaskTitle) {
  return accumulatorAt(rows, task, () => ({ task, title: title(task), count: 0, tokens: null, runMs: null }));
}

/** What a drill-down's tasks are counted by: the amount its facet names, else how many records of each matched. */
const countedBy = (row: CountedTask, facet: string | undefined, cost: () => number | null) => facet === 'cost' ? cost()
  : facet && tokenFacets.has(facet) ? row.tokens : facet && timeFacets.has(facet) ? row.runMs : row.count;

export async function taskDrillPage(head: AnalysisHead, input: AnalysisListInput, rows: Iterable<CountedTask>,
  { unitOf, costOf }: TaskReading, slices: Slices) {
  let matches = 0;
  const listed = [];
  for (const row of rows) {
    matches += row.count;
    const unit = unitOf(row.task), { runs } = row;
    listed.push({ id: row.task, title: row.title, value: countedBy(row, input.facet, () => costOf({ unit, runs })), unit, runs, row });
  }
  const ordered = searchTasks(await orderTasks(listed, input.order, costOf, slices), input.text);
  return { tab: 'tasks' as const, matches, ...drillPageOf(head, input, ordered, ({ id }) => id,
    ({ row: { runs: _runs, ...row }, unit, runs }): AnalysisDrillTask => ({ ...row, ...endsOf(unit), cost: costOf({ unit, runs }) })) };
}

function taskMetric(unit: Unit, input: AnalysisListInput): number {
  const { source, facet, decisionBy, decisionCode, decisionCause, decisionAspect } = input;
  if (source === 'acceptance') {
    const category = acceptanceOf(unit);
    if (facet === 'withoutCorrection') return Number(withoutCorrection(category));
    if (facet && (facet === 'cost' || tokenFacets.has(facet) || timeFacets.has(facet))) return 1;
    if (facet === 'withoutQuestionsOneSubmission') return Number(withoutQuestionsOneSubmission(unit));
    return Number(!facet || facet === category);
  }
  if (source === 'decisions') return unit.instructions.decisions.filter(({ by, taken }) =>
    by === decisionBy && (!decisionCode || taken.code === decisionCode) &&
    (!decisionCause || taken.cause === decisionCause) && (!decisionAspect || taken.aspects.includes(decisionAspect))).length;
  let count = 0;
  for (const { kind, question } of questionResults(unit)) {
    if (source === 'questions') {
      count += Number(!facet || facet === kind || facet === 'answered' && hasAnswer(kind));
    } else if (hasAnswer(kind)) {
      for (const result of recommendationsOf(question))
        count += Number(!facet || facet === 'all' || facet === result || facet === 'identified' && result !== 'unidentified');
    }
  }
  return count;
}

const tokenFacets = new Set(['tokens', 'firstTokens', 'laterTokens']), timeFacets = new Set(['aiMs', 'thisTaskWaitMs']);

export async function acceptedTaskDrilldown(head: AnalysisHead, input: AnalysisListInput, units: readonly Unit[],
  waits: WaitsOf, reading: TaskReading, slices: Slices) {
  const rows: CountedTask[] = [];
  for (const unit of units) {
    if (!input.task || unit.taskIds.includes(input.task)) {
      const count = taskMetric(unit, input);
      if (count) {
        const row: CountedTask = { task: unit.node.id, title: unit.node.title, count, tokens: null, runMs: null };
        const facet = input.facet;
        if (facet === 'tokens' || facet === 'firstTokens' || facet === 'laterTokens') {
          const tokens = coreTokens(unit);
          row.tokens = facet === 'tokens' ? tokens.firstTokens + tokens.laterTokens : tokens[facet];
        } else if (facet === 'aiMs') row.runMs = coreAiMs(unit);
        else if (facet === 'thisTaskWaitMs') row.runMs = waits(unit).thisTask;
        rows.push(row);
      }
    }
    if (slices.due) await slices.pause();
  }
  return taskDrillPage(head, input, rows, reading, slices);
}

type CheckSelection = { item: AcceptedCheck; count: number };
async function selectChecks(items: readonly AcceptedCheck[], metric: AnalysisListInput['metric'], slices: Slices) {
  const selected: CheckSelection[] = [];
  for (const item of items) {
    if (activeCheck(item)) {
      const pattern = checkPattern(countedVerdicts(item)), count = pattern[metric ?? 'ng'];
      if (count) selected.push({ item, count });
    }
    if (slices.due) await slices.pause();
  }
  return selected;
}

export async function acceptedDrilldown(db: DatabaseSync, head: AnalysisHead, input: AnalysisListInput,
  tasks: readonly AcceptedTask[], units: readonly AcceptedUnit[], facts: AnalysisFacts, allows: (project: string) => boolean,
  reading: TaskReading, slices: Slices): Promise<AnalysisDrilldownView> {
  const root: Root = task => facts.rootOf.get(task) ?? task, title: TaskTitle = task => facts.nodes.get(task)?.title ?? task;
  const tab = input.tab ?? 'tasks', taskMap = new Map<string, CountedTask>();
  const source = input.source!;
  if (source === 'checkNg') {
    const { items } = await readAcceptedChecks(db, tasks, { kind: 'visible', allows, refs: tab === 'subjects' },
      slices, { check: input.check, task: input.task });
    const selected = await selectChecks(items, input.metric, slices);
    if (tab === 'subjects') {
      const rows = [];
      let withoutSubject = 0, withEvidence = 0;
      const outcomes = { revisedOk: 0, sameVersionOk: 0, noMatchingOk: 0 }, deliverables = new Set<string>();
      for (const { item } of selected) {
        for (const row of subjectComparisons(item)) {
          rows.push(row);
          const status = row.subject.some(pair => pair.status === 'revisedOk') ? 'revisedOk'
            : row.subject.some(pair => pair.status === 'sameVersionOk') ? 'sameVersionOk' : 'noMatchingOk';
          outcomes[status]++;
          withEvidence += Number(row.evidence.length > 0);
          for (const { before } of row.subject) deliverables.add(before.split('@', 1)[0]!);
        }
        const pattern = checkPattern(countedVerdicts(item));
        withoutSubject += pattern.ng - pattern.withSubject;
        if (slices.due) await slices.pause();
      }
      rows.sort((a, b) => b.event - a.event);
      return { tab, withoutSubject, outcomes, withEvidence, deliverables: deliverables.size,
        ...drillPage(head, input, rows, row => row.event) };
    }
    if (tab === 'history') {
      const rows = [];
      for (const { item } of selected) {
        for (const verdict of item.verdicts) if (!input.subjectMissing || (verdict.counted && verdict.event.kind === 'ng' && !verdict.links.hasSubject))
          rows.push(verdictRow(item, verdict));
        if (slices.due) await slices.pause();
      }
      rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.event - b.event);
      return { tab, ...drillPage(head, input, rows, row => row.event) };
    }
    for (const { item, count } of selected) accumulateTask(taskMap, item.task, title).count += count;
  } else if (source === 'multipleRevisions' || tab === 'deliverables') {
    const roots = source === 'multipleSendBacks' ? new Set(units.filter(({ unit }) =>
      sendBackFrequency(acceptedReview(unit).events) === (input.facet ?? 'multiple'))
      .map(({ unit }) => unit.node.id)) : null;
    const selected = roots ? tasks.filter(({ accepted }) => roots.has(accepted.unit.node.id)) : tasks;
    const result = await readAcceptedDeliverables(db, selected, slices, { detail: true, task: input.task });
    const rows = (roots ? result.rows : result.rows.filter(row => revisionCategory(row.versions) === (input.facet ?? 'revisedMultiple')))
      .sort((a, b) => b.versions - a.versions || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    if (tab === 'deliverables') return { tab, ...drillPage(head, input, rows, row => row.id) };
    for (const row of rows) accumulateTask(taskMap, root(row.task), title).count++;
  } else {
    const rows = [];
    const selected = input.task ? new Set(tasks.filter(member => matchesAcceptedTask(member, input.task)).map(({ accepted }) => accepted.unit.node.id)) : null;
    for (const { unit } of units) {
      const task = unit.node.id;
      if (slices.due) await slices.pause();
      if (selected && !selected.has(task)) continue;
      const review = acceptedReview(unit);
      if (sendBackFrequency(review.events) !== (input.facet ?? 'multiple')) continue;
      if (tab === 'sendBacks') {
        for (const mark of review.sendBacks) rows.push({ task, event: mark.id, at: mark.at });
      } else {
        const cost = acceptedSendBackCost(unit);
        taskMap.set(task, { task, title: title(task), count: review.events, tokens: cost.tokens, runMs: cost.aiMs });
      }
      if (slices.due) await slices.pause();
    }
    if (tab === 'sendBacks') {
      rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.event.localeCompare(b.event));
      return { tab, ...drillPage(head, input, rows, row => row.event) };
    }
  }
  const page = await taskDrillPage(head, input, taskMap.values(), reading, slices);
  return source === 'multipleSendBacks' ? { ...page, matches: taskMap.size } : page;
}

export async function failureDrilldown(head: AnalysisHead, input: AnalysisListInput, rows: Awaited<ReturnType<typeof failureRows>>,
  root: Root, title: TaskTitle, reading: TaskReading, slices: Slices): Promise<AnalysisDrilldownView> {
  const matching = rows.filter(row => (!input.cause || row.cause === input.cause) &&
    (!input.task || row.task === input.task || root(row.task) === input.task));
  if (input.tab === 'runs') {
    let attempts = 0, succeeded = 0;
    for (const { followUp } of matching) if (followUp?.relation === 'retry') {
      attempts++;
      succeeded += Number(followUp.state === 'succeeded');
    }
    matching.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || Number(b.run.slice(1)) - Number(a.run.slice(1)));
    return { tab: 'runs', ...drillPage(head, input, matching, row => row.run),
      retries: { attempts, succeeded, successRate: perAcceptedTask(succeeded, attempts) } };
  }
  const tasks = new Map<string, CountedTask>();
  for (const failed of matching) {
    const row = accumulateTask(tasks, root(failed.task), title);
    row.count++;
    row.runMs = (row.runMs ?? 0) + failed.runMs;
    if (failed.tokens !== null) row.tokens = (row.tokens ?? 0) + failed.tokens;
    if (slices.due) await slices.pause();
  }
  return taskDrillPage(head, input, tasks.values(), reading, slices);
}
