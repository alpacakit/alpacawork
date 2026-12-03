/**
 * The checks table (`analysis checks`): for each check of the catalog, how often tasks chose it, what checking and fixing
 * it cost, how often it stopped a result before submission (NG) and how often it let one through (OK at the submission,
 * then sent back for it), and what to fix about it. Every count is read from the checklist events and the task log; the
 * link between an event and a send-back is the event's cause (`because`), never a guess from times.
 */
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import type { ChecklistDefinition, ChecklistItem } from '@alpacawork/contract';
import type { AnalysisCheckDiagnosis, AnalysisCheckRow } from '@alpacawork/contract/analysis';
import { needsCause } from '@alpacawork/raw';
import { decisionEntries } from '../control/recorded-verdicts.js';
import { replayChecklist } from '../control/checklist-events.js';
import { catalogSelection } from './check-catalog-reads.js';
import { type Amount, type ChecklistEvent, type ItemCost, type ReviewItem } from './work-split.js';
import { median, type Outcome } from './rules.js';

/**
 * What a cause names, for the checks: a send-back judged as a shortfall or a misreading (`shortfall`: the check was
 * already needed at the submission), another judged send-back (`judged`), rework the user or the requester asked for
 * without such a judgment (`more`: an action counted by the task outcome).
 */
export type Cause = { kind: 'shortfall' | 'judged' | 'more' | 'instruction'; record: string; submission: string | null };
const SHORTFALL_CAUSES: ReadonlySet<string> = new Set(['shortfall', 'misread']);

/** Resolve aliases to the canonical action and, for decisions, its recorded subject. */
export function reworkCauses(logs: Iterable<readonly TaskLog[]>, rework: Outcome['rework']): Map<string, Cause> {
  const result = new Map<string, Cause>();
  const ids = new Set(rework.map(({ id }) => id));
  for (const log of logs) {
    for (const entry of log) {
      if (ids.has(entry.id)) result.set(entry.id, { kind: 'more', record: entry.id, submission: null });
      else if (entry.kind === 'request_accepted') result.set(entry.id, { kind: 'instruction', record: entry.id, submission: null });
    }
    for (const { fact, taken } of decisionEntries(log)) {
      if (!needsCause(taken.code)) continue;
      const kind = taken.cause !== null && SHORTFALL_CAUSES.has(taken.cause) ? 'shortfall' : 'judged';
      const cause = { kind, record: fact.source, submission: fact.question ?? fact.subjectLog } as const;
      for (const id of [fact.id, fact.source]) result.set(id, cause);
    }
  }
  return result;
}

export type CheckedTask = {
  task: string; events: readonly ChecklistEvent[];
  /** The frozen sequence for this task, keyed by the exact report or question, including ancestors' submissions. */
  submissions: ReadonlyMap<string, number>;
  causes: ReadonlyMap<string, Cause>;
  reviews?: ReadonlyMap<string, readonly ReviewItem[]>;
};

/** What happened to one item, in the table's terms. */
export type ItemFacts = {
  task: string; item: number; definition: ChecklistDefinition; addedAt: number;
  /** Added after the task's first choice (not in the same Run as its first added items). */
  late: boolean;
  /** Added for a send-back judged a shortfall or misreading (`missing`), or for more asked (`more`). */
  addedFor: 'missing' | 'more' | null;
  excluded: boolean;
  /** NG results linked to an instruction before the item first appeared in a submission. */
  caught: number;
  hadNg: boolean;
  /** OK at the submission a shortfall send-back answered, then NG (directly, or reopened and then NG). */
  passed: number;
  /** The first result it got, if any. */
  first: 'ok' | 'ng' | null;
  /** Whether a result came by a way that can also say NG: a test, an exit code, or the reviewer named for it. */
  canFail: boolean;
  lastAt: number;
};

