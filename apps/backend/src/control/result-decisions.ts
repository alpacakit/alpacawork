import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { currentReview, hasRequesterSeat, isReviewMark } from '@alpacawork/contract';
import { ANSWER_DECISIONS, ANSWER_DECISION_GUIDE } from '@alpacawork/contract/inputs';
import { compareRunIds, runIdOf, runNumber } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { DECISION_CODES, REQUEST_DECISIONS, resultDecisionSchema, settlesResult, speaksForUser, TAKEN, takenReasonSchema, type ControlTask, type ResultDecision,
  type TakenReason, type TaskActor, type TaskLog } from '@alpacawork/raw';
import { asksToAccept, canJudgeAnswer, hasOpenUserQuestion, type AskedLog } from '@alpacawork/raw/questions';
import { awaitsClosure, closableBy, closedBy, closureOf, requesterSeat, returnFacts, returnIdOf, taskFactsOf } from './return-rules.js';
import type { ControlTx } from './task-transition.js';

export type DecisionOptions = { decision?: typeof REQUEST_DECISIONS[number]; cause?: NonNullable<TakenReason['cause']>;
  aspects?: TakenReason['aspects']; note?: string; result?: string };
export type AnswerDecisionOptions = Omit<DecisionOptions, 'decision'> & { decision?: typeof ANSWER_DECISIONS[number] };
type Subject = { subjectRequest: string | null; subjectRun: string | null; subjectLog: string | null; question: string | null };
type DecisionContext = { task: ControlTask; source: string; at: string; actor: TaskActor; actorRun?: string | null };
type DecisionInput =
  | { origin: 'request' | 'release' | 'stop' | 'standalone'; options: DecisionOptions; worker?: string }
  | { origin: 'answer'; options: AnswerDecisionOptions; asked: AskedLog }
  | { origin: 'review'; report: TaskLog }
  /** A parent's completion adopting a child's result, with the Requests it holds that the result closed (heldRequests). */
  | { origin: 'own_done'; report: TaskLog; held: readonly string[] };

const clean = (value: unknown) => value == null ? null : String(value);
const storedRun = (id: string | null) => id === null ? null : runNumber(id);
const rowDecision = (row: Record<string, unknown>) => resultDecisionSchema.parse({
  id: row.id, task: row.task_id, source: row.source_id, at: row.at, origin: row.origin, actor: row.actor_kind,
  actorTask: clean(row.actor_task_id), actorPlacement: clean(row.actor_placement_id), actorRun: runIdOf(row.actor_run_id),
  actorContext: row.actor_context == null ? null : JSON.parse(String(row.actor_context)),
  subjectRequest: clean(row.subject_request_id), subjectRun: runIdOf(row.subject_run_id), subjectLog: clean(row.subject_log_id),
  question: clean(row.question_id),
  taken: { code: row.code, cause: clean(row.cause), aspects: JSON.parse(String(row.aspects)),
    ...(row.note == null ? {} : { note: row.note }) },
});

export function sourceDecision(db: DatabaseSync, id: string, task: string): ResultDecision | undefined {
  const row = db.prepare('SELECT * FROM result_decisions WHERE source_id=? AND task_id=?').get(id, task);
  return row && rowDecision(row);
}

/** Decisions are projected on the operation log, or on the child report for a parent's completion. */
export function projectDecisions(db: DatabaseSync, logs: Map<string, TaskLog[]>): Map<string, TaskLog[]> {
  const grouped = new Map<string, Map<string, ResultDecision[]>>();
  for (const row of db.prepare(`SELECT d.*,t.id AS task_uuid FROM tasks t JOIN result_decisions d ON d.task_id=t.external_id
    WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY d.at,d.rowid`).all(JSON.stringify([...logs.keys()]))) {
    const decision = rowDecision(row);
    const anchor = decision.origin === 'own_done' || decision.origin === 'standalone' ? decision.subjectLog ?? decision.subjectRequest : decision.source;
    if (anchor === null) continue;
    const id = String(row.task_uuid), byAnchor = grouped.get(id) ?? new Map<string, ResultDecision[]>();
    const entries = byAnchor.get(anchor) ?? [];
    entries.push(decision);
    byAnchor.set(anchor, entries);
    grouped.set(id, byAnchor);
  }
  for (const [id, byAnchor] of grouped) logs.set(id, logs.get(id)!.map(entry => {
    const decisions = byAnchor.get(entry.id);
    return decisions ? { ...entry, decisions } : entry;
  }));
  return logs;
}

