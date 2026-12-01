import { createHash } from 'node:crypto';
import { noteSpeaks, RESULT_HEAD_LENGTH, type TurnFollow, type TurnHead, type TurnJob, type TurnNote, type TurnOutcome,
  type TurnSeat, type TurnSeatRole, type TurnVerdict, type TurnWork } from '@alpacawork/contract';
import { isRunEnded, type TokenCounters } from '@alpacawork/contract/run';
import { runUsage, runUsageSource, sumRunUsage, type UsageTotal } from '@alpacawork/contract';
import { modelRun } from '../analysis/rules.js';
import { recordedModelName } from '../analysis/usage-axes.js';
import { runErrorCause } from '@alpacawork/contract/agent-diagnostics';
import { resultHeadOf } from './workspace-records.js';
import { concreteAim, reportWords, requestWords } from './history-turn-words.js';
import type { HistoryTurnRecords, TurnJobRecords, TurnRun } from './history-turn-records.js';
import type { RunTallyCache } from './history-turn-tallies.js';
import type { RunId } from '@alpacawork/contract';
import type { TaskLog } from '@alpacawork/raw';

const order: TurnSeatRole[] = ['user', 'coordinator', 'parent', 'owner', 'member', 'child', 'childMember'];
/** `here`: whose line it is, those who only asked from it included; `placements`: whose work it lists. */
type Seat = { row: TurnSeat; placements: Set<string>; here: Set<string>; runs: TurnRun[] };
type Inputs = { work: TurnWork; jobs: Map<string, readonly TurnRun[]>; seats: Map<string, Seat>; facts: ReturnType<typeof turnFacts> };
type Summary = { head: TurnHead; dependencies: ReadonlySet<string>; readiness: ReadonlyMap<RunId, boolean>;
  reportedModels: ReadonlyMap<RunId, string | undefined> };

const failed = (run: TurnRun) => run.state === 'failed' || run.state === 'cancelled';
const started = (run: TurnRun) => run.started_at ?? run.created_at;
const sentBack = (verdict: TurnVerdict | null) => verdict?.code === 'fix' || verdict?.code === 'redo';
const by = (kind: string): TurnVerdict['by'] =>
  kind === 'human' ? 'user' : kind === 'main' ? 'coordinator' : kind === 'placement' ? 'asker' : null;
const elapsed = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));
const latest = (a: string, b: string) => Date.parse(a) < Date.parse(b) ? b : a;
export const turnLaunch = (run: TurnRun) => runUsage(runUsageSource(run));
export const sumRuns = (runs: readonly TurnRun[]) => sumRunUsage(runs.map(turnLaunch), null);
const tokenSum = (tokens: TokenCounters) => Object.values(tokens).reduce((sum, count) => sum + count, 0);
export const tokenTotal = (total: Pick<UsageTotal, 'tokens'>) => total.tokens ? tokenSum(total.tokens) : null;
type Models = ReadonlyMap<string, string>;
export const noModels: Models = new Map();
export function turnIdentity(run: TurnRun, models: Models) {
  const choices = modelRun(run);
  return { name: recordedModelName(choices, models)?.trim() || null, effort: choices.effort?.trim() || null };
}

function reportRun(index: HistoryTurnRecords, job: TurnJobRecords) {
  const linked = job.request ? index.returned.get(job.id) : undefined;
  return (linked ? job.runs.find(run => run.id === linked) : undefined) ?? job.runs.at(-1);
}

function recorded(index: HistoryTurnRecords, run: TurnRun | undefined) {
  if (!run || failed(run)) return undefined;
  return index.verdicts.of({ id: run.id, request: run.requestId, supersededBy: run.supersededBy });
}

function verdictOf(decision: ReturnType<typeof recorded>): TurnVerdict | null {
  if (!decision) return null;
  const { taken, entry } = decision;
  return { code: taken.code, cause: taken.cause, aspects: taken.aspects, note: taken.note ?? null, at: entry.at, by: by(entry.actor.kind) };
}

