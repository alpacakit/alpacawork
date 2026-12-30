import type { DatabaseSync } from 'node:sqlite';
import { checklistId } from '@alpacawork/contract';
import { runIdOf, type ReadRunRecord } from '@alpacawork/contract/run';
import type { ChecklistEvent } from './checklist-events.js';

/** What a Task's records say of checks begun: the starts its Runs sent, and the items each review request names. */
export type ChecklistStarts = {
  readonly sent: readonly { item: number; run: string; at: string }[];
  readonly reviews: readonly { item: number; request: string; version: number; generation: number; at: string }[];
};

export function taskChecklistStarts(db: DatabaseSync, task: string): ChecklistStarts {
  const sent = db.prepare(`SELECT s.item,s.run_id,s.at FROM checklist_starts s JOIN tasks t ON t.id=s.task_id
    WHERE t.external_id=? ORDER BY s.run_id,s.item`).all(task);
  const reviews = db.prepare(`SELECT r.item,r.request_id,r.version,r.generation,q.submitted_at FROM requests q
    JOIN checklist_reviews r ON r.request_id=q.id WHERE q.task_id=? ORDER BY q.submitted_at,q.id,r.item`).all(task);
  return {
    sent: sent.map(row => ({ item: Number(row.item), run: runIdOf(row.run_id)!, at: String(row.at) })),
    reviews: reviews.map(row => ({ item: Number(row.item), request: String(row.request_id), version: Number(row.version),
      generation: Number(row.generation), at: String(row.submitted_at) })),
  };
}

export const later = (one: string, other: string) => Date.parse(one) >= Date.parse(other) ? one : other;

/**
 * When a Run began checking an item: the start it sent, unless the item has had an event since, or, for an item a
 * review request names, when that request reached the Run.
 */
export function checkBegan(start: { sent?: string; review?: { at: string; launchedAt: string } }, previousAt: string): string | undefined {
  if (start.sent !== undefined && Date.parse(start.sent) >= Date.parse(previousAt)) return start.sent;
  return start.review && later(start.review.at, start.review.launchedAt);
}

type CheckingRun = Pick<ReadRunRecord, 'id' | 'state' | 'requestId' | 'into' | 'started_at'>;

/** The requests a working Run took in: its own, and those of the Runs that joined it or an earlier attempt at it. */
function requestsTaken(run: CheckingRun, runs: readonly CheckingRun[]): Set<string> {
  const attempts = new Set(runs.filter(each => each.requestId === run.requestId).map(each => each.id));
  return new Set([run.requestId, ...runs.filter(each => each.into !== null && attempts.has(each.into)).map(each => each.requestId)]);
}

/**
 * The Run checking each item now, by item. A check is under way from its start (`checkBegan`) until the item's next
 * event, whoever sent it, and only while its Run works.
 */
export function checksUnderWay(events: readonly ChecklistEvent[], items: readonly { id: string; version: number; generation: number }[],
  runs: readonly CheckingRun[], starts: ChecklistStarts | undefined): Map<string, string> {
  const working = starts ? runs.filter(run => run.state === 'running' && run.started_at !== null) : [];
  if (!starts || !working.length) return new Map();
  const previous = new Map(events.map(event => [checklistId(event.item), event.at]));
  const rounds = new Map(items.map(item => [item.id, item]));
  const under = new Map<string, { run: string; at: string }>();
  for (const run of working) {
    const taken = requestsTaken(run, runs), begun = new Map<string, Parameters<typeof checkBegan>[0]>();
    for (const { item, request, version, generation, at } of starts.reviews) {
      const id = checklistId(item), round = rounds.get(id);
      if (taken.has(request) && round?.version === version && round.generation === generation)
        begun.set(id, { review: { at, launchedAt: run.started_at! } });
    }
    for (const { item, run: by, at } of starts.sent) if (by === run.id) begun.set(checklistId(item), { ...begun.get(checklistId(item)), sent: at });
    for (const [id, start] of begun) {
      const last = previous.get(id), at = last && checkBegan(start, last);
      if (!at || Date.parse(at) < Date.parse(last)) continue;
      if (!under.has(id) || later(at, under.get(id)!.at) === at) under.set(id, { run: run.id, at });
    }
  }
  return new Map([...under].map(([id, { run }]) => [id, run]));
}