export const decisionAt = (entry: TaskLog) => entry.decisions?.find(decision => decision.source === entry.id);
export const decisionsOf = (log: readonly TaskLog[]) => log.flatMap(entry => entry.decisions ?? []);

/** The Task owns its result. Changing or releasing any placement leaves the report it already made intact. */
export function latestResult(log: readonly TaskLog[]): TaskLog | undefined {
  for (let index = log.length - 1; index >= 0; index--) {
    const entry = log[index]!;
    if (entry.kind === 'moved' || entry.startsEstimateRound ||
        entry.toState === 'doing' && (entry.kind === 'linked' || entry.stage?.action === 'report_doing')) return undefined;
    if (isReviewMark(entry) || entry.kind === 'reported' && entry.toState === 'done' &&
        (entry.stage?.action === 'report_done' || entry.stage === undefined)) return entry;
  }
  return undefined;
}

export function subjectOf(tx: ControlTx, report: TaskLog, question: string | null = null): Subject {
  const subjectRun = report.runId ?? null;
  return { subjectLog: report.id, subjectRun, subjectRequest: subjectRun === null ? null : tx.runs.get(subjectRun)?.requestId ?? null, question };
}

/** Members return Runs rather than report a Task. Keep their outcome and requesting-seat rules. */
function workerResult(tx: ControlTx, { task, actor }: DecisionContext, placement: string, seat: string | null) {
  const history = tx.runs.conversationRuns(placement).sort((a, b) => compareRunIds(b, a));
  const facts = returnFacts([taskFactsOf(task.meta, true)], history);
  for (const run of history) {
    const request = tx.runs.getRequest(run.requestId);
    if (!request || !awaitsClosure(request)) continue;
    const caller = run.caller === null ? null : tx.runs.get(run.caller.run);
    if (actor.kind === 'placement' ? request.author.kind !== 'placement' || caller?.task !== seat : request.author.kind === 'placement') continue;
    const returned = tx.runs.getReturn(returnIdOf({ requestId: request.id }));
    const closure = returned ?? closureOf(request, facts);
    const result = closure && ('boundaryRunId' in closure ? closure.boundaryRunId : closure.runId);
    const reporter = result ? tx.runs.get(result) ?? run : run;
    return closure && { subject: { subjectLog: null, subjectRun: reporter.id, subjectRequest: reporter.requestId, question: null },
      returned: closure.outcome === 'succeeded' || closure.outcome === 'needs_review' };
  }
}

function previousResult(tx: ControlTx, context: DecisionContext, input: Extract<DecisionInput, { origin: 'request' | 'release' | 'stop' | 'standalone' }>, seat: string | null) {
  const { task, actor } = context;
  if (input.worker) return workerResult(tx, context, input.worker, seat);
  const report = latestResult(task.meta.log);
  if (!report) return undefined;
  const subject = subjectOf(tx, report);
  // A seat judges a result that closed a Request it holds; the parent may also judge any other result of its child.
  const held = heldBy(tx, task, report, seat);
  const foreign = actor.kind === 'placement' && seat !== task.meta.parentId && !held.length;
  // A user's review can receive an ordinary instruction without a verdict on its submission.
  const reviewing = input.origin === 'request' && speaksForUser(actor) && currentReview(task.meta) === report;
  const returned = actor.kind === 'placement' ? held.length > 0 : !reviewing && userAwaits(tx, task.id, subject.subjectRun);
  return { subject, returned, foreign, held };
}

