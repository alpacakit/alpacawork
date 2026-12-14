import { isDeepStrictEqual } from 'node:util';
import type { ReadRunRecord, RunId } from '@alpacawork/contract';
import { carrierOf, compareRunIds } from '@alpacawork/contract/run';
import type { StoredRequestFacts } from '@alpacawork/runs';
import type { RecordsReader } from './projection-contract.js';
import { rememberRequestRun } from './history-request-run.js';
import { finishRecords } from './record-work.js';

import { historyBundle, type HistoryBundle } from './workspace-records.js';

export function listedTurnBundle(records: RecordsReader, id: string) {
  const bundle = records.bundle(id);
  return bundle && records.shelf().of(records.projectOf(id)).listed ? bundle : undefined;
}

export function turnFamily(records: RecordsReader, id: string): HistoryBundle[] {
  return finishRecords(turnFamilySteps(records, id));
}
function* turnFamilySteps(records: RecordsReader, id: string) {
  const root = historyBundle(records, id);
  if (!root) return [];
  const family = [root], pending = [...records.children(id)], seen = new Set([id]);
  while (pending.length) {
    yield;
    const task = pending.pop()!;
    if (seen.has(task)) continue;
    seen.add(task);
    const bundle = historyBundle(records, task);
    if (!bundle || bundle.task.meta.kind === 'project') continue;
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
  return finishRecords(turnCauseSteps(records, id));
}

export function* turnCauseSteps(records: RecordsReader, id: string) {
  const family = yield* turnFamilySteps(records, id);
  const requests = new Map<string, StoredRequestFacts>(), runs = new Map<RunId, ReadRunRecord>();
  const byPlacement = new Map<string, ReadRunRecord[]>();
  for (const bundle of family) {
    for (const request of bundle.requests) { requests.set(request.id, request); yield; }
    for (const run of bundle.runs) {
      runs.set(run.id, run);
      const list = byPlacement.get(run.placementId) ?? [];
      list.push(run);
      byPlacement.set(run.placementId, list);
      yield;
    }
  }
  const creator = new Map<string, ReadRunRecord>();
  // A Run that only goes on (woken by a return, say) goes on with the request its placement was last given.
  const instruction = new Map<RunId, string>();
  for (const list of byPlacement.values()) {
    let prior: string | undefined;
    for (const run of list.sort(byCreated)) {
      rememberRequestRun(creator, run.requestId, run);
      if (requests.get(run.requestId)?.purpose !== 'return_continuation') prior = run.requestId;
      if (prior) instruction.set(run.id, prior);
      yield;
    }
  }
  /** Requests and returns admitted to an execution, newest first. A joined Run is only an admission record. */
  const took = new Map<RunId, StoredRequestFacts[]>();
  const carrier = (request: StoredRequestFacts) => {
    const run = request.runId ? runs.get(request.runId) : undefined;
    return run && carrierOf(run, key => runs.get(key));
  };
  for (const request of requests.values()) {
    yield;
    if (request.deliveryState === 'aborted') continue;
    const admitted = carrier(request);
    if (!admitted || admitted.state === 'joined') continue;
    const list = took.get(admitted.id) ?? [];
    list.push(request);
    took.set(admitted.id, list);
  }
  for (const list of took.values()) list.reverse().sort((a, b) => sameInstant(b.submittedAt, a.submittedAt));
  const continues = (request: StoredRequestFacts | undefined) => request?.purpose === 'return_continuation';
  /** Causal context when a Run wrote a record, independent of the list of instructions its work displays. */
  const requestOf = (run: RunId, at?: string): string | undefined =>
    took.get(run)?.find(request => !continues(request) && (at === undefined || sameInstant(request.submittedAt, at) <= 0))?.id ?? instruction.get(run);
  return { family, requests, runs, creator, requestOf,
    instructions(run: RunId): StoredRequestFacts[] {
      return (took.get(run) ?? []).filter(request => !continues(request)).reverse();
    },
    /** For the Task's own owner: each thing a Run had been given by a time, and when — a request, or whatever was asked last when returns woke it. */
    givenTo(run: RunId, at?: string): { request: string | null; at: string }[] | undefined {
      const held = runs.get(run);
      if (!held || held.task !== id || held.role === 'worker') return undefined;
      return [...took.get(run) ?? []].filter(request => request.id !== held.requestId && (at === undefined || sameInstant(request.submittedAt, at) <= 0))
        .map(request => ({ request: continues(request) ? null : request.id, at: request.submittedAt }))
        .concat({ request: continues(requests.get(held.requestId)) ? null : held.requestId, at: held.created_at });
    },
    /** The Run that takes a request's work to its end. */
    carrier(request: string): RunId | undefined {
      const held = requests.get(request);
      return held && carrier(held)?.id;
    },
  };
}
export type TurnCauses = ReturnType<typeof turnCauses>;

function sameTurnRequests(before: readonly StoredRequestFacts[], after: readonly StoredRequestFacts[]) {
  return before === after || before.length === after.length && after.every((request, i) => {
    const old = before[i]!;
    return old === request || request.id === old.id && request.taskId === old.taskId && request.runId === old.runId &&
      request.placementId === old.placementId && request.submittedAt === old.submittedAt && request.purpose === old.purpose &&
      request.answersQuestion === old.answersQuestion &&
      (request.deliveryState === 'aborted') === (old.deliveryState === 'aborted') &&
      isDeepStrictEqual(request.author, old.author) && isDeepStrictEqual(request.reason, old.reason);
  });
}

export type TurnRunChanges = ReadonlyMap<string, { bundle: HistoryBundle; runs: ReadRunRecord[] }>;
/** The Runs that started, went on or ended since, when that is all that changed under a Task; null when anything that says which request was whose did. */
export function* turnRunChangeSteps(held: ReadonlyMap<string, HistoryBundle>, records: RecordsReader, id: string): Generator<void, TurnRunChanges | null> {
  const family = yield* turnFamilySteps(records, id);
  if (family.length !== held.size) return null;
  const changed = new Map<string, { bundle: HistoryBundle; runs: ReadRunRecord[] }>();
  for (const bundle of family) {
    const task = bundle.task.id, previous = held.get(task);
    if (bundle === previous) continue;
    if (!previous || previous.task !== bundle.task || !sameTurnRequests(previous.requests, bundle.requests) ||
      previous.placements !== bundle.placements || previous.returns !== bundle.returns ||
      !isDeepStrictEqual(previous.inputs.uncertain, bundle.inputs.uncertain) ||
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
