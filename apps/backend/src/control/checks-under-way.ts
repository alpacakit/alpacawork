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
 * The event a Run's check of an item goes on from, and which ends the check when it comes: the item's last that counts,
 * or the Run's own last. A result another Run sends late, for an earlier round, changes nothing here.
 */
export const checkedSince = (events: readonly ChecklistEvent[], uncounted: ReadonlyMap<number, unknown>, item: number, run: string) =>
  events.filter(event => event.item === item && (event.run === run || !uncounted.has(event.seq))).at(-1)!.at;

/**
 * When a Run began checking an item: the start it sent, unless its check has ended since (`checkedSince`), or, for an
 * item a review request names, when that request reached the Run.
 */
export function checkBegan(start: { sent?: string; review?: { at: string; launchedAt: string } }, previousAt: string): string | undefined {
  if (start.sent !== undefined && Date.parse(start.sent) >= Date.parse(previousAt)) return start.sent;
  return start.review && later(start.review.at, start.review.launchedAt);
}

type CheckingRun = Pick<ReadRunRecord, 'id' | 'state' | 'requestId' | 'into' | 'started_at'>;

/** A working Run's attempts (itself, and those before it at the same request), and the requests they took in: that one, and those of the Runs that joined them. */
function workOf(run: CheckingRun, runs: readonly CheckingRun[]): { attempts: Set<string>; requests: Set<string> } {
  const attempts = new Set(runs.filter(each => each.requestId === run.requestId).map(each => each.id));
  return { attempts, requests: new Set([run.requestId, ...runs.filter(each => each.into !== null && attempts.has(each.into)).map(each => each.requestId)]) };
}

/**
 * The Run checking each item now, by item. A check is under way from its start (`checkBegan`) until it ends
 * (`checkedSince`), and only while its Run works. A review its Run, or an attempt before it, has answered since it was
 * asked is not begun anew; another reviewer's result that came before the request reached the Run ends nothing.
 */
export function checksUnderWay(events: readonly ChecklistEvent[], uncounted: ReadonlyMap<number, unknown>, items: readonly { id: string; version: number; generation: number }[],
  runs: readonly CheckingRun[], starts: ChecklistStarts | undefined): Map<string, string> {
  const working = starts ? runs.filter(run => run.state === 'running' && run.started_at !== null) : [];
  if (!starts || !working.length) return new Map();
  const rounds = new Map(items.map(item => [item.id, item]));
  const under = new Map<string, { run: string; at: string }>();
  for (const run of working) {
    const { attempts, requests } = workOf(run, runs), begun = new Map<number, Parameters<typeof checkBegan>[0]>();
    const answered = (item: number, asked: string) => events.some(event => event.item === item && event.run !== null && attempts.has(event.run) && Date.parse(event.at) > Date.parse(asked));
    for (const { item, request, version, generation, at } of starts.reviews) {
      const round = rounds.get(checklistId(item));
      if (requests.has(request) && round?.version === version && round.generation === generation && !answered(item, at))
        begun.set(item, { review: { at, launchedAt: run.started_at! } });
    }
    for (const { item, run: by, at } of starts.sent) if (by === run.id) begun.set(item, { ...begun.get(item), sent: at });
    for (const [item, start] of begun) {
      const id = checklistId(item), since = checkedSince(events, uncounted, item, run.id), at = checkBegan(start, since);
      if (!at || later(at, since) !== at) continue;
      if (!under.has(id) || later(at, under.get(id)!.at) === at) under.set(id, { run: run.id, at });
    }
  }
  return new Map([...under].map(([id, { run }]) => [id, run]));
}