/** Whether the instruction the result answers came from a person and still awaits it: a return continuation leads back to it. */
function userAwaits(tx: ControlTx, taskId: string, subjectRun: string | null): boolean {
  let requesting = subjectRun === null ? null : tx.runs.get(subjectRun);
  while (requesting?.caller && tx.runs.get(requesting.caller.run)?.task === taskId &&
      tx.runs.getRequest(requesting.requestId)?.purpose === 'return_continuation')
    requesting = tx.runs.get(requesting.caller.run);
  const request = requesting && tx.runs.getRequest(requesting.requestId);
  return !!request && awaitsClosure(request) && request.author.kind !== 'placement';
}

/**
 * Per Task, the instructions its record closed (closedBy) that `seat` holds now: those it sent, and as a lender those a
 * loan it gave carried once that loan ended. Only an agent's seat holds any; a Request a person sent closes into none. It
 * reads the Requests the records may have closed (closableBy) and their Runs once for every result, not the histories.
 */
function heldRequests(tx: ControlTx, results: readonly { task: ControlTask; report: TaskLog }[], seat: string | null): Map<string, string[]> {
  if (seat === null) return new Map();
  const closable = results.map(({ task, report }) => closableBy(task.meta.log, report.id));
  const read = tx.runs.getRequests(closable.flat());
  const candidates = closable.map(ids => ids.flatMap(id => { const request = read.get(id); return request && hasRequesterSeat(request) ? [request] : []; }));
  const carried = tx.runs.getMany(candidates.flat().flatMap(request => request.runId ?? []));
  const callers = tx.runs.getMany([...carried.values()].flatMap(run => run.caller?.run ?? []));
  const facts = returnFacts(results.map(({ task }) => taskFactsOf(task.meta, true)), [...carried.values(), ...callers.values()]);
  return new Map(results.map(({ task, report }, index) => [task.id, closedBy(task.id, report.id, candidates[index]!, facts)
    .filter(request => requesterSeat(request, facts) === seat).map(request => request.id)]));
}

const heldBy = (tx: ControlTx, task: ControlTask, report: TaskLog, seat: string | null) =>
  heldRequests(tx, [{ task, report }], seat).get(task.id) ?? [];

const settlingCodes = DECISION_CODES.filter(settlesResult);

/** Whether `seat` (null for the user and the coordinator) gave the subject a settling verdict. */
function alreadyDecided(db: DatabaseSync, task: string, subject: Subject, actor?: ResultDecision['actor'], seat?: string | null): boolean {
  return db.prepare(`SELECT 1 FROM result_decisions WHERE task_id=? AND code IN (${settlingCodes.map(() => '?').join(',')})
    AND (subject_log_id=? OR (subject_log_id IS NULL AND (? IS NOT NULL AND subject_run_id=? OR subject_run_id IS NULL AND subject_request_id=?)))
    AND (? IS NULL OR origin <> 'answer' AND (CASE WHEN actor_kind='agent' THEN actor_task_id IS ? ELSE ? IS NULL END)) LIMIT 1`)
    .get(task, ...settlingCodes, subject.subjectLog, storedRun(subject.subjectRun), storedRun(subject.subjectRun), subject.subjectRequest, actor ?? null, seat ?? null, seat ?? null) !== undefined;
}

/**
 * What a settling verdict on `subject` would judge now. A seat holding Requests the result closed judges each of them
 * once (result_decision_requests); any other seat judges the result itself once (alreadyDecided).
 */
function verdictScope(db: DatabaseSync, task: string, subject: Subject, held: readonly string[], actor?: ResultDecision['actor'], seat?: string | null) {
  if (!held.length) return { judging: [] as string[], decided: alreadyDecided(db, task, subject, actor, seat) };
  const judging = db.prepare(`SELECT value FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM result_decision_requests WHERE request_id=value)`)
    .all(JSON.stringify(held)).map(row => String(row.value));
  return { judging, decided: !judging.length };
}

