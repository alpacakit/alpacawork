import { isDeepStrictEqual } from 'node:util';
import type { ReadRunRecord, RunId } from '@alpacawork/contract';
import { carrierOf, compareRunIds } from '@alpacawork/contract/run';
import type { StoredRequest } from '@alpacawork/runs';
import type { RecordsReader, TaskBundle } from './projection-contract.js';

export function listedTurnBundle(records: RecordsReader, id: string) {
  const bundle = records.bundle(id);
  return bundle && records.shelf().of(records.projectOf(id)).listed ? bundle : undefined;
}

export function turnFamily(records: RecordsReader, id: string): TaskBundle[] {
  const root = listedTurnBundle(records, id);
  if (!root) return [];
  const family = [root], pending = [...records.children(id)], seen = new Set([id]);
  while (pending.length) {
    const task = pending.pop()!;
    if (seen.has(task)) continue;
    seen.add(task);
    const bundle = records.bundle(task);
    if (!bundle || bundle.task.meta.kind === 'project' && !records.shelf().of(task).listed) continue;
    family.push(bundle);
    pending.push(...records.children(task));
  }
  return family;
}

export const sameInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);
const byCreated = (a: ReadRunRecord, b: ReadRunRecord) => sameInstant(a.created_at, b.created_at) || compareRunIds(a, b);

/**
 * Which request each Run worked on, and which Run sent each request, from what was recorded. The turn of a record and
 * the turn of the work it came from are both told by this, and nowhere else.
 */
export function turnCauses(records: RecordsReader, id: string) {
  const family = turnFamily(records, id);
  const requests = new Map(family.flatMap(bundle => bundle.requests.map(request => [request.id, request] as const)));
  const runs = new Map(family.flatMap(bundle => bundle.runs.map(run => [run.id, run] as const)));
  // A Run woken by returns goes on with what it had asked them for: the instruction of the Run that sent the newest of
  // the requests they close. With no such record, as any Run that continues, the preceding instruction of its placement.
  const wokenBy = new Map<string, StoredRequest>();
  for (const bundle of family) for (const row of bundle.returns) {
    const closed = row.requestId ? requests.get(row.requestId) : undefined;
    if (closed) for (const { wakeRequestId } of row.deliveries) {
      const held = wokenBy.get(wakeRequestId);
      if (!held || sameInstant(closed.submittedAt, held.submittedAt) > 0) wokenBy.set(wakeRequestId, closed);
    }
  }
  const byPlacement = new Map<string, ReadRunRecord[]>();
  for (const run of runs.values()) {
    const list = byPlacement.get(run.placementId) ?? [];
    list.push(run);
    byPlacement.set(run.placementId, list);
  }
  const creator = new Map<string, ReadRunRecord>();
  for (const list of byPlacement.values()) for (const run of list.sort(byCreated)) if (!creator.has(run.requestId)) creator.set(run.requestId, run);
  const instruction = new Map<RunId, string>();
  for (const list of byPlacement.values()) {
    let prior: string | undefined;
    for (const run of list) {
      const continues = requests.get(run.requestId)?.purpose === 'return_continuation';
      if (!continues) prior = run.requestId;
      const sent = wokenBy.get(run.requestId), caller = sent && creator.get(sent.id)?.caller?.run;
      const asked = (continues && caller ? instruction.get(caller) : undefined) ?? prior;
      if (asked) instruction.set(run.id, asked);
    }
  }
  /** The requests a Run took in after its own, newest first. */
  const joined = new Map<RunId, StoredRequest[]>();
  for (const request of requests.values()) {
    if (request.purpose === 'return_continuation' || !request.runId) continue;
    const run = runs.get(request.runId);
    if (run?.state !== 'joined') continue;
    const actual = carrierOf(run, key => runs.get(key));
    const own = actual && requests.get(actual.requestId);
    if (!actual || own && sameInstant(request.submittedAt, own.submittedAt) < 0) continue;
    const list = joined.get(actual.id) ?? [];
    list.push(request);
    joined.set(actual.id, list);
  }
  for (const list of joined.values()) list.reverse().sort((a, b) => sameInstant(b.submittedAt, a.submittedAt));
  /** What a Run was working on: the newest request it had taken in, by a time or in the end. */
  const requestOf = (run: RunId, at?: string): string | undefined =>
    joined.get(run)?.find(request => at === undefined || sameInstant(request.submittedAt, at) <= 0)?.id ?? instruction.get(run);
  return { family, requests, runs, creator, requestOf,
    /** The Run that takes a request's work to its end. */
    carrier(request: string): RunId | undefined {
      const run = requests.get(request)?.runId, held = run ? runs.get(run) : undefined;
      return held && carrierOf(held, key => runs.get(key))?.id;
    },
  };
}
export type TurnCauses = ReturnType<typeof turnCauses>;

function sameTurnRequests(before: readonly StoredRequest[], after: readonly StoredRequest[]) {
  return before === after || before.length === after.length && after.every((request, i) => {
    const old = before[i]!;
    return old === request || request.id === old.id && request.taskId === old.taskId && request.runId === old.runId &&
      request.placementId === old.placementId && request.submittedAt === old.submittedAt && request.purpose === old.purpose &&
      (request.deliveryState === 'aborted') === (old.deliveryState === 'aborted') && request.body === old.body &&
      isDeepStrictEqual(request.author, old.author) && isDeepStrictEqual(request.reason, old.reason);
  });
}

export type TurnRunChanges = ReadonlyMap<string, { bundle: TaskBundle; runs: ReadRunRecord[] }>;
/** The Runs that started, went on or ended since, when that is all that changed under a Task; null when anything that says which request was whose did. */
export function turnRunChanges(held: ReadonlyMap<string, TaskBundle>, records: RecordsReader, id: string): TurnRunChanges | null {
  const family = turnFamily(records, id);
  if (family.length !== held.size) return null;
  const changed = new Map<string, { bundle: TaskBundle; runs: ReadRunRecord[] }>();
  for (const bundle of family) {
    const task = bundle.task.id, previous = held.get(task);
    if (bundle === previous) continue;
    if (!previous || previous.task !== bundle.task || !sameTurnRequests(previous.requests, bundle.requests) ||
      previous.placements !== bundle.placements || previous.returns !== bundle.returns ||
      previous.runs.length !== bundle.runs.length) return null;
    const runs: ReadRunRecord[] = [];
    for (const [i, run] of bundle.runs.entries()) {
      const old = previous.runs[i]!;
      if (run === old && previous.runFiles?.get(run.id)?.errorCause === bundle.runFiles?.get(run.id)?.errorCause) continue;
      if (run.id !== old.id || run.requestId !== old.requestId || run.placementId !== old.placementId ||
        run.created_at !== old.created_at || run.into !== old.into || run.supersededBy !== old.supersededBy || !isDeepStrictEqual(run.caller, old.caller) ||
        run.state === 'joined' || old.state === 'joined') return null;
      runs.push(run);
    }
    changed.set(task, { bundle, runs });
  }
  return changed;
}