function outcome(index: HistoryTurnRecords, job: TurnJobRecords): TurnOutcome {
  const run = reportRun(index, job);
  const released = placementOf(index, job)?.endedAt;
  if (run?.state === 'failed') return { end: 'failed', at: run.ended_at };
  if (released && (!run || !isRunEnded(run.state) || run.state === 'cancelled' && run.reason === 'scope_invalidated'))
    return { end: 'dropped', at: released };
  if (run && failed(run)) return { end: 'failed', at: run.ended_at };
  const verdict = verdictOf(recorded(index, run));
  if (verdict)
    return { end: sentBack(verdict) ? 'sentBack' : verdict.code === 'dropped' ? 'dropped' : 'adopted', at: verdict.at };
  const report = run && index.reportOf(run);
  if (report) return { end: 'reported', at: report.at };
  if (!run || !isRunEnded(run.state)) return { end: 'working', at: run?.started_at ?? job.request?.submittedAt ?? null };
  return { end: 'reported', at: run.ended_at };
}

/** The work that answers a request: its own, or the later request's whose Run took it in. */
function jobFor(index: HistoryTurnRecords, request: string) {
  const job = index.jobs.get(request);
  if (job?.runs.length) return job;
  const run = index.carrier(request);
  return (run ? index.jobOfRun.get(run) : undefined) ?? job;
}

function after(index: HistoryTurnRecords, decision: ReturnType<typeof recorded>, turn: string, dependencies?: Set<string>): TurnFollow | null {
  if (!decision || !sentBack(verdictOf(decision))) return null;
  const first = jobFor(index, decision.entry.id);
  if (!first) return null;
  dependencies?.add(first.id);
  const initial = outcome(index, first);
  let last = initial, job: TurnJobRecords | undefined = first;
  const seen = new Set<string>();
  while (job && last.end === 'sentBack' && !seen.has(job.id)) {
    seen.add(job.id);
    const nextDecision = recorded(index, reportRun(index, job));
    job = nextDecision && jobFor(index, nextDecision.entry.id);
    if (job && !seen.has(job.id)) {
      dependencies?.add(job.id);
      last = outcome(index, job);
    }
  }
  return { ...initial, job: first.turn === turn ? first.id : null, later: first.turn !== turn, last };
}

/** Why a Run failed, as History says it of a failed Run. */
function failureOf(index: HistoryTurnRecords, run: TurnRun): NonNullable<TurnJob['report']>['failure'] {
  if (!failed(run)) return null;
  const read = run.task === null ? undefined : index.bundles.get(run.task)?.runFiles?.get(run.id)?.errorCause;
  return { cause: runErrorCause(run.availability, read)?.cause ?? null, reason: run.reason ?? run.state };
}

const duration = (run: TurnRun) => run.ended_at ?? run.started_at ?? run.created_at;
const emptyUses = () => ({ skills: [], mcp: [] });
const seatKey = (role: TurnSeatRole, task: string | null, identity: ReturnType<typeof turnIdentity> | undefined, agent: string | undefined) =>
  JSON.stringify([role, task, agent ?? null, identity?.name ?? null, identity?.effort ?? null]);

const workerRole = (home: string, task: string, member: boolean): TurnSeatRole =>
  task === home ? member ? 'member' : 'owner' : member ? 'childMember' : 'child';
const placementOf = (index: HistoryTurnRecords, job: TurnJobRecords) =>
  job.request && index.bundles.get(job.task)?.placements.find(item => item.id === job.request!.placementId) || undefined;
const laneOf = (home: string, job: TurnJobRecords, placement: ReturnType<typeof placementOf>, representative?: TurnRun) =>
  workerRole(home, job.task, representative?.role === 'worker' || !representative && placement?.responsible === false);
