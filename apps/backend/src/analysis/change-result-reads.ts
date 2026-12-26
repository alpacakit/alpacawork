/**
 * analysis change-results: every setting's changes within what the reader counts and may read, one page of them with
 * their results before and after, or one change with what it changed and the cases behind its counts.
 */
import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { Caller } from '@alpacawork/contract/command-access';
import type { AnalysisHead } from '@alpacawork/contract/analysis';
import { runFolder, runNumber, type RunConditions, type RunRole } from '@alpacawork/contract/run';
import { changeState, type AnalysisChangeResultsInput, type AnalysisChangeResultsScope, type ChangeComparison, type ChangeDatesView, type ChangeResult,
  type ChangeResultDetail, type ChangeResultsView, type ChangeState, type SettingKind } from '@alpacawork/contract/change-results';
import { canReadHistoryScope, canReadTask } from '../control/authorize.js';
import { readStoredChangeReason, type HistoryScope } from '../control/change-history-record.js';
import { readHistoryChanges } from '../control/change-history.js';
import { projectOfRun } from '../control/run-list.js';
import { hasProject, inProjects, projectsAbove, projectValues, type Projects } from '../control/task-store.js';
import { readConditions } from '../runs/conditions.js';
import { inDays } from './calendar.js';
import type { FactLaunch, TaskNode, Unit } from './facts.js';
import { launchConditions } from './launch-conditions.js';
import { pageBytes, pageOf } from './paging.js';
import { iso } from './rules.js';
import { measureChange, otherChanges, changeRecords, wantedBy, type Measured, type ChangeRecord,
  type Case } from './change-results.js';
import { NO_REQUEST, settingSources, type OpenedSource, type SettingRead,
  type SettingSource } from './change-result-sources.js';
import type { Slices } from './slices.js';

/** What the reader's scope counts, from one reading of the analysis facts. */
export type CountedProjects = {
  head: AnalysisHead;
  /** The selected project; null when everything is counted. */
  project: string | null;
  scope: AnalysisChangeResultsScope;
  now: number;
  allows: (project: string) => boolean;
  date: (time: number) => string;
  nodes: ReadonlyMap<string, TaskNode>;
  units: readonly Unit[];
  launches: readonly FactLaunch[];
};

/**
 * The project whose own settings and cases a read counts, or null for all the reader may: a person reading `self` is
 * narrowed to the project named, as an owner's Run always is to its own.
 */
export function countedProject(input: AnalysisChangeResultsInput, readScope: string | null): string | null {
  if (readScope !== null) {
    if (input.scope === 'subtree') throw new Problem(PROBLEM_CODE.forbidden, 'A Run reads only its own project');
    return readScope;
  }
  if (input.scope !== 'self') return null;
  if (input.project === undefined) throw new Problem(PROBLEM_CODE.invalidInput, 'Name the project to read with --scope self');
  return input.project;
}

type Source = SettingSource & OpenedSource;

