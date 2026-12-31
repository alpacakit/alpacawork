import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { checklistId, type checklistEventSchema, type ChecklistItem, type ChecklistSummary, type ChecklistVerdictVersionRef } from '@alpacawork/contract';
import type { z } from 'zod';
import { runIdOf, runNumber, type ReadRunRecord } from '@alpacawork/contract/run';
import { checksUnderWay, type ChecklistStarts } from './checks-under-way.js';

type ChecklistEvent = z.output<typeof checklistEventSchema>;
type EventPayload<T> = T extends ChecklistEvent ? Omit<T, 'seq'> : never;
export type NewChecklistEvent = EventPayload<ChecklistEvent>;
export type { ChecklistEvent };

export function appendChecklistEvent(db: DatabaseSync, uuid: string, event: NewChecklistEvent): number {
  if (!db.isTransaction) throw new Error('Checklist events require a transaction');
  const { lastInsertRowid } = db.prepare('INSERT INTO checklist_events(task_id,item,kind,at,run_id,because,detail) VALUES (?,?,?,?,?,?,?)')
    .run(uuid, event.item, event.kind, event.at, event.run === null ? null : runNumber(event.run), event.because, JSON.stringify(event.detail));
  touch(db, { kind: 'checklist', id: JSON.stringify([uuid, Number(lastInsertRowid)]) });
  return Number(lastInsertRowid);
}

const eventOf = (row: Record<string, unknown>) => ({ seq: Number(row.seq), item: Number(row.item), kind: String(row.kind), at: String(row.at),
  run: runIdOf(row.run_id), because: row.because, detail: JSON.parse(String(row.detail)) }) as ChecklistEvent;

export function eventsOf(db: DatabaseSync, uuid: string, item?: number, through = Number.MAX_SAFE_INTEGER): ChecklistEvent[] {
  return db.prepare(`SELECT * FROM checklist_events WHERE task_id=? AND seq<=?
    ${item === undefined ? '' : 'AND item=?'} ORDER BY seq`).all(uuid, through, ...item === undefined ? [] : [item]).map(eventOf);
}

/** A Task's events by its public ID (one item's only, with `item`), as the screen's records hold them. */
export function taskChecklistEvents(db: DatabaseSync, task: string, item?: number): ChecklistEvent[] {
  return db.prepare(`SELECT e.* FROM checklist_events e JOIN tasks t ON t.id=e.task_id WHERE t.external_id=?
    ${item === undefined ? '' : 'AND e.item=?'} ORDER BY e.seq`).all(task, ...item === undefined ? [] : [item]).map(eventOf);
}

/** The events of the items named, of many Tasks at once, by the Task's record ID. */
export function eventsOfItems(db: DatabaseSync, items: readonly (readonly [uuid: string, item: number])[]): Map<string, ChecklistEvent[]> {
  const found = new Map<string, ChecklistEvent[]>();
  for (const row of db.prepare(`SELECT e.* FROM json_each(?) w CROSS JOIN checklist_events e
      ON e.task_id=json_extract(w.value,'$[0]') AND e.item=json_extract(w.value,'$[1]') ORDER BY e.seq`).all(JSON.stringify(items))) {
    const uuid = String(row.task_id), events = found.get(uuid);
    if (events) events.push(eventOf(row));
    else found.set(uuid, [eventOf(row)]);
  }
  return found;
}

export function checklistItems(events: readonly ChecklistEvent[]): ChecklistItem[] {
  return foldChecklist(events).items;
}

/**
 * The items the events leave, why an event did not count (it came after the item was set aside, or it was pinned to
 * an earlier round of the item), each counted verdict, the verdict that decides each item's current state, and its
 * last counted NG.
 */