const placementTask = (index: HistoryTurnRecords, request: TurnJobRecords['request']) =>
  request?.author.kind === 'placement'
    ? index.placements.get(request.author.placementId)?.taskId ?? index.records.placementOwner(request.author.placementId) : undefined;

function subjectJob(index: HistoryTurnRecords, subject: string) {
  return index.jobOfRun.get(index.returned.get(subject) ?? subject) ?? index.jobs.get(subject);
}

function jobCaller(index: HistoryTurnRecords, job: TurnJobRecords) {
  const id = job.runs[0]?.caller?.run, caller = id ? index.jobOfRun.get(id) : undefined;
  return { job: caller, run: caller?.runs.find(run => run.id === id) };
}

const turnReason = (verdict: TurnVerdict | null): TurnHead['reasons'][number] | null =>
  verdict?.cause && (sentBack(verdict) || verdict.code === 'dropped') ? `taken:${verdict.cause}` : null;
/** What of a Run a turn's work reads and a later record of it can change; the rest is fixed with its ID. */
const marks = new WeakMap<TurnRun, string>();
function runMark(run: TurnRun) {
  let mark = marks.get(run);
  if (mark === undefined) {
    const tokens = run.usage?.run;
    mark = [run.id, run.state, run.reason, run.supersededBy, run.started_at, run.ended_at, run.pids.agent !== null,
      tokens ? tokenSum(tokens) : '', run.compactions?.length ?? 0, resultHeadOf(run.task === null ? undefined : run) ?? ''].join('\u0001');
    marks.set(run, mark);
  }
  return mark;
}

function previousAim(index: HistoryTurnRecords, placements: ReadonlySet<string>, task: string, before: string) {
  const requests = index.bundles.get(task)?.requests ?? [];
  for (let i = requests.length - 1; i >= 0; i--) {
    const request = requests[i]!;
    if (request.submittedAt >= before || request.purpose === 'return_continuation' || !placements.has(request.placementId)) continue;
    const aim = concreteAim(requestWords(request.body).words);
    if (aim) return aim;
  }
  return null;
}

/** The turn's work, what somebody ran first: a request nobody ran (another's Run took it in, or it still waits) stands on a line already there. */
const ranFirst = (jobs: readonly TurnJobRecords[]) => [...jobs].sort((a, b) => Number(!a.runs.length) - Number(!b.runs.length));
const noteOf = ({ reason }: Pick<TaskLog, 'reason'>) =>
  !!reason && (!!reason.trigger && noteSpeaks({ kind: 'trigger', code: reason.trigger.code, note: reason.trigger.note ?? null }) ||
    !!reason.placed && noteSpeaks({ kind: 'placed', code: reason.placed.code, note: reason.placed.note ?? null }));

/** The facts shared by the compact analysis index and the expanded History rows. */
export function turnFacts(index: HistoryTurnRecords, id: string, turn: NonNullable<ReturnType<HistoryTurnRecords['turns']['get']>>) {
  const { boundary } = turn;
  let last = boundary.result?.at ?? boundary.from;
  const mark = (at: string) => { last = latest(last, at); };
  const reasons = new Set<TurnHead['reasons'][number]>();
  const addVerdict = (run: TurnRun | undefined) => {
    const reason = turnReason(verdictOf(recorded(index, run)));
    if (reason) reasons.add(reason);
  };
  const runs = turn.jobs.flatMap(job => job.runs);
  for (const ask of boundary.asks) mark(ask.at);
  for (const run of turn.coordinator) {
    mark(duration(run));
    for (const change of run.compactions ?? []) mark(change.at);
  }
  for (const job of turn.jobs) {
    const placement = placementOf(index, job), report = reportRun(index, job);
    if (!job.runs.length && !placement) continue;
    const role = laneOf(id, job, placement, report);
    if (job.request?.reason?.placed) reasons.add(`placed:${job.request.reason.placed.code}`);
    if (!job.runs.length && role === 'owner') continue;
    if (job.request) mark(job.request.submittedAt);
    for (const run of job.runs) {
      mark(duration(run));
      for (const change of index.sources.get(run.task)?.changes.get(run.id) ?? []) mark(change.at);
      if (run === report || role === 'owner') addVerdict(run);
    }
    const log = role !== 'owner' && report && index.reportOf(report);
    if (log) mark(log.at);
  }
  for (const { log } of turn.notes) {
    if (log.reason?.trigger) reasons.add(`trigger:${log.reason.trigger.code}`);
    if (log.reason?.placed) reasons.add(`placed:${log.reason.placed.code}`);
    if (noteOf(log)) mark(log.at);
  }
  const ownerResult = boundary.result?.runId;
  const ownRun = ownerResult ? index.jobOfRun.get(ownerResult)?.runs.find(run => run.id === ownerResult) : undefined;
  const decision = recorded(index, ownRun);
  addVerdict(ownRun);
  return { ms: elapsed(boundary.from, last), toResult: boundary.result !== null && elapsed(boundary.result.at, last) === 0,
    runs, decision, verdict: verdictOf(decision), reasons: [...reasons].sort() };
}

