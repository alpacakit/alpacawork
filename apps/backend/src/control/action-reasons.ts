import { isDeepStrictEqual } from 'node:util';
import { directionWording, isNotice } from '@alpacawork/contract';
import { compareRunIds, type ReadRunRecord } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ANSWER_TAKEN, ANSWER_TAKEN_GUIDE } from '@alpacawork/contract/inputs';
import { asksToAccept, canJudgeAnswer, type AskedLog } from '@alpacawork/raw/questions';
import { PLACED_AS, TAKEN, TRIGGERS, isRequestLog, type ActionReason, type ControlTask, type PlacedReason, type RequestActionReason,
  type TakenReason, type TaskActor, type TaskLog, type TaskValues, type TriggerReason } from '@alpacawork/raw';
import type { RunTransaction, StoredReturn } from '@alpacawork/runs';
import type { DatabaseSync } from 'node:sqlite';
import { awaitsClosure, closureOf, returnFacts, returnIdOf } from './return-rules.js';
import { readFieldCatalog } from './task-values-store.js';
import { adoptedReview, answerNotices, answerReceipts, resultAnswers, reviewAdoptions } from './recorded-verdicts.js';

export type DecisionOptions = { taken?: TakenReason['code']; cause?: NonNullable<TakenReason['cause']>;
  aspects?: TakenReason['aspects']; causeNote?: string };
type AnswerDecisionOptions = Omit<DecisionOptions, 'taken'> & { taken?: typeof ANSWER_TAKEN[number] };
export type PlacementOptions = { placedAs?: PlacedReason['code']; placedNote?: string };
export type DirectionOptions = { trigger?: TriggerReason['code']; triggerNote?: string };

function required(option: string, choices: readonly string[], subject?: { request: string; run: string }): never {
  const flag = option.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
  const message = `Choose --${flag} ${choices.join('|')}` + (subject ? ` for request ${subject.request} (Run ${subject.run})` : '');
  throw new Problem(PROBLEM_CODE.invalidInput, message, subject,
    { reason: { kind: 'reason_required', flag: `--${flag}`, choices: choices.join('|') }, issues: [{ path: option, code: 'required', message }] });
}

const requiresActionReason = (actor: TaskActor) => actor.kind !== 'human';

/** Whether a write gives its launch values with `--ai-stack` or `--selected`; without either they come from the configured AI order. */
export const givesLaunchValues = (input: { selected?: unknown; aiStack?: unknown }) =>
  input.selected !== undefined || input.aiStack !== undefined;

/**
 * Why an AI actor launches the AI it does: `default` when the write gives no launch values, any other code when it gives
 * them. `given` is left out where the write carries no launch values to match (a handover keeps the placement's AI);
 * `asked` says whether an AI actor must say why.
 */
export function placementReason(input: PlacementOptions, actor: TaskActor, { given, asked }: { given?: boolean; asked: boolean }):
  PlacedReason | undefined {
  if (asked && requiresActionReason(actor) && input.placedAs === undefined) required('placedAs', PLACED_AS);
  if (input.placedAs === undefined) return undefined;
  if (input.placedAs === 'default' && given === true)
    throw new Problem(PROBLEM_CODE.invalidInput, '--placed-as default goes with neither --ai-stack nor --selected', undefined,
      { reason: { kind: 'placement_default_names_an_ai' } });
  if (input.placedAs !== 'default' && given === false)
    throw new Problem(PROBLEM_CODE.invalidInput,
      `--placed-as ${input.placedAs} describes a model or effort given with --ai-stack or --selected`, undefined,
      { reason: { kind: 'placement_reason_needs_selection' } });
  return { code: input.placedAs, ...(input.placedNote === undefined ? {} : { note: input.placedNote }) };
}

/** One definition of a direction rewrite, for deciding at the write and reading recorded value versions. */
export function directionChanged(field: { id: string; direction?: boolean }, before: unknown, after: unknown): boolean {
  return !!field.direction && before != null &&
    !isDeepStrictEqual(directionWording(field.id, before), directionWording(field.id, after));
}