export function foldChecklist(events: readonly ChecklistEvent[]) {
  const items = new Map<number, ChecklistItem>();
  const uncounted = new Map<number, 'excluded' | 'earlier'>();
  const counted = new Map<number, 'ok' | 'ng'>();
  const currentVerdictSeq = new Map<number, number>();
  const lastNgSeq = new Map<number, number>();
  for (const event of events) {
    if (event.kind === 'added') {
      items.set(event.item, { ...event.detail, id: checklistId(event.item), version: 1, generation: 0, status: 'unchecked' });
      currentVerdictSeq.delete(event.item);
      lastNgSeq.delete(event.item);
      continue;
    }
    const item = items.get(event.item);
    if (!item) throw new Error(`Checklist event ${event.seq} has no item`);
    if (item.status === 'excluded') { uncounted.set(event.seq, 'excluded'); continue; }
    if (item.version !== event.detail.version || item.generation !== event.detail.generation) { uncounted.set(event.seq, 'earlier'); continue; }
    switch (event.kind) {
      case 'excluded': item.status = 'excluded'; item.version++; item.reason = event.detail.reason; currentVerdictSeq.delete(event.item); break;
      case 'reopened': item.status = 'unchecked'; item.generation++; currentVerdictSeq.delete(event.item); break;
      case 'ok': item.status = 'ok'; counted.set(event.seq, 'ok'); currentVerdictSeq.set(event.item, event.seq); break;
      case 'ng': item.status = 'ng'; item.generation++; counted.set(event.seq, 'ng'); currentVerdictSeq.set(event.item, event.seq);
        lastNgSeq.set(event.item, event.seq); break;
    }
  }
  return { items: [...items.values()], uncounted, counted, currentVerdictSeq, lastNgSeq };
}

export type ChecklistVersionLink = { seq: number; role: string; versionId: number };
export type ChecklistVersionResult = { seq: number; kind: 'ok' | 'ng'; inEffect: boolean };

/**
 * The final counted verdict for each checklist item and subject deliverable version, and whether that verdict still
 * decides the item's current state. Versions seen only as evidence, and verdicts that did not count, leave no result.
 * Keys are `item:versionId` within one Task.
 */
export function checklistVersionResults(events: readonly ChecklistEvent[], links: readonly ChecklistVersionLink[],
  folded = foldChecklist(events)) {
  const eventsBySeq = new Map(events.map(event => [event.seq, event]));
  const results = new Map<string, ChecklistVersionResult>();
  for (const link of links) {
    if (link.role !== 'subject') continue;
    const event = eventsBySeq.get(link.seq);
    const kind = event && folded.counted.get(event.seq);
    if (!event || !kind) continue;
    const key = `${event.item}:${link.versionId}`;
    if ((results.get(key)?.seq ?? 0) < event.seq) results.set(key, { seq: event.seq, kind, inEffect: false });
  }
  for (const result of results.values()) {
    const event = eventsBySeq.get(result.seq)!;
    result.inEffect = folded.currentVerdictSeq.get(event.item) === result.seq;
  }
  return results;
}

/** The subject links of one Task's verdict events, across all its deliverables. */
export function taskVerdictVersionLinks(db: DatabaseSync, taskUuid: string): ChecklistVersionLink[] {
  const rows = db.prepare(`SELECT vv.event_seq AS seq, vv.role, vv.version_id AS versionId
    FROM verdict_versions vv JOIN checklist_events e ON e.seq=vv.event_seq
    WHERE e.task_id=? ORDER BY vv.event_seq, vv.version_id`).all(taskUuid);
  return rows.map(row => ({ seq: Number(row.seq), role: String(row.role), versionId: Number(row.versionId) }));
}

export function checklistVersionResultsForTask(db: DatabaseSync, taskUuid: string, events = eventsOf(db, taskUuid)) {
  return checklistVersionResults(events, taskVerdictVersionLinks(db, taskUuid));
}