/** Each item of a task with what happened to it, and the task's rework that no checklist event names. */
export function itemFacts(task: CheckedTask): { items: ItemFacts[]; cited: ReadonlySet<string>; unrelated: number } {
  const { events, causes } = task, facts = new Map<number, ItemFacts>();
  const firstRun = events.find(event => event.kind === 'added' && event.detail.source.kind !== 'migration')?.run ?? null;
  const cited = new Set<string>(), passed = new Map<number, Set<string>>();
  const statuses = new Map<number, { seq: number; status: ChecklistItem['status'] }[]>();
  const submissions = [...new Set(task.submissions.values())].sort((a, b) => a - b);
  let unrelated = 0;
  const statusAt = (through: number, item: number) => {
    const changes = statuses.get(item) ?? [];
    for (let i = changes.length - 1; i >= 0; i--) if (changes[i]!.seq <= through) return changes[i]!.status;
    return undefined;
  };
  const reopenedBy = new Map<number, Cause>();
  replayChecklist(events, (event, state) => {
    if (event.kind === 'added' && event.detail.source.kind === 'migration') return;
    const stateChanges = statuses.get(event.item) ?? [];
    if (stateChanges.at(-1)?.status !== state.status) {
      stateChanges.push({ seq: event.seq, status: state.status });
      statuses.set(event.item, stateChanges);
    }
    const cause = event.because === null ? undefined : causes.get(event.because);
    if (cause) cited.add(cause.record);
    if (event.kind === 'added') {
      const shortfall = cause?.kind === 'shortfall' && cause.submission !== null && task.submissions.has(cause.submission);
      const late = event.run !== firstRun;
      facts.set(event.item, { task: task.task, item: event.item, definition: event.detail, addedAt: Date.parse(event.at), late,
        addedFor: shortfall ? 'missing' : cause?.kind === 'more' ? 'more' : null,
        excluded: false, caught: 0, hadNg: false, passed: 0, first: null, canFail: false, lastAt: Date.parse(event.at) });
      if (cause?.kind === 'judged' || cause?.kind === 'shortfall' && !shortfall || (!cause && (late || event.because !== null))) unrelated++;
      return;
    }
    const fact = facts.get(event.item);
    if (!fact) return;
    fact.lastAt = Date.parse(event.at);
    if (event.kind === 'dropped') { fact.excluded = state.status === 'excluded'; return; }
    if (event.kind === 'reopened') {
      if (cause) reopenedBy.set(event.item, cause);
      else { reopenedBy.delete(event.item); unrelated++; }
      return;
    }
    fact.first ??= event.kind;
    if (event.detail.trial || event.detail.exitCode !== undefined ||
        event.run !== null && task.reviews?.get(event.run)?.some(review => review.item === event.item && review.from <= Date.parse(event.at))) fact.canFail = true;
    const reopened = reopenedBy.get(event.item);
    reopenedBy.delete(event.item);
    if (event.kind === 'ok') return;
    fact.hadNg = true;
    const reason = event.because === null || cause?.kind === 'instruction' && reopened ? reopened : cause;
    if (reason?.kind === 'shortfall') {
      const through = reason.submission === null ? undefined : task.submissions.get(reason.submission);
      if (through === undefined) { unrelated++; return; }
      const actions = passed.get(event.item) ?? new Set<string>();
      if (!actions.has(reason.record) && statusAt(through, event.item) === 'ok') {
        actions.add(reason.record);
        passed.set(event.item, actions);
        fact.passed++;
      }
    } else {
      const firstSubmission = submissions.find(through => through >= stateChanges[0]!.seq) ?? Infinity;
      if (reason?.kind === 'instruction' && event.seq <= firstSubmission) fact.caught++;
      else unrelated++;
    }
  });
  return { items: [...facts.values()], cited, unrelated };
}

/** The fewest uses in each set whose share is judged. A recorded let-through can always be shown. */
export const MIN_USES = 3;
const HALF = 0.5, COSTLY = 2;

export type CheckRow = {
  uses: number; tasks: number; excluded: number; late: number; missing: number; more: number;
  caught: number; passed: number; results: number; firstNg: number; canFail: number; hadNg: number; addedLate: number; lastAt: number;
  cost: { check: Amount; fix: Amount; outputChars: number; shared: boolean };
};

export const emptyCheckRow = (lastAt: number): CheckRow => ({
  uses: 0, tasks: 0, excluded: 0, late: 0, missing: 0, more: 0, caught: 0, passed: 0, results: 0, firstNg: 0,
  canFail: 0, hadNg: 0, addedLate: 0, lastAt, cost: { check: { ms: 0, tokens: 0 }, fix: { ms: 0, tokens: 0 }, outputChars: 0, shared: false },
});