export async function readChangeResults(db: DatabaseSync, root: string, caller: Caller, input: AnalysisChangeResultsInput,
  counted: CountedProjects, slices: Slices): Promise<ChangeResultsView | ChangeDatesView | ChangeResultDetail> {
  const { project, scope, now, date } = counted;
  const above = new Map<string, readonly string[]>();
  const upFrom = (id: string) => {
    let found = above.get(id);
    if (!found) above.set(id, found = projectsAbove(db, id));
    return found;
  };
  const launched = new Map(counted.launches.map(run => [run.id, run]));
  const elsewhere = new Map<string, RunConditions | null>();
  const projects = [...counted.nodes.values()]
    .flatMap(node => node.kind === 'project' && counted.allows(node.id) ? [node.id] : []);
  const countedOnes: Projects = { ids: new Set(projects), global: project === null };

  /** What tells whose a Run is, read without the rest of its record. */
  const ownerColumns = `id,task_id AS task,record->>'$.role' AS role,record->>'$.automation.projectId' AS automation`;
  const isCounted = (row: Record<string, unknown>) => hasProject(countedOnes, projectOfRun(
    { role: row.role as RunRole, task: row.task as string | null, automation: { projectId: row.automation as string | null } },
    task => counted.nodes.get(task)?.project ?? null));
  let automationRuns: ReturnType<SettingRead['automationRuns']> | undefined;

  const read: SettingRead = {
    db, nodes: counted.nodes, units: counted.units, launches: counted.launches, counted: countedOnes,
    reaching: { ids: new Set([...projects, ...project === null ? [] : upFrom(project)]), global: true },
    automationRuns: () => automationRuns ??= db.prepare(`SELECT id,record->>'$.started_at' AS started
        FROM runs WHERE ${NO_REQUEST} AND record->>'$.role'='automation' AND started IS NOT NULL
          AND ${inProjects("record->>'$.automation.projectId'")}`).all(...projectValues(countedOnes))
      .map(row => ({ id: `R${row.id}`, started: Date.parse(String(row.started)) })),
    conditions: id => {
      const run = launched.get(id);
      if (run) return launchConditions(root, run);
      let found = elsewhere.get(id);
      if (found === undefined) elsewhere.set(id, found = readConditions(runFolder(root, id)));
      return found;
    },
  };

  /**
   * The Runs among `runs` that belong to what is counted. A case can rest on others (an automation can call AI for
   * another project): those are neither named nor read.
   */
  const countedRuns = (runs: readonly string[]) => {
    const found = new Set(runs.filter(id => launched.has(id)));
    const rest = [...new Set(runs.filter(id => !launched.has(id)))];
    if (!rest.length) return found;
    for (const row of db.prepare(`SELECT ${ownerColumns} FROM runs WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(rest.map(runNumber)))) if (isCounted(row)) found.add(`R${row.id}`);
    return found;
  };

  const readable = new Map<string, boolean>();
  const canRead = (access: HistoryScope) => {
    const key = JSON.stringify(access);
    let found = readable.get(key);
    if (found === undefined) readable.set(key, found = canReadHistoryScope(db, caller, access));
    return found;
  };
  const sources: Source[] = [], records: ChangeRecord[] = [];
  async function open(source: SettingSource) {
    for (const _ of source.prepare?.(read) ?? []) if (slices.due) await slices.pause();
    const opened = source.open(read);
    const timelines = opened.timelines.filter(timeline => !timeline.access || canRead(timeline.access));
    const found: Source = { ...source, timelines, cases: opened.cases };
    sources.push(found);
    for (const timeline of timelines) records.push(...changeRecords(found, timeline));
    if (slices.due) await slices.pause();
  }

  /** Counts the cases of these changes, reading what the counted ones ran under one Run at a time. */
  async function measure(changes: readonly ChangeRecord[]) {
    const found: { kind: SettingKind; entry: Case }[] = [];
    for (const source of sources) {
      const wanted = wantedBy(changes.filter(record => record.rules === source));
      if (!wanted.size) continue;
      for (const entry of source.cases(wanted)) {
        found.push({ kind: source.kind, entry });
        if (slices.due) await slices.pause();
      }
    }
    const within = countedRuns(found.flatMap(each => each.entry.runs));
    const bySetting = new Map<string, Case[]>();
    for (const { kind, entry } of found) {
      const key = `${kind}\0${entry.target}`, runs = entry.runs.filter(run => within.has(run));
      const list = bySetting.get(key);
      if (list) list.push({ ...entry, runs });
      else bySetting.set(key, [{ ...entry, runs }]);
    }
    const measured = new Map<ChangeRecord, Measured>();
    for (const record of changes) {
      const counting = measureChange(record, bySetting.get(`${record.rules.kind}\0${record.timeline.target.id}`) ?? [], now);
      for (const run of counting.runs) {
        read.conditions(run);
        if (slices.due) await slices.pause();
      }
      measured.set(record, counting.confirm(run => !read.conditions(run)));
      if (slices.due) await slices.pause();
    }
    return (record: ChangeRecord) => measured.get(record)!;
  }

  const related = (a: string | null, b: string | null) => a === null || b === null || a === b ||
    upFrom(a).includes(b) || upFrom(b).includes(a);
  const readableTasks = new Map<string, boolean>();
  const shownTask = (task: string | null) => {
    if (task === null) return null;
    let found = readableTasks.get(task);
    if (found === undefined) readableTasks.set(task, found = canReadTask(db, caller, task));
    return found ? task : null;
  };

  const editsShown = new Map<ChangeRecord, ChangeResult['edits']>();
  const editsOf = (record: ChangeRecord) => {
    let edits = editsShown.get(record);
    if (!edits) editsShown.set(record, edits = record.points.map(
      ({ at, previousSeenAt, task, reasonId, supported: _supported, ...edit }) => ({
        ...edit, at: iso(at), previousSeenAt: previousSeenAt === null ? null : iso(previousSeenAt), task: shownTask(task),
        reason: readStoredChangeReason(db, reasonId, canRead),
      })));
    return edits;
  };
  const datesOf = (record: ChangeRecord) =>
    ({ id: record.id, kind: record.rules.kind, target: record.timeline.target, firstAt: iso(record.h1), lastAt: iso(record.h2) });
  /** What a change says whatever its cases. */
  const factsOf = (record: ChangeRecord) => ({
    ...datesOf(record), edits: editsOf(record), accuracy: record.rules.accuracy,
  });
  /** A change's facts with what was counted: each measure it has, here the one of its kind, beside its comparison. */
  const resultOf = (record: ChangeRecord, { casesDuring, comparison }: Pick<Measured, 'casesDuring' | 'comparison'>) =>
    ({ ...factsOf(record), casesDuring, measures: [{ id: record.rules.measure, comparison }] });
  const changeOf = (record: ChangeRecord, measured: Measured) => {
    const others = otherChanges(record, measured.comparison, records, related);
    const byKind: Partial<Record<SettingKind, number>> = {};
    for (const other of others) byKind[other.record.rules.kind] = (byKind[other.record.rules.kind] ?? 0) + 1;
    const change: ChangeResult = { ...resultOf(record, measured), otherChangeCounts: { total: others.length, byKind } };
    return { change, others };
  };
  const head = { ...counted.head, scope, generatedAt: iso(now) };

  if (input.change !== undefined) {
    for (const source of settingSources) await open(source);
    const record = records.find(each => each.points.some(point => point.id === input.change));
    if (!record) throw new Problem(PROBLEM_CODE.notFound, 'Setting change does not exist');
    const measured = (await measure([record]))(record);
    const { change, others } = changeOf(record, measured);
    const rows = measured.placed.sort((a, b) => a.entry.began - b.entry.began).map(({ entry, side, bin }) => ({
      ref: entry.ref, runs: [...entry.runs].sort((a, b) => runNumber(a) - runNumber(b)), startedAt: iso(entry.began),
      resultAt: entry.settled === null ? null : iso(entry.settled), side,
      measures: [{ id: record.rules.measure, bin,
        result: bin !== 'counted' ? null : entry.positive ? 'positive' as const : 'negative' as const }],
    }));
    const page = pageOf(rows, ['change-result', record.id, project, scope], input.cursor, input.limit ?? 100,
      { fits: pageBytes(row => row) });
    return {
      head: { timeZone: head.timeZone, project: head.project, scope, generatedAt: head.generatedAt }, change,
      editChanges: input.cursor !== undefined ? null : record.points.map(point => ({ edit: point.id,
        changes: point.historySeq === null ? null : readHistoryChanges(db, point.historySeq) })),
      otherChanges: input.cursor !== undefined ? null : others.map(({ record: other, at, side }) => ({ id: other.id,
        kind: other.rules.kind, title: other.timeline.target.title, at: iso(at), side })),
      cases: page.rows, total: page.total, cursor: page.cursor,
    };
  }

  const listedKind = (kind: SettingKind) => input.kind === undefined || input.kind.includes(kind);
  for (const source of settingSources) if (listedKind(source.kind)) await open(source);
  // The days pick the changes by when their version in effect changed; they do not cut the time either side covers.
  const inPeriod = () => records.filter(record =>
    record.points.some(point => (record.row !== 'changed' || point.changedVersion) && inDays(date(point.at), head.period)));
  const { target } = input, ofTarget = ({ timeline }: ChangeRecord) => target === undefined || timeline.target.id === target || timeline.target.title === target;
  let listed = inPeriod().filter(ofTarget).sort((a, b) => b.h2 - a.h2 || b.h1 - a.h1 || a.id.localeCompare(b.id));
  const asked = ['change-results', project, scope, head.timeZone, head.period, input.kind ?? null, target ?? null];
  if (input.view === 'dates') {
    const page = pageOf(listed.map(record => ({ ...datesOf(record),
      editsInHistory: record.points.filter(({ historySeq }) => historySeq !== null).map(({ at }) => iso(at)) })), [...asked, input.view, listed.map(record => record.id)], input.cursor, input.limit ?? 50,
      { fits: pageBytes(row => row) });
    const since = db.prepare("SELECT at FROM change_history WHERE kind<>'git' ORDER BY at LIMIT 1").get();
    return { head, changes: page.rows, total: page.total, cursor: page.cursor, historyFrom: since ? iso(Number(since.at)) : null };
  }
  // The other kinds are read only to tell what else changed in the time of a listed change, and to count the kinds.
  if (listed.length || input.state) for (const source of settingSources) if (!listedKind(source.kind)) await open(source);
  let measured: Awaited<ReturnType<typeof measure>> | undefined, counts: ChangeResultsView['counts'] = null;
  if (input.state) {
    const told = measured = await measure(listed);
    const byState: Record<ChangeState, ChangeRecord[]> = { waiting: [], different: [], unclear: [], 'too-few': [], 'not-comparable': [] };
    for (const record of listed) byState[changeState(resultOf(record, told(record)))].push(record);
    const kinds: Partial<Record<SettingKind, number>> = {};
    for (const { rules } of inPeriod()) kinds[rules.kind] = (kinds[rules.kind] ?? 0) + 1;
    counts = { states: { waiting: byState.waiting.length, different: byState.different.length, unclear: byState.unclear.length, 'too-few': byState['too-few'].length,
      'not-comparable': byState['not-comparable'].length }, kinds };
    listed = [...new Set(input.state)].flatMap(state =>
      byState[state].sort((a, b) => Number(saysMore(told(b).comparison)) - Number(saysMore(told(a).comparison))));
  }
  const selection = [...asked, input.state ?? null, listed.map(record => record.id)];
  const limit = input.limit ?? 50;
  // Cases are read for the page's changes alone. A change takes hardly more bytes with its cases counted than
  // with none, so the page is first sized with none.
  const sized = (record: ChangeRecord) =>
    resultOf(record, { casesDuring: 0, comparison: measureChange(record, [], now).comparison });
  const candidates = pageOf(listed, selection, input.cursor, limit, { fits: pageBytes(sized) }).rows;
  const results = measured ?? await measure(candidates);
  const made = new Map<ChangeRecord, ChangeResult>();
  const changeFor = (record: ChangeRecord) => {
    let change = made.get(record);
    if (!change) made.set(record, change = changeOf(record, results(record)).change);
    return change;
  };
  const page = pageOf(listed, selection, input.cursor, candidates.length, { fits: pageBytes(changeFor) });
  return { head, changes: page.rows.map(changeFor), total: page.total, cursor: page.cursor, counts };
}

/** Among changes with too few results, those that have a share on one side at least. */
const saysMore = (comparison: ChangeComparison) => comparison.state === 'too-few' && (comparison.before.share !== null || comparison.after.share !== null);