/** The newest version of each deliverable a verdict event saw as its subject. */
export function subjectVersionsOfEvent(db: DatabaseSync, seq: number) {
  const rows = db.prepare(`SELECT dv.deliverable_id AS deliverable, max(dv.number) AS version
    FROM verdict_versions vv JOIN deliverable_versions dv ON dv.id=vv.version_id
    WHERE vv.event_seq=? AND vv.role='subject' GROUP BY dv.deliverable_id ORDER BY dv.deliverable_id`).all(seq);
  return rows.map(row => ({ deliverable: Number(row.deliverable), version: Number(row.version) }));
}

/** The list's two levels: a group per top folder of the catalog (null: this task only), in the order items were added. */
export function checklistGroups<Item extends ChecklistItem>(items: readonly Item[]) {
  const groups = new Map<string | null, Item[]>();
  for (const entry of items) {
    const group = entry.path?.split('/')[0] ?? null;
    groups.set(group, [...groups.get(group) ?? [], entry]);
  }
  return [...groups].map(([path, entries]) => ({ path, summary: checklistSummary(entries), items: entries }));
}

/**
 * How long each counted result took to reach, by event `seq`, for those whose start was recorded. A moment in which
 * several checks of the Task were under way is split equally among them, so the times add up to the time that passed.
 */
export function checkTimes(events: readonly ChecklistEvent[], counted: ReadonlyMap<number, 'ok' | 'ng'>): Map<number, number> {
  const checks = events.flatMap(event => (event.kind === 'ok' || event.kind === 'ng') && counted.has(event.seq) && event.detail.startedAt !== undefined
    ? [{ seq: event.seq, from: Date.parse(event.detail.startedAt), to: Date.parse(event.at) }] : []);
  const took = new Map(checks.map(check => [check.seq, 0]));
  const moments = [...new Set(checks.flatMap(check => [check.from, check.to]))].sort((a, b) => a - b);
  for (const [at, from] of moments.entries()) {
    const to = moments[at + 1];
    if (to === undefined) break;
    const underWay = checks.filter(check => check.from <= from && check.to >= to);
    for (const { seq } of underWay) took.set(seq, took.get(seq)! + (to - from) / underWay.length);
  }
  return new Map([...took].map(([seq, ms]) => [seq, Math.round(ms)]));
}

/**
 * What the screen shows of a checklist: each item with every event sent to it, marked why one did not count, and how
 * many counted NGs it has, how long each result took, and the Run checking it now; `senders` names, by Run, who sent
 * them or is checking, as the Run was launched.
 */
export function checklistView(events: readonly ChecklistEvent[], runs: readonly SenderRun[], starts?: ChecklistStarts,
  verdictVersions?: readonly (ChecklistVerdictVersionRef & { seq: number })[]) {
  const { items, uncounted, counted } = foldChecklist(events);
  const took = checkTimes(events, counted), checking = checksUnderWay(events, uncounted, items, runs, starts);
  const groups = checklistGroups(items.map(item => {
    const own = events.filter(event => checklistId(event.item) === item.id).map(event => {
      const tookMs = took.get(event.seq);
      return { ...event, uncounted: uncounted.get(event.seq) ?? null, ...(tookMs !== undefined && { tookMs }) };
    });
    const by = checking.get(item.id);
    return { ...item, ngs: own.filter(event => event.kind === 'ng' && !event.uncounted).length, ...(by !== undefined && { checking: by }), events: own };
  }));
  const senders = Object.fromEntries(sendersOf(events, runs, checking).map(run => [run.id, { role: run.role, agent: run.agent,
    ...launchModelAndEffort(run.launch) }]));
  if (!verdictVersions?.length) return { summary: checklistSummary(items), groups, senders };
  const bySeq: Record<string, ChecklistVerdictVersionRef[]> = {};
  for (const { seq, ...ref } of verdictVersions) {
    const key = String(seq);
    (bySeq[key] ??= []).push(ref);
  }
  return { summary: checklistSummary(items), groups, senders, verdictVersions: bySeq };
}

