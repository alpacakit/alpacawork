import { isDeepStrictEqual } from 'node:util';
import type { ReadRunRecord } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import { PLACED_AS, TRIGGERS, isRequestLog, placedReasonSchema, placementRuleProblem, type ControlTask, type PlacedReason,
  type TaskActor, type TaskLog, type TaskValues, type TriggerReason } from '@alpacawork/raw';
import type { StoredReturn } from '@alpacawork/runs';
import type { DatabaseSync } from 'node:sqlite';
import { readFieldCatalog } from './task-values-store.js';
import { answerReceipts, decisionEntries } from './recorded-verdicts.js';

export type PlacementOptions = { placedAs?: PlacedReason['code']; placedNote?: string; placedRule?: string };
export type DirectionOptions = { trigger?: TriggerReason['code']; triggerNote?: string };

function required(option: string, choices: readonly string[], subject?: { request: string; run: string }): never {
  const flag = option.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
  const message = `Choose --${flag} ${choices.join('|')}` + (subject ? ` for request ${subject.request} (Run ${subject.run})` : '');
  throw new Problem(PROBLEM_CODE.invalidInput, message, subject,
    { reason: { kind: 'reason_required', flag: `--${flag}`, choices: choices.join('|') }, issues: [{ path: option, code: 'required', message }] });
}

/**
 * Who says why they act: an agent. A person does not, and neither does an automation, whose AI and requests are fixed by
 * the definition a person read and turned on.
 */
const requiresActionReason = (actor: TaskActor) => actor.kind !== 'human' && actor.kind !== 'automation';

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
  const rule = input.placedRule?.trim();
  const ruleProblem = placementRuleProblem(input.placedAs, rule);
  if (ruleProblem) throw new Problem(PROBLEM_CODE.invalidInput, ruleProblem, undefined,
    { issues: [{ path: 'placedRule', code: 'invalid_combination', message: ruleProblem }] });
  if (input.placedAs === undefined) return undefined;
  if (input.placedAs === 'default' && given === true)
    throw new Problem(PROBLEM_CODE.invalidInput, '--placed-as default goes with neither --ai-stack nor --selected', undefined,
      { reason: { kind: 'placement_default_names_an_ai' } });
  if (input.placedAs !== 'default' && given === false)
    throw new Problem(PROBLEM_CODE.invalidInput,
      `--placed-as ${input.placedAs} describes a model or effort given with --ai-stack or --selected`, undefined,
      { reason: { kind: 'placement_reason_needs_selection' } });
  return parseInput(placedReasonSchema, { code: input.placedAs,
    ...(input.placedNote === undefined ? {} : { note: input.placedNote }), ...(rule === undefined ? {} : { rule }) });
}

/** One definition of a direction rewrite, for deciding at the write and reading recorded value versions. */
export function directionChanged(field: { id: string; direction?: boolean }, before: unknown, after: unknown): boolean {
  return !!field.direction && before != null &&
    !isDeepStrictEqual(before, after);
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

export function taskReasons(log: readonly TaskLog[], runs: readonly ReadRunRecord[], returns: readonly StoredReturn[] = []) {
  const notices = new Map(returns.filter(row => row.outcome === 'answer').map(row => [row.causeLogId, row]));
  const receipts = answerReceipts(runs, id => notices.get(id));
  const recorded = decisionEntries(log);
  const reasons = log.flatMap(entry => entry.reason ? [{ log: entry.id, at: entry.at, by: entry.actor.kind,
    on: isRequestLog(entry.kind) ? 'request' : entry.placementEffect ? 'placement' : 'values',
    ...entry.reason, ...(isRequestLog(entry.kind) && { request: entry.id }) }] : []);
  return [...reasons, ...recorded.map(({ entry, fact, taken, answer }) => ({
    log: fact.source, at: fact.at, by: fact.actor === 'agent' ? 'placement' : fact.actor === 'coordinator' ? 'main' : 'human',
    on: fact.origin === 'release' ? 'placement' : fact.origin,
    ...(isRequestLog(entry.kind) && { request: entry.id }),
    ...(answer && { question: answer.question, receivedRun: receipts.received(answer)?.id ?? null }),
    taken: { ...taken, of: fact.subjectRequest === null && fact.subjectRun === null && fact.subjectLog === null ? null :
      { request: fact.subjectRequest, run: fact.subjectRun, result: fact.subjectLog ?? fact.subjectRun } },
  }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
