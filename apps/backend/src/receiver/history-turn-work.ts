import { createHash } from 'node:crypto';
import { RESULT_HEAD_LENGTH, type TurnFollow, type TurnHead, type TurnJob, type TurnNote, type TurnOutcome,
  type TurnSeat, type TurnSeatRole, type TurnVerdict, type TurnWork } from '@alpacawork/contract';
import { isRunEnded } from '@alpacawork/contract/run';
import { runUsageSource, sumUsage, type UsageTotal } from '@alpacawork/contract';
import { resultHeadOf } from './workspace-records.js';
import { concreteAim, reportWords, requestWords } from './history-turn-words.js';
import type { HistoryTurnRecords, TurnJobRecords, TurnRun } from './history-turn-records.js';
import type { RunTallyCache, Uses } from './history-turn-tallies.js';
import type { RunId } from '@alpacawork/contract';

const order: TurnSeatRole[] = ['user', 'coordinator', 'parent', 'owner', 'member', 'child', 'childMember'];
type Seat = { row: TurnSeat; placements: Set<string>; runs: TurnRun[] };
type Inputs = { work: TurnWork; jobs: Map<string, readonly TurnRun[]>; seats: Map<string, Seat> };
type Summary = { head: TurnHead; dependencies: ReadonlySet<string>; readiness: ReadonlyMap<RunId, boolean> };

const failed = (run: TurnRun) => run.state === 'failed' || run.state === 'cancelled';
const started = (run: TurnRun) => run.started_at ?? run.created_at;
const sentBack = (verdict: TurnVerdict | null) => verdict?.code === 'fix' || verdict?.code === 'redo';
const by = (kind: string): TurnVerdict['by'] =>
  kind === 'human' ? 'user' : kind === 'main' ? 'coordinator' : kind === 'placement' ? 'asker' : null;
const elapsed = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));
const latest = (a: string, b: string) => Date.parse(a) < Date.parse(b) ? b : a;
export const sumRuns = (runs: readonly TurnRun[]) => sumUsage(runs.map(runUsageSource), null);
export const tokenTotal = (total: UsageTotal) => total.tokens ? Object.values(total.tokens).reduce((sum, count) => sum + count, 0) : null;
export const runModel = (run: TurnRun | undefined) => run?.launch.values.model?.trim() || null;
export const runEffort = (run: TurnRun | undefined) => run?.launch.values.effort?.trim() || null;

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

function after(index: HistoryTurnRecords, decision: ReturnType<typeof recorded>, turn: string, dependencies?: Set<string>): TurnFollow | null {
  if (!decision || !sentBack(verdictOf(decision))) return null;
  const first = index.jobs.get(decision.entry.id);
  if (!first) return null;
  dependencies?.add(first.id);
  const initial = outcome(index, first);
  let last = initial, job: TurnJobRecords | undefined = first;
  const seen = new Set<string>();
  while (job && last.end === 'sentBack' && !seen.has(job.id)) {
    seen.add(job.id);
    const nextDecision = recorded(index, reportRun(index, job));
    job = nextDecision && index.jobs.get(nextDecision.entry.id);
    if (job && !seen.has(job.id)) {
      dependencies?.add(job.id);
      last = outcome(index, job);
    }
  }
  return { ...initial, job: first.turn === turn ? first.id : null, later: first.turn !== turn, last };
}

const duration = (run: TurnRun) => run.ended_at ?? run.started_at ?? run.created_at;
const emptyUses = () => ({ skills: [], mcp: [] });
const seatKey = (role: TurnSeatRole, task: string | null, model: string | null, effort: string | null) => JSON.stringify([role, task, model, effort]);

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
const digests = new WeakMap<TurnRun, string>();
function runDigest(run: TurnRun) {
  let value = digests.get(run);
  if (!value) {
    value = createHash('sha256').update(JSON.stringify([
      run.id, run.task, run.placementId, run.agent, runModel(run), runEffort(run), run.role, run.state, run.reason, run.supersededBy,
      run.started_at, run.ended_at, run.created_at, run.pids.agent !== null, run.usage?.run ?? null,
      run.newConversation, run.compactions, resultHeadOf(run.task === null ? undefined : run),
    ])).digest('base64url');
    digests.set(run, value);
  }
  return value;
}