export function directionReason(db: DatabaseSync, task: ControlTask, next: TaskValues | undefined,
  input: DirectionOptions, actor: TaskActor): TriggerReason | undefined {
  const fields = next === undefined ? [] : [...readFieldCatalog(db).values()]
    .filter(field => directionChanged(field, task.values[field.id], next[field.id])).map(field => field.id);
  if (!fields.length) return undefined;
  const code = actor.kind === 'main' && actor.quote ? 'instruction' : input.trigger;
  if (code === undefined && requiresActionReason(actor)) required('trigger', TRIGGERS);
  return code === undefined ? undefined : { code, fields, ...(input.triggerNote === undefined ? {} : { note: input.triggerNote }) };
}

type LastResult = { request: string; run: string; outcome: NonNullable<ReturnType<typeof closureOf>>['outcome'] };
/** Find the latest closed instruction from the same requesting task or user. A handover changes the holder, not the seat. */
export function priorResult(runs: Pick<RunTransaction, 'get' | 'getRequest' | 'getReturn' | 'getReturns' | 'conversationRuns'>, task: ControlTask,
  placementId: string, actor: TaskActor, requesterTask: string | null, reviewRun?: string | null): LastResult | undefined {
  const history = runs.conversationRuns(placementId).sort((a, b) => compareRunIds(b, a));
  const facts = returnFacts([{ ...task.meta, responsible: true }], history);
  const log = task.meta.log, answers = resultAnswers(log);
  const received = [...answers.values()].filter(answer => answer.question.askedTo === requesterTask);
  const notices = answerNotices(received, ids => runs.getReturns(ids));
  const receipts = received.length ? answerReceipts(history, id => notices.get(id)) : undefined;
  const continued = new Map<string, string>(), answered = new Set<string>();
  for (const answer of received) {
    answered.add(answer.run);
    if (answer.entry.kind !== 'answered') continue;
    const run = receipts?.received(answer);
    if (run) continued.set(run.requestId, answer.entry.at);
  }
  const judged = new Set(log.flatMap(entry => !answers.has(entry.id) && entry.reason?.taken?.of ? [entry.reason.taken.of] : []));
  const reviewed = reviewRun ? runs.get(reviewRun) : null;
  const seen = new Set<string>();
  for (const run of history) {
    if (seen.has(run.requestId) || reviewed && compareRunIds(run, reviewed) > 0) continue;
    seen.add(run.requestId);
    const request = runs.getRequest(run.requestId);
    if (!request) continue;
    const answer = answers.get(request.id);
    const answeredAt = continued.get(request.id);
    const awaits = awaitsClosure(request);
    const isReply = answer ? awaits && answer.question.askedTo === requesterTask : answeredAt !== undefined;
    if (!isReply) {
      if (!awaits || request.answersQuestion) continue;
      const caller = run.caller === null ? null : runs.get(run.caller.run);
      if (actor.kind === 'placement'
        ? request.author.kind !== 'placement' || !caller || caller.task !== requesterTask
        : request.author.kind === 'placement') continue;
      if (answered.has(run.id)) return undefined;
    }
    const returned = runs.getReturn(returnIdOf({ requestId: request.id }));
    const stored = returned && !isNotice(returned.outcome) && (!answeredAt || Date.parse(returned.createdAt) >= Date.parse(answeredAt))
      ? returned : undefined;
    const closed = stored || reviewed ? undefined : closureOf(answeredAt && Date.parse(answeredAt) > Date.parse(request.submittedAt)
      ? { ...request, submittedAt: answeredAt } : request, facts);
    const outcome = reviewed ? 'succeeded' : stored?.outcome ?? closed?.outcome;
    if (outcome && !isNotice(outcome)) {
      const resultRun = isReply ? (stored?.boundaryRunId ?? log.find(entry => entry.id === (stored?.causeLogId ?? closed?.causeLogId))?.runId ??
        receipts?.requestRun(request.id)?.id ?? run.id) : run.id;
      return judged.has(request.id) ? undefined : { request: request.id, run: resultRun, outcome };
    }
    if (isReply) return undefined;
  }
  return undefined;
}

