/** Read checklist and Run evidence for the checks table and its catalog marks. */
import type { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import type { RunRecord } from '@alpacawork/contract/run';
import type { AnalysisCheckRow, AnalysisChecksView, AnalysisHead } from '@alpacawork/contract/analysis';
import { eventsOf } from '../control/checklist-events.js';
import { catalogProjects, globalScope } from '../control/check-catalog-state.js';
import { taskLogs } from '../control/task-history.js';
import { calendar, inDays } from './calendar.js';
import { addItem, diagnose, emptyCheckRow, globalComparison, itemFacts, MIN_USES, reworkCauses, type CheckRow, type ItemFacts } from './checks.js';
import { catalogSelection, checkLineage, readCheckCatalog, type PriorLineages } from './check-catalog-reads.js';
import { roundsOf, type AnalysisFacts, type Unit } from './facts.js';
import { itemKey, recordedWorkSpan, splitWork, type ItemCost, type SplitRun, type ReviewItem } from './work-split.js';
import { iso } from './rules.js';

type CheckedRow = { internal: string; id: string; project: string };

/** The usage a Run counts with, as the split reads it. */
export function runUsageOf(store: RunStore, record: RunRecord): SplitRun['usage'] {
  return { evidence: store.usageEvidence(record.id), run: record.usage?.run ?? null, includesEarlier: record.usage?.includesEarlier ?? false };
}

/** Review work belongs to the executing Run, including instructions it took in while running. */
export function reviewsByRun(runs: readonly RunRecord[], requests: ReadonlyMap<string, readonly number[]>): Map<string, ReviewItem[]> {
  const byId = new Map(runs.map(run => [run.id, run])), assigned = new Map<string, Map<number, number>>();
  for (const run of runs) {
    const review = requests.get(run.requestId);
    if (!review?.length) continue;
    let carrier = run, from = -Infinity;
    const seen = new Set([run.id]);
    while (carrier.state === 'joined') {
      const next = byId.get(carrier.into!);
      if (!next || next.task !== run.task || seen.has(next.id)) break;
      from = Math.max(from, Date.parse(carrier.ended_at ?? ''));
      seen.add(next.id);
      carrier = next;
    }
    if (carrier.state === 'joined' || Number.isNaN(from)) continue;
    const items = assigned.get(carrier.id) ?? new Map<number, number>();
    for (const item of review) items.set(item, Math.min(items.get(item) ?? Infinity, from));
    assigned.set(carrier.id, items);
  }
  return new Map([...assigned].map(([id, items]) => [id, [...items].map(([item, from]) => ({ item, from }))]));
}

export function reviewItems(db: DatabaseSync, runs: readonly RunRecord[]): Map<string, ReviewItem[]> {
  const requests = new Map<string, number[]>();
  for (const row of db.prepare(`SELECT request_id, item FROM checklist_reviews
      WHERE request_id IN (SELECT value FROM json_each(?)) ORDER BY item`).all(JSON.stringify(runs.map(run => run.requestId)))) {
    const request = String(row.request_id), items = requests.get(request) ?? [];
    items.push(Number(row.item));
    requests.set(request, items);
  }
  return reviewsByRun(runs, requests);
}

type CheckUse = {
  task: Pick<CheckedRow, 'id' | 'project'>;
  /** Includes the definition and source revision captured when this task selected the item. */
  item: ItemFacts;
  unit: Unit;
  cost: ItemCost | undefined;
};

export function groupCheckUses(uses: Iterable<CheckUse>, prior: PriorLineages) {
  const groups = new Map<string | null, { row: CheckRow; uses: CheckUse[] }>();
  for (const use of uses) {
    const source = catalogSelection(use.item.definition);
    const key = source ? checkLineage(source, prior) : null;
    const group = groups.get(key) ?? { row: emptyCheckRow(use.item.lastAt), uses: [] };
    addItem(group.row, use.item, use.cost);
    group.uses.push(use);
    groups.set(key, group);
  }
  for (const { row, uses } of groups.values()) row.tasks = new Set(uses.map(use => use.task.id)).size;
  return groups;
}

type Cohort = { at: string; reworked: boolean };
export function compareRework(at: string, folder: readonly Cohort[], project: readonly Cohort[]): NonNullable<AnalysisCheckRow['comparison']> {
  const counts = (tasks: readonly Cohort[]) => ({ tasks: tasks.length, reworked: tasks.filter(task => task.reworked).length });
  const before = folder.filter(task => task.at < at);
  return { at, before: before.length ? { scope: 'folder', ...counts(before) }
    : { scope: 'project', ...counts(project.filter(task => task.at < at)) },
  after: { scope: 'folder', ...counts(folder.filter(task => task.at >= at)) } };
}

export function reworkUnits(units: Iterable<Unit>, checked: ReadonlySet<Unit>,
  firstCheckAt: (project: string | null) => string | undefined, inPeriod: (at: number) => boolean): Set<Unit> {
  return new Set([...units].filter(unit => {
    if (checked.has(unit)) return true;
    const { requestedAt, rework } = unit.outcome;
    const registered = firstCheckAt(unit.node.project);
    return rework.length > 0 && unit.node.requested && registered !== undefined &&
      requestedAt >= registered && inPeriod(Date.parse(requestedAt));
  }));
}

export function unlinkedRework(units: Iterable<Unit>, cited: ReadonlyMap<Unit, ReadonlySet<string>>): number {
  let count = 0;
  for (const unit of units)
    count += unit.outcome.rework.filter(({ id }) => !cited.get(unit)?.has(id)).length;
  return count;
}

export function readChecks(root: string, head: AnalysisHead, allows: (project: string) => boolean, facts: AnalysisFacts,
  now = Date.now()): AnalysisChecksView {
  const store = new ControlStore(root, { busyTimeoutMs: 10_000 }, true);
  const day = calendar(head.timeZone), inPeriod = (at: number) => inDays(day(at), head.period);
  const inHistory = (at: string) => head.period === null || day(Date.parse(at)) <= head.period.to;
  try {
    return store.read(db => {
      const checked = (db.prepare(`SELECT DISTINCT t.id AS internal, t.external_id AS id, pr.external_id AS project
          FROM checklist_events e JOIN tasks t ON t.id=e.task_id JOIN tasks pr ON pr.id=t.project_task_id
          WHERE t.lifecycle<>'deleted' AND e.kind='added' AND json_extract(e.detail,'$.source.kind')<>'migration'
          ORDER BY t.number`).all() as CheckedRow[]).filter(row => allows(row.project));
      const events = new Map(checked.map(row => [row.id, eventsOf(db, row.internal)] as const));
      const counted = checked.filter(row => events.get(row.id)!.some(event =>
        event.kind === 'added' && event.detail.source.kind !== 'migration' && inPeriod(Date.parse(event.at))));
      const unitOf = (task: string) => facts.units.get(facts.rootOf.get(task) ?? '');
      const units = new Set(counted.flatMap(({ id }) => unitOf(id) ?? []));
      const selections = checked.flatMap(({ id }) => {
        const unit = unitOf(id);
        if (!unit) return [];
        return events.get(id)!.flatMap(event => {
          if (event.kind !== 'added' || !inHistory(event.at)) return [];
          const selection = catalogSelection(event.detail);
          return selection ? [{ ...selection, unit, at: event.at, path: event.detail.path ?? '' }] : [];
        });
      });
      const directGlobal = head.project === null ? null
        : new Set(selections.flatMap(({ project, global }) => project === null && global ? [global.check] : []));
      const projects = [...facts.nodes.values()].filter(node => node.kind === 'project' && node.lifecycle !== 'deleted' && allows(node.id));
      const ancestors = new Map(projects.map(node => [node.id, catalogProjects(db, node.id)]));
      const scopes = new Map([[null as string | null, globalScope]]);
      for (const chain of ancestors.values()) for (const scope of chain) scopes.set(scope.id, scope);
      const { latest, changes, prior, globalPaths, registered } = readCheckCatalog(db, [...scopes.values()], inHistory, directGlobal);
      const firstChecks = new Map([...ancestors].map(([project, chain]) => [project, chain.flatMap(scope => registered.get(scope.id) ?? []).sort()[0]]));
      const firstCheckAt = (project: string | null) => project === null ? undefined : firstChecks.get(project);
      // A selected checklist can already cite rework even when the unit was requested before the first registration.
      const eligible = reworkUnits(facts.units.values(), units, firstCheckAt, inPeriod);
      const relevant = checked.filter(({ id }) => {
        const unit = unitOf(id);
        return unit !== undefined && eligible.has(unit);
      });
      const related = db.prepare(`WITH RECURSIVE selected(id) AS (SELECT value FROM json_each(?)),
      related(id,parent_id) AS (
        SELECT id,parent_id FROM tasks WHERE id IN (SELECT id FROM selected)
        UNION SELECT t.id,t.parent_id FROM tasks t JOIN related r ON t.id=r.parent_id WHERE t.kind='task'
      ), causes(id) AS (
        SELECT DISTINCT because FROM checklist_events WHERE task_id IN (SELECT id FROM selected) AND because IS NOT NULL
      )
      SELECT id FROM related UNION
      SELECT l.task_id FROM checklist_submissions s JOIN task_log l ON l.id=s.log_id
        WHERE s.task_id IN (SELECT id FROM selected)
      UNION SELECT l.task_id FROM task_log l JOIN causes c ON c.id=l.id
      UNION SELECT t.id FROM result_decisions d JOIN tasks t ON t.external_id=d.task_id
        WHERE d.id IN (SELECT id FROM causes) OR d.source_id IN (SELECT id FROM causes)`)
        .all(JSON.stringify(relevant.map(row => row.internal))).map(row => String(row.id));
      const logs = taskLogs(db, root, related);
      const causes = reworkCauses(logs.values(), [...eligible].flatMap(unit => unit.outcome.rework));
      const records = db.prepare('SELECT record FROM runs WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY id')
        .all(JSON.stringify(relevant.map(row => row.id))).map(row => JSON.parse(String(row.record)) as RunRecord);
      const review = reviewItems(db, records);
      const runStore = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
      const runList: SplitRun[] = [];
      try {
        for (const record of records) {
          const span = recordedWorkSpan(record, now);
          if (span) runList.push({ id: record.id, task: record.task, ...span, review: review.get(record.id) ?? [],
            steps: null, stepContent: new Map(), usage: runUsageOf(runStore, record) });
        }
      } finally { runStore.close(); }
      const split = splitWork(runList, task => events.get(task) ?? []);
      const submissions = db.prepare('SELECT log_id, through FROM checklist_submissions WHERE task_id=?');
      const uses: CheckUse[] = [];
      const cited = new Map<Unit, Set<string>>();
      const countedTasks = new Set(counted.map(row => row.id));
      const summary = { checked: counted.length, unlinked: 0, unrelated: 0 };
      for (const task of relevant) {
        const unit = unitOf(task.id)!;
        const result = itemFacts({ task: task.id, events: events.get(task.id)!, causes, reviews: review,
          submissions: new Map(submissions.all(task.internal).map(entry => [String(entry.log_id), Number(entry.through)])) });
        const named = cited.get(unit) ?? new Set<string>();
        for (const id of result.cited) named.add(id);
        cited.set(unit, named);
        if (countedTasks.has(task.id)) summary.unrelated += result.unrelated;
        for (const item of result.items) {
          if (inPeriod(item.addedAt)) uses.push({ task, item, unit, cost: split.items.get(itemKey(task.id, item.item)) });
        }
      }
      summary.unlinked = unlinkedRework(eligible, cited);
      const groups = groupCheckUses(uses, prior);
      const folders = new Map<string, Map<Unit, string>>(), portfolios = new Map<string | null, Cohort[]>();
      const folderKey = (project: string | null, path: string) => JSON.stringify([project, path]);
      const selectFolder = (key: string, unit: Unit, at: string) => {
        const set = folders.get(key) ?? new Map<Unit, string>();
        const first = set.get(unit);
        if (!first || at < first) set.set(unit, at);
        folders.set(key, set);
      };
      for (const { project, global, path, unit, at } of selections) {
        selectFolder(folderKey(project, path), unit, at);
        if (global) selectFolder(folderKey(null, globalPaths.get(global.revision) ?? path), unit, at);
      }
      const cohort = (unit: Unit): Cohort => ({ at: unit.outcome.requestedAt, reworked: unit.outcome.rework.length > 0 });
      for (const unit of facts.units.values()) {
        if (!unit.node.requested || !inHistory(unit.outcome.requestedAt)) continue;
        for (const scope of ancestors.get(unit.node.project ?? '') ?? []) {
          const compared = portfolios.get(scope.id) ?? [];
          compared.push(cohort(unit)); portfolios.set(scope.id, compared);
        }
      }

      const catalogRows = new Map<string, CheckRow>();
      for (const [check, { row }] of groups) if (check !== null) catalogRows.set(check, row);
      for (const [key, entry] of latest)
        if (!entry.deleted && !catalogRows.has(key)) catalogRows.set(key, emptyCheckRow(Date.parse(entry.at)));
      const global = new Map([...catalogRows.keys()].flatMap(check => latest.get(check)?.project === null
        ? [[check, globalComparison(groups.get(check)?.uses ?? [])] as const] : []));
      const worsened = new Set([...global].filter(([, comparison]) => comparison.projects.some(project => project.passedAfterGlobal)).map(([check]) => check));
      const diagnoses = diagnose(catalogRows, worsened);
      const ordered = [...catalogRows].sort(([a, x], [b, y]) => rank(diagnoses.get(a)!) - rank(diagnoses.get(b)!) || y.uses - x.uses || a.localeCompare(b));
      const own = groups.get(null)?.row;
      const later = (key: string | null) => laterRoundsCost(new Set(groups.get(key)?.uses.map(({ unit }) => unit)), now);
      return {
        head, minUses: MIN_USES,
        rows: [...ordered.map(([check, row]) => {
          const entry = latest.get(check);
          const folder = entry && folders.get(folderKey(entry.project, entry.path));
          const comparison = entry ? compareRework(entry.addedAt, Array.from(folder ?? [], ([unit, at]) => ({ ...cohort(unit), at })), portfolios.get(entry.project) ?? []) : null;
          return view(row, { check, project: entry?.project ?? null, path: entry?.path ?? null, text: entry?.text ?? null,
            deleted: entry?.deleted ?? true }, diagnoses.get(check)!, later(check), comparison, global.get(check) ?? null);
        }), ...own ? [view(own, { check: null, project: null, path: null, text: null, deleted: false }, [], later(null), null, null)] : []],
        tasks: summary, changes: changes.filter(change => inPeriod(Date.parse(change.at))),
      };
    });
  } finally { store.close(); }
}

export function laterRoundsCost(units: Iterable<Unit>, now: number) {
  const cost = { ms: 0, tokens: 0 };
  for (const unit of units) for (const round of roundsOf(unit, now).slice(1)) {
    cost.ms += round.to - round.from;
    cost.tokens += round.tokens;
  }
  return cost;
}

const rank = (found: readonly string[]) => found.length ? 0 : 1;
function view(row: CheckRow, identity: Pick<AnalysisCheckRow, 'check' | 'project' | 'path' | 'text' | 'deleted'>,
  diagnoses: AnalysisCheckRow['diagnoses'], laterRounds: AnalysisCheckRow['laterRounds'],
  comparison: AnalysisCheckRow['comparison'], global: AnalysisCheckRow['global']): AnalysisCheckRow {
  const amount = (value: { ms: number; tokens: number }) => ({ ms: Math.round(value.ms), tokens: Math.round(value.tokens) });
  return { ...identity, uses: row.uses, tasks: row.tasks, excluded: row.excluded, late: row.late, missing: row.missing, more: row.more,
    caught: row.caught, passed: row.passed, results: row.results, firstNg: row.firstNg, canFail: row.canFail, lastAt: iso(row.lastAt),
    cost: { check: amount(row.cost.check), fix: amount(row.cost.fix), outputChars: row.cost.outputChars, shared: row.cost.shared },
    laterRounds, comparison, global, diagnoses };
}