const requestDigests = new WeakMap<NonNullable<TurnJobRecords['request']>, string>();
function requestDigest(request: TurnJobRecords['request']) {
  if (!request) return null;
  let value = requestDigests.get(request);
  if (!value) {
    value = createHash('sha256').update(JSON.stringify([
      request.id, request.submittedAt, request.body, request.placementId, request.author, request.reason,
    ])).digest('base64url');
    requestDigests.set(request, value);
  }
  return value;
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

/** Heads reserve the work rows and version their sources, without extracting text or reading tallies. */
export function turnSummary(index: HistoryTurnRecords, id: string, key: string): Summary | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const { boundary } = turn, dependencies = new Set<string>(), versionInputs: unknown[] = [];
  const readiness = new Map<RunId, boolean>(), reasons = new Set<TurnHead['reasons'][number]>();
  const seats = new Map<string, { role: TurnSeatRole; task: string }>();
  const mark = (value: unknown) => versionInputs.push(value);
  const addReason = (reason: TurnHead['reasons'][number] | null) => { if (reason) reasons.add(reason); };
  const addSeat = (role: TurnSeatRole, task: string, run?: TurnRun) => {
    const key = seatKey(role, task, runModel(run), runEffort(run));
    if (!seats.has(key)) {
      seats.set(key, { role, task });
      mark(index.bundles.get(task)?.task.meta.title ?? null);
    }
  };
  let live = false;
  const observe = (run: TurnRun) => {
    mark(runDigest(run));
    if (!isRunEnded(run.state)) live = true;
    else if (run.pids.agent !== null) {
      const ready = index.records.tallyReady?.(run.id) ?? false;
      readiness.set(run.id, ready);
      mark(ready);
    }
  };
  const decide = (run: TurnRun | undefined) => {
    const decision = recorded(index, run), verdict = verdictOf(decision);
    addReason(turnReason(verdict));
    if (verdict) mark([verdict, after(index, decision, key, dependencies)]);
  };
  mark([boundary.from, boundary.result?.at, boundary.result?.runId, boundary.lastWork, boundary.asks.map(event => [
    event.at, event.author?.kind, event.author?.kind === 'parent' ? index.records.bundle(event.author.taskId)?.task.meta.title ?? null : null,
  ])]);
  for (const run of turn.coordinator) observe(run);
  for (const job of turn.jobs) {
    dependencies.add(job.id);
    const request = job.request, report = reportRun(index, job), first = job.runs[0];
    const placement = placementOf(index, job);
    if (!first && !placement) continue;
    const role = laneOf(id, job, placement, report ?? first);
    addSeat(role, job.task, report ?? first);
    mark([requestDigest(request), placement?.profileKey ?? null, placement?.endedAt ?? null]);
    if (request?.reason?.placed) addReason(`placed:${request.reason.placed.code}`);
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
    if (reported) mark([reported.at, reported.title, !!reported.description]);
    if (role === 'owner') continue;
    const caller = jobCaller(index, job);
    if (caller.job) dependencies.add(caller.job.id);
    if (caller.run) {
      addSeat(workerRole(id, caller.run.task, caller.run.role === 'worker'), caller.run.task, caller.run);
      mark([caller.run.agent, runModel(caller.run), runEffort(caller.run)]);
    } else {
      const parent = placementTask(index, request);
      const role = parent && workerRole(id, parent, false);
      if (parent && role && index.bundles.has(parent)) { if (![...seats.values()].some(seat => seat.role === role && seat.task === parent)) addSeat(role, parent); }
      else if (parent) mark(index.records.bundle(parent)?.task.meta.title ?? null);
    }
  }
  for (const { task, log } of turn.notes) {
    const actingJob = log.runId ? index.jobOfRun.get(log.runId) : undefined;
    const acting = actingJob?.runs.find(run => run.id === log.runId);
    const role = workerRole(id, task, log.placementEffect === 'member');
    if (actingJob) dependencies.add(actingJob.id);
    if (acting) addSeat(workerRole(id, acting.task, acting.role === 'worker'), acting.task, acting);
    else if (![...seats.values()].some(seat => seat.role === role && seat.task === task)) addSeat(role, task);
    mark([log.id, log.at, log.reason, log.launchValues, log.placementEffect]);
    if (log.reason?.trigger) addReason(`trigger:${log.reason.trigger.code}`);
    if (log.reason?.placed) addReason(`placed:${log.reason.placed.code}`);
  }
  if (boundary.result?.runId) {
    const job = index.jobOfRun.get(boundary.result.runId);
    if (job) dependencies.add(job.id);
    decide(job?.runs.find(run => run.id === boundary.result!.runId));
  }
  const version = createHash('sha256').update(JSON.stringify(versionInputs)).digest('base64url');
  const head = { from: boundary.from, to: turn.to, seats: seats.size, version, live, reasons: [...reasons].sort() };
  return { head, dependencies, readiness };
}