export function resultDecision(input: DecisionOptions, actor: TaskActor, result?: LastResult, mustDecide = true): TakenReason | undefined {
  if (input.taken === undefined) {
    if (mustDecide && requiresActionReason(actor) && (result?.outcome === 'succeeded' || result?.outcome === 'needs_review'))
      required('taken', TAKEN, { request: result.request, run: result.run });
    return undefined;
  }
  if (!result) return undefined;
  return takenReason(input.taken, input, result.request);
}

function takenReason(code: TakenReason['code'], input: Omit<DecisionOptions, 'taken'>, of: string): TakenReason {
  return { code, cause: input.cause ?? null, aspects: input.aspects ?? [],
    of, ...(input.causeNote === undefined ? {} : { note: input.causeNote }) };
}

export function answerDecision(input: AnswerDecisionOptions, actor: TaskActor, asked: AskedLog): RequestActionReason | undefined {
  const { taken } = input;
  if (canJudgeAnswer(asked.runId, asked.decide)) {
    if (taken === undefined && requiresActionReason(actor)) {
      const choices = ANSWER_TAKEN.join('|');
      throw new Problem(PROBLEM_CODE.invalidInput, `Choose --taken ${choices}. ${ANSWER_TAKEN_GUIDE}`,
        { question: asked.id }, { reason: { kind: 'answer_taken_required', choices } });
    }
    if (taken === 'later') return { answerDeferred: true };
    if (taken !== undefined) return { taken: takenReason(taken, input, asked.runId!) };
  } else if (taken !== undefined) {
    if (!asksToAccept(asked.decide))
      throw new Problem(PROBLEM_CODE.invalidInput, '--taken requires an answer to a question asking whether to accept a result',
        { question: asked.id }, { reason: { kind: 'answer_taken_needs_accept_question' } });
    if (taken !== 'later')
      throw new Problem(PROBLEM_CODE.invalidInput, 'This question has no Run whose result can be judged. Send the answer without a verdict.',
        { question: asked.id }, { reason: { kind: 'answer_taken_needs_run' } });
  }
  return undefined;
}

export function taskReasons(log: readonly TaskLog[], runs: readonly ReadRunRecord[], returns: readonly StoredReturn[] = []) {
  const answers = resultAnswers(log), notices = new Map(returns.filter(row => row.outcome === 'answer').map(row => [row.causeLogId, row]));
  const receipts = answerReceipts(runs, id => notices.get(id));
  const approvals = reviewAdoptions(log);
  return log.flatMap(entry => {
    const approval = approvals.get(entry.id);
    const subject = approval?.run ? receipts.byId.get(approval.run) : undefined;
    const reason: ActionReason | undefined = entry.reason ?? (approval ? { taken: adoptedReview(subject?.requestId ?? null) } : undefined);
    if (reason === undefined) return [];
    const { taken, placed, trigger } = reason;
    if (!taken && !placed && !trigger) return [];
    const request = isRequestLog(entry.kind), answer = answers.get(entry.id);
    const judged = answer && receipts.byId.get(answer.run);
    return [{ log: entry.id, at: entry.at, by: entry.actor.kind,
      on: entry.kind === 'review_approved' ? 'review' : entry.kind === 'answered' || answer ? 'answer'
        : request ? 'request' : entry.placementEffect ? 'placement'
        : entry.stage?.action === 'stop' ? 'stop' : 'values',
      ...(placed && { placed }), ...(trigger && { trigger }), ...(request && { request: entry.id }),
      ...(answer && { question: answer.question, receivedRun: receipts.received(answer)?.id ?? null }),
      ...(taken && { taken: { ...taken, of: taken.of === null ? null :
        { request: judged?.requestId ?? taken.of, run: answer ? answer.run : receipts.requestRun(taken.of)?.id ?? null } } }) }];
  });
}
