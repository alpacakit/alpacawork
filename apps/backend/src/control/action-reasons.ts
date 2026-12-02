import { isDeepStrictEqual } from 'node:util';
import { directionWording, isNotice } from '@alpacawork/contract';
import { compareRunIds, type ReadRunRecord } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ANSWER_TAKEN, ANSWER_TAKEN_GUIDE } from '@alpacawork/contract/inputs';
import { asksToAccept, canJudgeAnswer, type AskedLog } from '@alpacawork/raw/questions';
import { PLACED_AS, TAKEN, TRIGGERS, isRequestLog, type ActionReason, type ControlTask, type PlacedReason,
  type TakenReason, type TaskActor, type TaskLog, type TaskValues, type TriggerReason } from '@alpacawork/raw';
import type { RunTransaction, StoredReturn } from '@alpacawork/runs';
import type { DatabaseSync } from 'node:sqlite';
import { awaitsClosure, closureOf, returnFacts, returnIdOf } from './return-rules.js';
import { readFieldCatalog } from './task-values-store.js';
import { adoptedReview, answerReceipts, resultAnswers, reviewAdoptions } from './recorded-verdicts.js';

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
/** The latest instruction from the requesting seat can be judged once it has returned a result. */
export function priorResult(runs: Pick<RunTransaction, 'get' | 'getRequest' | 'getReturn' | 'conversationRuns'>, task: ControlTask,
  placementId: string, actor: TaskActor, requesterTask: string | null, reviewRun?: string | null): LastResult | undefined {
  const history = runs.conversationRuns(placementId).sort((a, b) =>
    compareRunIds({ id: b.firstRunId ?? b.id }, { id: a.firstRunId ?? a.id }) || compareRunIds(b, a));
  const facts = returnFacts([{ ...task.meta, responsible: true }], history);
  const log = task.meta.log, answers = resultAnswers(log);
  const judged = log.flatMap(entry => !answers.has(entry.id) && entry.reason?.taken?.of ? [{ of: entry.reason.taken.of, at: Date.parse(entry.at), seat: entry.actor.kind === 'placement' }] : []);
  const reviewed = reviewRun ? runs.get(reviewRun) : null;
  const seen = new Set<string>();
  for (const run of history) {
    if (seen.has(run.requestId) || reviewed && compareRunIds(run, reviewed) > 0) continue;
    seen.add(run.requestId);
    const request = runs.getRequest(run.requestId);
    if (!request || !awaitsClosure(request)) continue;
    const caller = run.caller === null ? null : runs.get(run.caller.run);
    if (actor.kind === 'placement'
      ? request.author.kind !== 'placement' || !caller || caller.task !== requesterTask
      : request.author.kind === 'placement') continue;
    const returned = runs.getReturn(returnIdOf({ requestId: request.id }));
    const stored = returned && !isNotice(returned.outcome) ? returned : undefined;
    const closed = stored || reviewed ? undefined : closureOf(request, facts);
    const outcome = reviewed ? 'succeeded' : stored?.outcome ?? closed?.outcome;
    if (!outcome || isNotice(outcome)) return undefined;
    const report = log.find(entry => entry.id === (stored?.causeLogId ?? closed?.causeLogId))?.runId;
    const reporter = reviewed ?? runs.get(stored?.boundaryRunId ?? closed?.runId ?? report ?? run.id) ?? run;
    // One Run may report for several requests (they joined it): a verdict on its request before this result, or by another seat, is of another.
    const since = Date.parse(stored?.createdAt ?? log.find(entry => entry.id === closed?.causeLogId)?.at ?? '');
    return judged.some(each => each.seat === (actor.kind === 'placement') && (each.of === request.id || each.of === reporter.requestId && !(each.at < since))) ? undefined
      : { request: reporter.requestId, run: reporter.id, outcome };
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

export function answerDecision(input: AnswerDecisionOptions, actor: TaskActor, asked: AskedLog): TakenReason | undefined {
  const { taken } = input;
  if (canJudgeAnswer(asked.runId, asked.decide)) {
    if (taken === undefined && requiresActionReason(actor)) {
      const choices = ANSWER_TAKEN.join('|');
      throw new Problem(PROBLEM_CODE.invalidInput, `Choose --taken ${choices}. ${ANSWER_TAKEN_GUIDE}`,
        { question: asked.id }, { reason: { kind: 'answer_taken_required', choices } });
    }
    if (taken !== undefined && taken !== 'later') return takenReason(taken, input, asked.runId!);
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
    const { taken, ...rest } = reason;
    const request = isRequestLog(entry.kind), answer = answers.get(entry.id);
    const judged = answer && receipts.byId.get(answer.run);
    return [{ log: entry.id, at: entry.at, by: entry.actor.kind,
      on: entry.kind === 'review_approved' ? 'review' : entry.kind === 'answered' || answer ? 'answer'
        : request ? 'request' : entry.placementEffect ? 'placement'
        : entry.stage?.action === 'stop' ? 'stop' : 'values',
      ...rest, ...(request && { request: entry.id }),
      ...(answer && { question: answer.question, receivedRun: receipts.received(answer)?.id ?? null }),
      ...(taken && { taken: { ...taken, of: taken.of === null ? null :
        { request: judged?.requestId ?? taken.of, run: answer ? answer.run : receipts.requestRun(taken.of)?.id ?? null } } }) }];
  });
}