function answerSubject(tx: ControlTx, actor: TaskActor, asked: AskedLog, code: AnswerDecisionOptions['decision']) {
  if (canJudgeAnswer(asked.runId, asked.decide)) {
    if (code === undefined && actor.kind !== 'human') {
      const choices = ANSWER_DECISIONS.join('|');
      throw new Problem(PROBLEM_CODE.invalidInput, `Choose --decision ${choices}. ${ANSWER_DECISION_GUIDE}`,
        { question: asked.id }, { reason: { kind: 'answer_decision_required', choices } });
    }
  } else if (code !== undefined) {
    if (!asksToAccept(asked.decide))
      throw new Problem(PROBLEM_CODE.invalidInput, '--decision requires an answer to a question asking whether to accept a result',
        { question: asked.id }, { reason: { kind: 'answer_decision_needs_accept_question' } });
    if (code !== 'later')
      throw new Problem(PROBLEM_CODE.invalidInput, 'This question has no Run whose result can be judged. Send the answer without a verdict.',
        { question: asked.id }, { reason: { kind: 'answer_decision_needs_run' } });
  }
  return code === undefined ? undefined : { ...subjectOf(tx, asked, asked.id), subjectLog: null };
}

/** The sole writer of a decision, in the transaction of its originating operation. */
export function recordResultDecision(tx: ControlTx, context: DecisionContext, input: DecisionInput): ResultDecision | undefined {
  const { task, source, at, actor, actorRun } = context;
  const db = tx.store.connection;
  const kind = actor.kind === 'human' ? 'user' : actor.kind === 'main' ? 'coordinator' : 'agent';
  const acting = actorRun ? tx.runs.get(actorRun) : null;
  const seat = kind === 'agent' ? acting?.task ?? null : null;
  const origin = input.origin;
  let judging: string[] = [], subject: Subject | undefined, options: Omit<DecisionOptions, 'decision'> & { decision?: TakenReason['code'] };
  switch (origin) {
    case 'review': case 'own_done': {
      subject = subjectOf(tx, input.report);
      options = { decision: 'adopted' };
      const held = origin === 'own_done' ? input.held : heldBy(tx, task, input.report, seat);
      const scope = verdictScope(db, task.id, subject, held, origin === 'review' ? kind : undefined, seat);
      judging = scope.judging;
      if (scope.decided) {
        if (origin === 'review') throw unavailableResult(subject.subjectLog ?? undefined);
        return undefined;
      }
      break;
    }
    case 'answer':
      options = input.options;
      subject = answerSubject(tx, actor, input.asked, input.options.decision);
      break;
    default: {
      options = input.options;
      const result = previousResult(tx, context, input, seat);
      const adviseCompletion = origin === 'standalone' && speaksForUser(actor) && options.decision === 'adopted' && hasOpenUserQuestion(task.meta.log);
      if (options.result !== undefined) assertDecisionTarget(db, options.result, result?.subject, adviseCompletion);
      if (result && 'foreign' in result && result.foreign && options.decision)
        throw new Problem(PROBLEM_CODE.forbidden, `The latest result of ${task.id} closed no Request this Task holds; the seat whose Request it closed judges it. Send a Request without --decision instead.`,
          { task: task.id });
      const scope = result ? verdictScope(db, task.id, result.subject, 'held' in result ? result.held : [], kind, seat) : { judging: [], decided: true };
      judging = scope.judging;
      if (!result || scope.decided) {
        if (origin === 'standalone' || options.result !== undefined) throw unavailableResult(options.result, adviseCompletion);
        return undefined;
      }
      if (!options.decision && origin !== 'stop' && kind !== 'user' && result.returned) {
        const choices = (origin === 'request' ? REQUEST_DECISIONS : TAKEN).join('|');
        throw new Problem(PROBLEM_CODE.invalidInput, `Choose --decision ${choices} for request ${result.subject.subjectRequest} (Run ${result.subject.subjectRun})`,
          { request: result.subject.subjectRequest, run: result.subject.subjectRun },
          { reason: { kind: 'reason_required', flag: '--decision', choices }, issues: [{ path: 'decision', code: 'required', message: 'Choose how you took the result' }] });
      }
      subject = result.subject;
    }
  }
  if (origin === 'answer' && options.result !== undefined) assertDecisionTarget(db, options.result, subject);
  if (!options.decision || !subject) return undefined;
  if (actor.kind === 'placement' && (!acting || !seat || acting.placementId !== actor.placementId))
    throw new Error('An agent decision needs its authorized Run and placement');
  const taken = takenReasonSchema.parse({ code: options.decision, cause: options.cause ?? null, aspects: options.aspects ?? [],
    ...(options.note !== undefined && { note: options.note }) });
  const decision = { id: randomUUID(), task: task.id, source, at, origin, actor: kind, actorTask: seat,
    actorPlacement: actor.kind === 'placement' ? actor.placementId : null, actorRun: kind === 'agent' ? actorRun! : null, actorContext: actor.kind === 'main' ? actor : null, ...subject, taken } satisfies ResultDecision;
  insertDecision(db, decision);
  // A settling verdict judges the Requests its seat holds now, with the decision: never inferred later from times.
  db.prepare('INSERT INTO result_decision_requests(request_id,decision_id) SELECT value,? FROM json_each(?)')
    .run(decision.id, JSON.stringify(settlesResult(taken.code) ? judging : []));
  touch(db, { kind: 'decision', id: decision.id });
  return decision;
}