/** Expand the rows of one requested turn, using the sources its head already versioned. */
export function turnInputs(index: HistoryTurnRecords, id: string, key: string, version: string): Inputs | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const seats = new Map<string, Seat>(), jobs: TurnJob[] = [], jobRuns = new Map<string, readonly TurnRun[]>();
  const notes: TurnNote[] = [], working: TurnWork['working'] = [];
  const { boundary } = turn;
  let last = latest(boundary.result?.at ?? boundary.from, boundary.lastWork ?? boundary.from);
  const mark = (at: string) => { last = latest(last, at); };
  const titleOf = (task: string) => index.bundles.get(task)?.task.meta.title ?? index.records.bundle(task)?.task.meta.title ?? null;
  const seat = (role: TurnSeatRole, task: string | null, run?: TurnRun, profile?: string): Seat => {
    const modelId = runModel(run), effort = runEffort(run), key = seatKey(role, task, modelId, effort);
    let value = seats.get(key);
    if (!value) {
      value = { row: { key, role, task, title: task ? titleOf(task) : null, agent: run?.agent ?? profile ?? null,
        modelId, effort, agents: 0, ms: 0, tokens: null, aim: role === 'child' && task ? titleOf(task) : null,
        ...emptyUses(), anew: 0, compacted: 0 }, runs: [], placements: new Set() };
      seats.set(key, value);
    }
    return value;
  };
  const roleOf = (task: string, member: boolean) => workerRole(id, task, member);
  /** Whose Run it was is not recorded (one still waits to start): the line of that Task's owner which the turn already has. */
  const ownerSeat = (task: string) => [...seats.values()].find(({ row }) => row.role === roleOf(task, false) && row.task === task) ?? seat(roleOf(task, false), task);
  const forRun = (run: TurnRun) => run.task === null ? seat('coordinator', null, run) : seat(roleOf(run.task, run.role === 'worker'), run.task, run);
  const coordinator = () => turn.coordinator[0] ? forRun(turn.coordinator[0]) : seat('coordinator', null);
  const bareAsker = (kind: string | undefined, parent?: string) => kind === 'human' ? seat('user', null)
    : kind === 'main' ? coordinator() : kind === 'parent' ? seat('parent', parent ?? null) : undefined;
  for (const event of boundary.asks) {
    mark(event.at);
    bareAsker(event.author?.kind, event.author?.kind === 'parent' ? event.author.taskId : undefined);
    if (event.kind === 'dialogue') coordinator();
  }
  for (const run of turn.coordinator) {
    const lane = forRun(run);
    lane.runs.push(run);
    lane.placements.add(run.conversationId);
    mark(duration(run));
    const changes = [
      ...(run.newConversation && run.started_at ? [{ at: run.started_at, change: { change: 'new' as const, ...run.newConversation } }] : []),
      ...(run.compactions ?? []).map(({ at, ...fill }) => ({ at, change: { change: 'compacted' as const, ...fill } })),
    ];
    for (const [i, change] of changes.entries()) {
      mark(change.at);
      if (change.change.change === 'new') lane.row.anew++; else lane.row.compacted++;
      notes.push({ kind: 'conversation', id: `${run.id}:conversation:${i}`, seat: lane.row.key, ...change });
    }
    // The coordinator's usage belongs to its execution, even when it sent several instructions.
    if (run.pids.agent !== null) {
      jobs.push({ id: run.id, at: started(run), seat: lane.row.key, asker: null, request: null, report: null, verdict: null, next: null,
        ...emptyUses(), conversation: [], placed: null });
      jobRuns.set(run.id, [run]);
    }
  }
  function usageJob(seat: string, runs: readonly TurnRun[]) {
    const first = runs.find(run => run.pids.agent !== null);
    if (!first) return;
    const id = `${first.id}:usage`;
    jobs.push({ id, at: started(first), seat, asker: null, request: null, report: null, verdict: null, next: null,
      ...emptyUses(), conversation: [], placed: null });
    jobRuns.set(id, runs);
  }
  for (const job of turn.jobs) {
    const request = job.request, report = reportRun(index, job), first = job.runs[0];
    const placement = placementOf(index, job);
    const role = laneOf(id, job, placement, report ?? first);
    if (!first && !placement) continue;
    const lane = seat(role, job.task, report ?? first, placement?.profileKey);
    if (request) mark(request.submittedAt);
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
      mark(duration(run));
      for (const { run: _run, at, ...change } of index.sources.get(run.task)?.changes.get(run.id) ?? []) {
        mark(at);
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
    if (own) {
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
    const head = report && (role === 'child' ? log?.title ?? null : resultHeadOf(report));
    const hasReply = report && (role === 'child' && log || report.ended_at && (role !== 'child' || failed(report)));
    if (log) mark(log.at);
    const how = request?.reason?.taken;
    const prior = how?.of ? subjectJob(index, how.of) : undefined;
    const earlier = prior ? reportRun(index, prior) : undefined;
    jobs.push({ id: job.id, seat: lane.row.key, asker: asker?.row.key ?? null,
      request: request && raw ? { id: request.id, at: request.submittedAt, ...raw,
        again: how && (how.code === 'fix' || how.code === 'redo') ? { at: earlier ? index.reportOf(earlier)?.at ?? earlier.ended_at : null } : null } : null,
      report: hasReply ? { run: report.id, at: log?.at ?? report.ended_at!, failed: failed(report),
        ...reportWords(head ?? '', head?.length === RESULT_HEAD_LENGTH || role === 'child' && !!log?.description) } : null,
      verdict, next: after(index, decision, key), ...emptyUses(), conversation, placed: placedValue,
    });
    jobRuns.set(job.id, runsOfSeat.get(lane.row.key) ?? []);
    for (const [key, runs] of runsOfSeat) if (key !== lane.row.key) usageJob(key, runs);
  }
  for (const seat of seats.values())
    if (seat.row.aim === null && (seat.row.role === 'member' || seat.row.role === 'childMember'))
      seat.row.aim = previousAim(index, seat.placements, seat.row.task!, boundary.from);
  for (const { task, log } of turn.notes) {
    const acting = log.runId ? index.jobOfRun.get(log.runId)?.runs.find(run => run.id === log.runId) : undefined;
    const member = log.placementEffect === 'member';
    const lane = acting ? forRun(acting) : [...seats.values()].find(value => value.row.role === roleOf(task, member) && value.row.task === task)
      ?? seat(roleOf(task, member), task);
    if (log.reason?.trigger) {
      const { code, fields, note } = log.reason.trigger;
      notes.push({ kind: 'trigger', id: log.id, at: log.at, seat: lane.row.key, code, fields, note: note ?? null });
    }
    if (log.reason?.placed) {
      const { code, note } = log.reason.placed;
      notes.push({ kind: 'placed', id: log.id, at: log.at, seat: lane.row.key, code, note: note ?? null,
        modelId: log.launchValues?.model ?? null, effort: log.launchValues?.effort ?? null });
    }
    mark(log.at);
  }
  const ownerResult = boundary.result?.runId;
  const ownJob = ownerResult ? index.jobOfRun.get(ownerResult) : undefined;
  const ownRun = ownJob?.runs.find(run => run.id === ownerResult);
  const decision = recorded(index, ownRun);
  const verdict = verdictOf(decision);
  const allRuns: TurnRun[] = [];
  for (const value of seats.values()) {
    const sum = sumRuns(value.runs);
    value.row.agents = value.placements.size;
    value.row.ms = sum.runMs;
    value.row.tokens = tokenTotal(sum);
    // The Coordinator's Run may have sent work to several Tasks: it is on its own line, and no turn's total.
    if (value.row.role !== 'coordinator') allRuns.push(...value.runs);
  }
  const seatRows = [...seats.values()].map(value => value.row).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.key.localeCompare(b.key));
  const payload = { ms: elapsed(boundary.from, last), toResult: boundary.result !== null && elapsed(boundary.result.at, last) === 0,
    tokens: tokenTotal(sumRuns(allRuns)), seats: seatRows, jobs: jobs.sort((a, b) => (a.report?.at ?? a.request?.at ?? a.at ?? '').localeCompare(b.report?.at ?? b.request?.at ?? b.at ?? '')),
    notes: notes.sort((a, b) => a.at.localeCompare(b.at)), working: working.sort((a, b) => a.from.localeCompare(b.from)), verdict, next: after(index, decision, key) };
  return { work: { ...payload, version }, jobs: jobRuns, seats };
}

export async function readTurnWork(inputs: Inputs, cache: RunTallyCache, records: HistoryTurnRecords['records']): Promise<TurnWork> {
  const runs = [...inputs.seats.values()].flatMap(seat => seat.runs);
  const uses = await cache.read(runs, records);
  const collect = (group: readonly TurnRun[]): Uses => cache.combine(group, uses);
  return { ...inputs.work,
    seats: inputs.work.seats.map(row => ({ ...row, ...collect(inputs.seats.get(row.key)!.runs) })),
    jobs: inputs.work.jobs.flatMap(job => {
      const usage = collect(inputs.jobs.get(job.id) ?? []);
      return job.at && !usage.skills.length && !usage.mcp.length ? [] : [{ ...job, ...usage }];
    }),
  };
}
