import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { checklistId, type checklistEventSchema, type ChecklistItem, type ChecklistSummary } from '@alpacawork/contract';
import type { z } from 'zod';
import type { ReadRunRecord } from '@alpacawork/contract/run';

type ChecklistEvent = z.output<typeof checklistEventSchema>;
type EventPayload<T> = T extends ChecklistEvent ? Omit<T, 'seq'> : never;
export type NewChecklistEvent = EventPayload<ChecklistEvent>;
export type { ChecklistEvent };

export function appendChecklistEvent(db: DatabaseSync, uuid: string, event: NewChecklistEvent): void {
  if (!db.isTransaction) throw new Error('Checklist events require a transaction');
  const { lastInsertRowid } = db.prepare('INSERT INTO checklist_events(task_id,item,kind,at,run_id,because,detail) VALUES (?,?,?,?,?,?,?)')
    .run(uuid, event.item, event.kind, event.at, event.run, event.because, JSON.stringify(event.detail));
  touch(db, { kind: 'checklist', id: JSON.stringify([uuid, Number(lastInsertRowid)]) });
}

const eventOf = (row: Record<string, unknown>) => ({ seq: Number(row.seq), item: Number(row.item), kind: String(row.kind), at: String(row.at),
  run: row.run_id, because: row.because, detail: JSON.parse(String(row.detail)) }) as ChecklistEvent;

export function eventsOf(db: DatabaseSync, uuid: string, item?: number, through = Number.MAX_SAFE_INTEGER): ChecklistEvent[] {
  return db.prepare(`SELECT * FROM checklist_events WHERE task_id=? AND seq<=?
    ${item === undefined ? '' : 'AND item=?'} ORDER BY seq`).all(uuid, through, ...item === undefined ? [] : [item]).map(eventOf);
}

/** A Task's events by its public ID, as the screen's records hold them. */
export function taskChecklistEvents(db: DatabaseSync, task: string): ChecklistEvent[] {
  return db.prepare(`SELECT e.* FROM checklist_events e JOIN tasks t ON t.id=e.task_id WHERE t.external_id=? ORDER BY e.seq`).all(task).map(eventOf);
}

export function checklistItems(events: readonly ChecklistEvent[]): ChecklistItem[] {
  return foldChecklist(events).items;
}

/** The items the events leave, and which events counted: one pinned to an item's earlier version or generation does not. */
function foldChecklist(events: readonly ChecklistEvent[]) {
  const items = new Map<number, ChecklistItem>();
  const counted = new Set<number>();
  for (const event of events) {
    if (event.kind === 'added') {
      items.set(event.item, { ...event.detail, id: checklistId(event.item), version: 1, generation: 0, status: 'unchecked' });
      counted.add(event.seq);
      continue;
    }
    const item = items.get(event.item);
    if (!item) throw new Error(`Checklist event ${event.seq} has no item`);
    if (item.status === 'excluded' || item.version !== event.detail.version || item.generation !== event.detail.generation) continue;
    counted.add(event.seq);
    switch (event.kind) {
      case 'dropped': item.status = 'excluded'; item.version++; item.reason = event.detail.reason; break;
      case 'reopened': item.status = 'unchecked'; item.generation++; break;
      case 'ok': item.status = 'ok'; break;
      case 'ng': item.status = 'ng'; item.generation++; break;
    }
  }
  return { items: [...items.values()], counted };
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
 * What the screen shows of a checklist: each item with every event sent to it, marked whether it counted, and how many
 * counted NGs it has; `senders` names, by Run, who sent them, as the Run was launched.
 */
export function checklistView(events: readonly ChecklistEvent[], runs: readonly Pick<ReadRunRecord, 'id' | 'role' | 'agent' | 'launch'>[]) {
  const { items, counted } = foldChecklist(events);
  const groups = checklistGroups(items.map(item => {
    const own = events.filter(event => checklistId(event.item) === item.id).map(event => ({ ...event, counted: counted.has(event.seq) }));
    return { ...item, ngs: own.filter(event => event.kind === 'ng' && event.counted).length, events: own };
  }));
  const sent = new Set(events.map(event => event.run));
  const senders = Object.fromEntries(runs.filter(run => sent.has(run.id)).map(run => [run.id, { role: run.role, agent: run.agent,
    modelId: run.launch.values.model?.trim() || null, effort: run.launch.values.effort?.trim() || null }]));
  return { summary: checklistSummary(items), groups, senders };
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