type SenderRun = Pick<ReadRunRecord, 'id' | 'role' | 'agent' | 'launch' | 'state' | 'requestId' | 'into' | 'started_at'>;
/** The Runs that sent the events or are checking, and can be named now. */
const sendersOf = (events: readonly ChecklistEvent[], runs: readonly SenderRun[], checking: ReadonlyMap<string, string>) => {
  const sent = new Set([...events.map(event => event.run), ...checking.values()]);
  return runs.filter(run => sent.has(run.id));
};

/**
 * What `checklistView` answers changes with: the last event, which senders it can name (a Run read back after a
 * failed read, or one no longer read) and which checks are under way. Absent while there is no event.
 */
export function checklistVersion(events: readonly ChecklistEvent[], runs: readonly SenderRun[], starts?: ChecklistStarts): string | undefined {
  const last = events.at(-1);
  if (!last) return undefined;
  const { items, uncounted } = foldChecklist(events), checking = checksUnderWay(events, uncounted, items, runs, starts);
  return [last.seq, sendersOf(events, runs, checking).map(run => run.id).sort().join(','),
    ...checking.size ? [[...checking].map(([item, run]) => `${item}@${run}`).sort().join(',')] : []].join(':');
}

/**
 * A done report waits for its checklist: every item passed or set aside. One that cannot be fixed or checked before then
 * is the user's to decide, asked as a question; the report is refused with the items still open.
 */
export function assertChecklistSettled(db: DatabaseSync, task: string): void {
  const open = checklistItems(taskChecklistEvents(db, task)).filter(item => item.status === 'unchecked' || item.status === 'ng');
  if (!open.length) return;
  const items = open.map(item => item.id).join(', ');
  throw new Problem(PROBLEM_CODE.invalidInput, `${task} cannot be reported done while ${items} ${open.length === 1 ? 'is' : 'are'} ` +
    'unchecked or NG. Check them, or ask the user how to proceed when one cannot be fixed or checked', { task, items: open.map(item => item.id) },
    { reason: { kind: 'checklist_unsettled', task, items } });
}

export function checklistSummary(items: readonly ChecklistItem[]): ChecklistSummary {
  const counts = { unchecked: 0, ok: 0, ng: 0, excluded: 0 };
  for (const item of items) counts[item.status]++;
  return counts;
}

export function checklistPreview(items: readonly ChecklistItem[], includeOk = false) {
  return { summary: checklistSummary(items), items: [
    ...items.filter(item => item.status === 'unchecked'), ...items.filter(item => item.status === 'ng'),
    ...includeOk ? items.filter(item => item.status === 'ok') : [],
  ] };
}

export function captureChecklistSubmission(db: DatabaseSync, task: string, log: string): void {
  db.prepare(`INSERT INTO checklist_submissions(log_id,task_id,through)
    WITH RECURSIVE branch(id) AS (
      SELECT id FROM tasks WHERE external_id=?
      UNION ALL SELECT t.id FROM tasks t JOIN branch b ON t.parent_id=b.id
    )
    SELECT ?,branch.id,coalesce((SELECT max(seq) FROM checklist_events e WHERE e.task_id=branch.id),0) FROM branch`)
    .run(task, log);
}

/** A submission freezes both the membership of its branch and the last event of each task. */
export function checklistSubmission(db: DatabaseSync, log: string) {
  const rows = db.prepare(`SELECT t.id, t.external_id, s.through FROM checklist_submissions s
    JOIN tasks t ON t.id=s.task_id WHERE s.log_id=? ORDER BY t.number`).all(log);
  if (!rows.length) return undefined;
  const tasks = rows.map(row => ({ task: String(row.external_id), through: Number(row.through) }));
  const summary = checklistSummary(rows.flatMap(row => checklistItems(eventsOf(db, String(row.id), undefined, Number(row.through)))));
  return { tasks, summary };
}

export function taskChecklistPreview(db: DatabaseSync, task: string, includeOk = false) {
  const row = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task);
  return checklistPreview(row ? checklistItems(eventsOf(db, String(row.id))) : [], includeOk);
}