/** Heads reserve the work rows and version their sources, without extracting text or reading tallies. */
export function turnSummary(index: HistoryTurnRecords, id: string, key: string, generation: string, models = noModels): Summary | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const { boundary } = turn, dependencies = new Set<string>(), versionInputs: unknown[] = [];
  const readiness = new Map<RunId, boolean>();
  const reportedModels = new Map<RunId, string | undefined>();
  const seats = new Map<string, { role: TurnSeatRole; task: string; placements: Set<string> }>();
  const mark = (value: unknown) => versionInputs.push(value);
  const identify = (run: TurnRun) => {
    const identity = turnIdentity(run, models);
    if (!reportedModels.has(run.id)) {
      reportedModels.set(run.id, models.get(run.id));
      mark([run.id, identity]);
    }
    return identity;
  };
  const addSeat = (role: TurnSeatRole, task: string, run?: TurnRun, placement = run && run.task !== null ? run.placementId : undefined, profile?: string) => {
    const key = seatKey(role, task, run && identify(run), run?.agent ?? profile);
    if (!seats.has(key)) {
      seats.set(key, { role, task, placements: new Set() });
      mark(index.bundles.get(task)?.task.meta.title ?? null);
    }
    if (placement) seats.get(key)!.placements.add(placement);
  };
  const seated = (role: TurnSeatRole, task: string) => [...seats.values()].filter(seat => seat.role === role && seat.task === task);
  let live = false;
  const observe = (run: TurnRun) => {
    mark(runMark(run));
    identify(run);
    if (!isRunEnded(run.state)) live = true;
    else if (run.pids.agent !== null) {
      const ready = index.records.tallyReady?.(run.id) ?? false;
      readiness.set(run.id, ready);
      mark(ready);
    }
  };
  const decide = (run: TurnRun | undefined) => {
    const decision = recorded(index, run), verdict = verdictOf(decision);
    if (verdict) mark([verdict, after(index, decision, key, dependencies)]);
  };
  // A server started again may have read more of what a Run used than one that held the same records.
  mark([generation, boundary.from, boundary.result?.at, boundary.result?.runId, boundary.asks.map(event => [
    event.id, event.at, event.author?.kind, event.author?.kind === 'parent' ? index.records.bundle(event.author.taskId)?.task.meta.title ?? null : null,
  ])]);
  for (const run of turn.coordinator) observe(run);
  for (const job of ranFirst(turn.jobs)) {
    dependencies.add(job.id);
    const request = job.request, report = reportRun(index, job), first = job.runs[0];
    const placement = placementOf(index, job);
    if (!first && !placement) continue;
    const role = laneOf(id, job, placement, report ?? first);
    const placed = request?.reason?.placed;
    if (!first && role === 'owner') {
      if (placed) {
        mark([request.id, placed]);
        if (noteSpeaks({ kind: 'placed', code: placed.code, note: placed.note ?? null }) && !seated(role, job.task).length) addSeat(role, job.task, undefined, placement?.id, placement?.profileKey);
      }
      continue;
    }
    if (first || !seated(role, job.task).some(seat => seat.placements.has(placement!.id))) addSeat(role, job.task, report ?? first, placement?.id, placement?.profileKey);
    mark([request?.id ?? null, placement?.profileKey ?? null, placement?.endedAt ?? null]);
    if (request?.reason?.taken?.of) {
      const prior = subjectJob(index, request.reason.taken.of), run = prior && reportRun(index, prior);
      if (prior) dependencies.add(prior.id);
      if (run) mark(index.reportOf(run)?.at ?? run.ended_at);
    }
    for (const run of job.runs) {
      observe(run);
      if (run === report || (id === job.task && role === 'owner')) decide(run);
      const conversation = index.sources.get(run.task)?.changes.get(run.id);
      if (conversation?.length) mark(conversation);
      addSeat(workerRole(id, run.task, run.role === 'worker'), run.task, run);
    }
    const reported = report ? index.reportOf(report) : undefined;
    mark([report?.id ?? null, reported ? [reported.at, reported.title, !!reported.description] : null, report && failureOf(index, report)]);
    if (role === 'owner') continue;
    const caller = jobCaller(index, job);
    if (caller.job) dependencies.add(caller.job.id);
    if (caller.run) {
      addSeat(workerRole(id, caller.run.task, caller.run.role === 'worker'), caller.run.task, caller.run);
    } else {
      const parent = placementTask(index, request);
      const role = parent && workerRole(id, parent, false);
      if (parent && role && index.bundles.has(parent)) { if (!seated(role, parent).length) addSeat(role, parent); }
      else if (parent) mark(index.records.bundle(parent)?.task.meta.title ?? null);
    }
  }
  for (const { task, log } of turn.notes) {
    const actingJob = log.runId ? index.jobOfRun.get(log.runId) : undefined;
    const acting = actingJob?.runs.find(run => run.id === log.runId);
    const role = workerRole(id, task, log.placementEffect === 'member');
    if (actingJob) dependencies.add(actingJob.id);
    // Even a quiet note looks up its actor's seat, which can be shared with a different turn.
    if (acting) identify(acting);
    // A reason that says nothing of its own adds no line for somebody who did nothing here.
    if (noteOf(log)) {
      if (acting) addSeat(workerRole(id, acting.task, acting.role === 'worker'), acting.task, acting);
      else if (!seated(role, task).length) addSeat(role, task);
    }
    mark([log.id, log.at, log.reason, log.launchValues, log.placementEffect]);
  }
  if (boundary.result?.runId) {
    const job = index.jobOfRun.get(boundary.result.runId);
    if (job) dependencies.add(job.id);
    decide(job?.runs.find(run => run.id === boundary.result!.runId));
  }
  const version = createHash('sha256').update(JSON.stringify(versionInputs)).digest('base64url');
  const head = { from: boundary.from, to: turn.to, seats: seats.size, version, live, reasons: turnFacts(index, id, turn).reasons };
  return { head, dependencies, readiness, reportedModels };
}