function unavailableResult(result?: string, adviseCompletion = false) {
  const message = 'The result is absent, has changed, or has already been decided. Read the latest result.';
  return new Problem(PROBLEM_CODE.conflict, message + (adviseCompletion ? ' To close an open question and complete the task, use task report --state done.' : ''),
    { result: result ?? null });
}

function assertDecisionTarget(db: DatabaseSync, named: string, subject?: Subject, adviseCompletion = false) {
  if (subject && (named === subject.subjectLog || named === subject.question)) return;
  if (named === subject?.subjectRun && (subject.subjectLog === null || db.prepare(`SELECT count(*) AS n FROM task_log
    WHERE kind='reported' AND json_extract(entry,'$.runId')=? AND (json_extract(entry,'$.toState')='done' OR
    json_extract(entry,'$.stage.action')='report_done')`).get(named)?.n === 1)) return;
  const returned = db.prepare('SELECT request_id,cause_log_id,boundary_run_id FROM returns WHERE id=?').get(named);
  if (subject && returned && (subject.subjectLog !== null && returned.cause_log_id === subject.subjectLog ||
    subject.subjectLog === null && subject.subjectRun !== null && returned.boundary_run_id === runNumber(subject.subjectRun))) return;
  throw unavailableResult(named, adviseCompletion);
}

export function insertDecision(db: DatabaseSync, { id, task, source, at, origin, actor, actorTask, actorPlacement, actorRun, actorContext,
  subjectRequest, subjectRun, subjectLog, question, taken }: ResultDecision) {
  db.prepare(`INSERT INTO result_decisions(id,task_id,source_id,at,origin,actor_kind,actor_task_id,actor_placement_id,actor_run_id,actor_context,
    subject_request_id,subject_run_id,subject_log_id,question_id,code,cause,aspects,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, task, source, at, origin, actor, actorTask, actorPlacement, storedRun(actorRun), actorContext ? JSON.stringify(actorContext) : null, subjectRequest, storedRun(subjectRun), subjectLog,
      question, taken.code, taken.cause, JSON.stringify(taken.aspects), taken.note ?? null);
}

export function autoAdoptChildren(tx: ControlTx, children: readonly ControlTask[], parent: string, source: string, at: string, actor: TaskActor, actorRun: string) {
  if (actor.kind !== 'placement') return;
  // Read the immediate children from the same transaction as the admitted completion report.
  const results = children.flatMap(task => {
    const report = task.meta.parentId === parent && task.meta.lifecycle === 'active' && task.meta.baseState === 'done'
      ? latestResult(task.meta.log) : undefined;
    return report ? [{ task, report }] : [];
  });
  const held = heldRequests(tx, results, tx.runs.get(actorRun)?.task ?? null);
  for (const { task, report } of results)
    recordResultDecision(tx, { task, source, at, actor, actorRun }, { origin: 'own_done', report, held: held.get(task.id) ?? [] });
}