/** Adds an item to its row (a check of the catalog, or the task-only items). */
export function addItem(row: CheckRow | undefined, facts: ItemFacts, cost: ItemCost | undefined): CheckRow {
  const next = row ?? emptyCheckRow(facts.lastAt);
  next.uses++;
  if (facts.excluded) next.excluded++;
  if (facts.late) next.late++;
  if (facts.late || facts.addedFor === 'missing') next.addedLate++;
  if (facts.hadNg) next.hadNg++;
  if (facts.addedFor === 'missing') next.missing++;
  if (facts.addedFor === 'more') next.more++;
  next.caught += facts.caught; next.passed += facts.passed;
  if (facts.first) next.results++;
  if (facts.first === 'ng') next.firstNg++;
  if (facts.canFail) next.canFail++;
  next.lastAt = Math.max(next.lastAt, facts.lastAt);
  if (cost) {
    for (const part of ['check', 'fix'] as const) { next.cost[part].ms += cost[part].ms; next.cost[part].tokens += cost[part].tokens; }
    next.cost.outputChars += cost.outputChars;
    next.cost.shared ||= cost.shared;
  }
  return next;
}

const costMs = (row: CheckRow) => row.cost.check.ms;

/** Compare frozen local and global definitions in each project, using the same item counts as the checks table. */
export function globalComparison(uses: Iterable<{ task: { project: string }; item: ItemFacts; cost: ItemCost | undefined }>): NonNullable<AnalysisCheckRow['global']> {
  const groups = new Map<string, { before?: CheckRow; after?: CheckRow }>();
  for (const { task, item, cost } of uses) {
    const source = catalogSelection(item.definition);
    if (!source) continue;
    const versions = groups.get(task.project) ?? {};
    const side = source.global ? 'after' : 'before';
    versions[side] = addItem(versions[side], item, cost);
    groups.set(task.project, versions);
  }
  const counts = (row: CheckRow | undefined) => ({ uses: row?.uses ?? 0, firstNg: row?.firstNg ?? 0,
    results: row?.results ?? 0, passed: row?.passed ?? 0, cost: row?.cost.check ?? { ms: 0, tokens: 0 } });
  const projects = [...groups].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).map(([project, group]) => {
    const before = counts(group.before), after = counts(group.after);
    const passedAfterGlobal = before.uses >= MIN_USES && after.uses >= MIN_USES && after.passed * before.uses > before.passed * after.uses;
    return { project, before, after, passedAfterGlobal };
  });
  return { projects };
}

/**
 * What to fix about each check, most pressing first (design 6): increased let-throughs after going global → the
 * project's method or link; let through → its pass condition or way of checking;
 * NG at first more often than not → into the request or the skill; added late or for a send-back more often than not →
 * its "when needed"; excluded more often than not → its "when needed" is too wide; used, able to fail and never NG nor
 * let through → drop it or check it more cheaply; checking it costs twice the median check per use → change the way.
 */
export function diagnose(rows: ReadonlyMap<string, CheckRow>, passedAfterGlobal: ReadonlySet<string> = new Set()): Map<string, AnalysisCheckDiagnosis[]> {
  const perUse = [...rows.values()].filter(row => row.uses && costMs(row) > 0).map(row => costMs(row) / row.uses);
  const typical = perUse.length >= MIN_USES ? median(perUse) : null;
  return new Map([...rows].map(([key, row]) => {
    const found: AnalysisCheckDiagnosis[] = [];
    if (passedAfterGlobal.has(key)) found.push('passed-after-global');
    if (row.passed > 0) found.push('passed-through');
    if (row.uses >= MIN_USES) {
      if (row.results && row.firstNg / row.results >= HALF) found.push('fails-first');
      if (row.addedLate / row.uses >= HALF) found.push('added-late');
      if (row.excluded / row.uses >= HALF) found.push('often-excluded');
      if (row.canFail >= MIN_USES && row.hadNg === 0 && row.passed === 0) found.push('never-fails');
      if (typical !== null && costMs(row) / row.uses >= COSTLY * typical) found.push('costly');
    }
    return [key, found];
  }));
}