/** Expand the rows of one requested turn, using the sources its head already versioned. */
export function turnInputs(index: HistoryTurnRecords, id: string, key: string, version: string, models = noModels, screen = true): Inputs | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const seats = new Map<string, Seat>(), jobs: TurnJob[] = [], jobRuns = new Map<string, readonly TurnRun[]>();
  const notes: TurnNote[] = [], working: TurnWork['working'] = [];
  const { boundary } = turn;
  const facts = turnFacts(index, id, turn);
  const titleOf = (task: string) => index.bundles.get(task)?.task.meta.title ?? index.records.bundle(task)?.task.meta.title ?? null;
  const seat = (role: TurnSeatRole, task: string | null, run?: TurnRun, profile?: string): Seat => {
    const identity = run && turnIdentity(run, models), modelId = identity?.name ?? null, effort = identity?.effort ?? null;
    const key = seatKey(role, task, identity, run?.agent ?? profile);
    let value = seats.get(key);
    if (!value) {
      value = { row: { key, role, task, title: task ? titleOf(task) : null, agent: run?.agent ?? profile ?? null,
        modelId, effort, agents: 0, ms: 0, tokens: null, aim: role === 'child' && task ? titleOf(task) : null,
        ...emptyUses(), anew: 0, compacted: 0 }, runs: [], placements: new Set(), here: new Set() };
      seats.set(key, value);
    }
    if (run && run.task !== null) value.here.add(run.placementId);
    return value;
  };
  const roleOf = (task: string, member: boolean) => workerRole(id, task, member);
  /** A line the turn already has, of that placement where one is named. */
  const laneAt = (role: TurnSeatRole, task: string, placement?: string): Seat | undefined =>
    [...seats.values()].find(({ row, placements, here }) => row.role === role && row.task === task && (!placement || placements.has(placement) || here.has(placement)));
  /** Whose Run it was is not recorded (one still waits to start): the line of that Task's owner which the turn already has. */
  const ownerSeat = (task: string) => laneAt(roleOf(task, false), task) ?? seat(roleOf(task, false), task);
  const forRun = (run: TurnRun) => run.task === null ? seat('coordinator', null, run) : seat(roleOf(run.task, run.role === 'worker'), run.task, run);
  const coordinator = () => turn.coordinator[0] ? forRun(turn.coordinator[0]) : seat('coordinator', null);
  const bareAsker = (kind: string | undefined, parent?: string) => kind === 'human' ? seat('user', null)
    : kind === 'main' ? coordinator() : kind === 'parent' ? seat('parent', parent ?? null) : undefined;
  for (const event of boundary.asks) {
    bareAsker(event.author?.kind, event.author?.kind === 'parent' ? event.author.taskId : undefined);
    if (event.kind === 'dialogue') coordinator();
  }
  for (const run of turn.coordinator) {
    const lane = forRun(run);
    lane.runs.push(run);
    lane.placements.add(run.conversationId);
    const changes = [
      ...(run.newConversation && run.started_at ? [{ at: run.started_at, change: { change: 'new' as const, ...run.newConversation } }] : []),
      ...(run.compactions ?? []).map(({ at, ...fill }) => ({ at, change: { change: 'compacted' as const, ...fill } })),
    ];
    for (const [i, change] of changes.entries()) {
      if (change.change.change === 'new') lane.row.anew++; else lane.row.compacted++;
      notes.push({ kind: 'conversation', id: `${run.id}:conversation:${i}`, seat: lane.row.key, ...change });
    }
    // The coordinator's usage belongs to its execution, even when it sent several instructions.
    if (run.pids.agent !== null) {
      jobs.push({ id: run.id, at: started(run), seat: lane.row.key, asker: null, request: null, report: null, verdict: null, next: null, runs: [run.id],
        ...emptyUses(), conversation: [], placed: null });
      jobRuns.set(run.id, [run]);
    }
  }
  function usageJob(seat: string, runs: readonly TurnRun[]) {
    const first = runs.find(run => run.pids.agent !== null);
    if (!first) return;
    const id = `${first.id}:usage`;
    jobs.push({ id, at: started(first), seat, asker: null, request: null, report: null, verdict: null, next: null, runs: runs.map(run => run.id),
      ...emptyUses(), conversation: [], placed: null });
    jobRuns.set(id, runs);
  }
  for (const job of ranFirst(turn.jobs)) {
    const request = job.request, report = reportRun(index, job), first = job.runs[0];
    const placement = placementOf(index, job);
    const role = laneOf(id, job, placement, report ?? first);
    if (!first && role === 'owner' && placement) {
      const placed = request?.reason?.placed, value = placed && { kind: 'placed' as const, code: placed.code, note: placed.note ?? null };
      const held = value && (laneAt(role, job.task) ?? (noteSpeaks(value) ? seat(role, job.task, undefined, placement.profileKey) : undefined));
      if (held) notes.push({ ...value, id: `${request!.id}:placed`, at: request!.submittedAt, seat: held.row.key, modelId: held.row.modelId, effort: held.row.effort });
    }
    if (!first && (!placement || screen && role === 'owner')) continue;
    const lane = (first ? undefined : laneAt(role, job.task, request?.placementId)) ?? seat(role, job.task, report ?? first, placement?.profileKey);
    const own = job.task === id && role === 'owner';
    const raw = request && requestWords(request.body);
    if ((role === 'member' || role === 'childMember') && raw && !lane.row.aim) lane.row.aim = concreteAim(raw.words);
    if (request) lane.placements.add(request.placementId);
    const conversation: TurnJob['conversation'] = [];
    const runsOfSeat = new Map<string, TurnRun[]>();
    for (const run of job.runs) {
      const running = forRun(run);
      running.runs.push(run);
      const values = runsOfSeat.get(running.row.key) ?? [];
      values.push(run);
      runsOfSeat.set(running.row.key, values);
      running.placements.add(run.placementId);
      for (const { run: _run, at, ...change } of index.sources.get(run.task)?.changes.get(run.id) ?? []) {
        if (change.change === 'new') running.row.anew++; else running.row.compacted++;
        if (own) notes.push({ kind: 'conversation', id: `${run.id}:conversation:${at}`, at, seat: running.row.key, change });
        else conversation.push({ at, change });
      }
      if (own && run.started_at && run.pids.agent !== null) {
        const verdict = verdictOf(recorded(index, run));
        working.push({ seat: running.row.key, from: run.started_at, to: run.ended_at, back: sentBack(verdict) || verdict?.code === 'dropped' });
      }
    }
    const decision = recorded(index, report), verdict = verdictOf(decision);
    const placed = request?.reason?.placed;
    const placedValue = placed ? { code: placed.code, note: placed.note ?? null } : null;
    if (own && screen) {
      if (placedValue && request) notes.push({ kind: 'placed', id: `${request.id}:placed`, at: request.submittedAt, seat: lane.row.key,
        ...placedValue, modelId: lane.row.modelId, effort: lane.row.effort });
      // The task's own reply and request are already present as History events.
      for (const [key, runs] of runsOfSeat) usageJob(key, runs);
      continue;
    }
    const author = request?.author;
    const { run: caller } = jobCaller(index, job);
    const parent = placementTask(index, request);
    const asker = author?.kind === 'placement' ? caller ? forRun(caller)
      : parent && index.bundles.has(parent) ? ownerSeat(parent) : seat('parent', parent ?? null) : bareAsker(author?.kind);
    const log = report ? index.reportOf(report) : undefined;
    const logReport = role === 'child' || !screen && own;
    const head = report && (logReport ? log?.title ?? (screen ? null : resultHeadOf(report)) : resultHeadOf(report));
    const hasReply = report && (logReport && log || report.ended_at && (role !== 'child' || failed(report)));
    const how = request?.reason?.taken;
    const prior = how?.of ? subjectJob(index, how.of) : undefined;
    const earlier = prior ? reportRun(index, prior) : undefined;
    jobs.push({ id: job.id, seat: lane.row.key, asker: asker?.row.key ?? null,
      request: request && raw ? { id: request.id, at: request.submittedAt, ...raw,
        again: how && (how.code === 'fix' || how.code === 'redo') ? { at: earlier ? index.reportOf(earlier)?.at ?? earlier.ended_at : null } : null } : null,
      report: hasReply ? { run: report.id, at: log?.at ?? report.ended_at!, failure: failureOf(index, report),
        ...reportWords(head ?? '', head?.length === RESULT_HEAD_LENGTH || logReport && !!log?.description) } : null,
      verdict, next: after(index, decision, key), runs: job.runs.map(run => run.id), ...emptyUses(), conversation, placed: placedValue,
    });
    jobRuns.set(job.id, screen ? runsOfSeat.get(lane.row.key) ?? [] : job.runs);
    if (screen) for (const [key, runs] of runsOfSeat) if (key !== lane.row.key) usageJob(key, runs);
  }
  for (const seat of seats.values())
    if (seat.row.aim === null && (seat.row.role === 'member' || seat.row.role === 'childMember'))
      seat.row.aim = previousAim(index, seat.placements, seat.row.task!, boundary.from);
  for (const { task, log } of turn.notes) {
    const acting = log.runId ? index.jobOfRun.get(log.runId)?.runs.find(run => run.id === log.runId) : undefined;
    const member = log.placementEffect === 'member';
    const held = acting ? seats.get(seatKey(roleOf(acting.task, acting.role === 'worker'), acting.task, turnIdentity(acting, models), acting.agent)) : laneAt(roleOf(task, member), task);
    const says = noteOf(log);
    if (!held && !says) continue;
    const lane = held ?? (acting ? forRun(acting) : seat(roleOf(task, member), task));
    if (log.reason?.trigger) {
      const { code, fields, note } = log.reason.trigger;
      notes.push({ kind: 'trigger', id: log.id, at: log.at, seat: lane.row.key, code, fields, note: note ?? null });
    }
    if (log.reason?.placed) {
      const { code, note } = log.reason.placed;
      notes.push({ kind: 'placed', id: log.id, at: log.at, seat: lane.row.key, code, note: note ?? null,
        modelId: log.launchValues?.model ?? null, effort: log.launchValues?.effort ?? null });
    }
  }
  for (const value of seats.values()) {
    const sum = sumRuns(value.runs);
    value.row.agents = value.placements.size;
    value.row.ms = sum.runMs;
    value.row.tokens = tokenTotal(sum);
  }
  const seatRows = [...seats.values()].map(value => value.row).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.key.localeCompare(b.key));
  const payload = { ms: facts.ms, toResult: facts.toResult,
    tokens: tokenTotal(sumRuns(facts.runs)), seats: seatRows, jobs: jobs.sort((a, b) => (a.report?.at ?? a.request?.at ?? a.at ?? '').localeCompare(b.report?.at ?? b.request?.at ?? b.at ?? '')),
    notes: notes.sort((a, b) => a.at.localeCompare(b.at)), working: working.sort((a, b) => a.from.localeCompare(b.from)), verdict: facts.verdict, next: after(index, facts.decision, key) };
  return { work: { ...payload, version }, jobs: jobRuns, seats, facts };
}

export async function readTurnUses(inputs: Inputs, cache: RunTallyCache, records: HistoryTurnRecords['records'], screen: boolean) {
  const runs = [...inputs.seats.values()].flatMap(seat => seat.runs);
  const uses = await cache.read(runs, records);
  return {
    seat: (key: string) => cache.combine(inputs.seats.get(key)!.runs, uses, screen),
    job: (id: string) => cache.combine(inputs.jobs.get(id) ?? [], uses, screen),
  };
}

export async function readTurnWork(inputs: Inputs, cache: RunTallyCache, records: HistoryTurnRecords['records']): Promise<TurnWork> {
  const uses = await readTurnUses(inputs, cache, records, true);
  const names = ({ skills, mcp }: ReturnType<typeof uses.seat>) => ({ skills: skills.map(skill => skill.name), mcp });
  return { ...inputs.work,
    seats: inputs.work.seats.map(row => ({ ...row, ...names(uses.seat(row.key)) })),
    jobs: inputs.work.jobs.flatMap(job => {
      const usage = names(uses.job(job.id));
      return job.at && !usage.skills.length && !usage.mcp.length ? [] : [{ ...job, ...usage }];
    }),
  };
}
