/**
 * What a command is about to record goes through the automations first: an AI's report or question, and a comment. The
 * command waits here, outside its write, for what comes out; the write then checks everything as it always does.
 */
import type { DatabaseSync } from 'node:sqlite';
import { QUESTION_KINDS } from '@alpacawork/contract';
import { automationValueRejectable, type ProgramBeforeEvent, type ProgramValue, type SdkQuestionItem } from '@alpacawork/contract/automation-program';
import { descriptionSchema, reportTitleSchema } from '@alpacawork/contract/fields';
import { runNumber } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import type { FieldItem, TaskActor } from '@alpacawork/raw';
import { validateReportMedia } from '../control/report-media.js';
import { taskEventTail } from '../control/task-history.js';
import { TaskRepository } from '../control/task-store.js';
import { writtenValues } from '../control/task-values-store.js';
import { bundleNowRead } from './bundle-runtime.js';
import { hasBeforePrograms } from './bundle-store.js';
import { eventActors, readEventTask } from './events.js';
import type { PassEngine } from './pass-engine.js';
import { passOf, passSteps, sameValue, startPass, type Pass, type PassProblem } from './passes.js';
import { questionItems } from './question-items.js';

export type RecordWords = {
  /** ID of the record, which the command's own ID becomes. */
  id: string; actor: TaskActor; writer: string | null; task: string; expectedTaskHash?: string;
  title?: string; description?: string;
  /** What the words are. A question brings its items as the Task's `decide` value holds them. */
  said: { kind: 'report'; action: 'progress' | 'done' } | { kind: 'comment' } | { kind: 'question'; askTo: string; decide(db: DatabaseSync): readonly FieldItem[] };
};
export type PassedWords = { title?: string; description?: string; decide?: FieldItem[] };

/** The Task's `decide` value for a question's items: the other way round from `questionItems`. */
const decideOf = (items: readonly SdkQuestionItem[]): FieldItem[] => items.map(({ kind, text, note, choices, stop }) => ({
  decide_kind: kind, decide_question: text,
  ...(choices.length > 0 && { decide_choices: choices.map(({ name, description, recommended }) => ({ decide_choice: name,
    ...(description !== null && { decide_choice_detail: description }), ...(recommended !== null && { decide_choice_recommended: recommended }) })) }),
  ...(note !== null && { decide_note: note }), ...(stop !== null && { decide_stop: stop }),
}));

function eventOf(db: DatabaseSync, words: RecordWords): ProgramBeforeEvent | null {
  const task = readEventTask(db, words.task);
  if (!task) return null;
  const entry = { title: words.title ?? '', description: words.description ?? '' };
  if (!entry.title.trim() && !entry.description.trim()) return null;
  const common = { ref: words.id, at: new Date().toISOString(), manual: false, by: eventActors(db).actorAt(words.actor, taskEventTail(db)), task };
  const { said } = words;
  if (said.kind === 'comment') return { ...common, kind: 'comment', action: 'added', value: entry };
  if (said.kind === 'report') return { ...common, kind: 'report', action: said.action, value: entry };
  const decide = said.decide(db);
  // The write refuses these, and says what is missing.
  if (!decide.length || decide.some(item => !(QUESTION_KINDS as readonly unknown[]).includes(item.decide_kind))) return null;
  return { ...common, kind: 'question', action: 'asked', value: { ...entry, items: questionItems(decide) },
    question: { askedTo: said.askTo === 'user' ? { kind: 'user' } : { kind: 'task', taskId: said.askTo } } };
}

/** What this Run already sent on its way in the same words, and then could not record: a refused command is typed again. */
function takeOver(db: DatabaseSync, writer: string, event: ProgramBeforeEvent): Pass | null {
  const refs = db.prepare(`SELECT ref FROM automation_passes p WHERE writer_run_id=? AND kind=? AND action=? AND task_id=? AND state<>'rejected'
    AND NOT EXISTS (SELECT 1 FROM task_log WHERE id=p.ref) ORDER BY at DESC`).all(runNumber(writer), event.kind, event.action, event.task!.id);
  const same = refs.map(({ ref }) => passOf(db, String(ref))!).find(pass => sameValue(pass.event.value, event.value));
  if (!same) return null;
  db.prepare("UPDATE automation_passes SET ref=?,event=json_set(event,'$.ref',?) WHERE id=?").run(event.ref, event.ref, same.id);
  touch(db, { kind: 'automation_pass', id: same.id });
  return passOf(db, event.ref);
}

function sendRecord(db: DatabaseSync, root: string, words: RecordWords): Pass | null {
  const known = passOf(db, words.id);
  if (known || !hasBeforePrograms(db)) return known;
  // The write refuses a Task that has changed, so nothing is sent for it.
  if (words.expectedTaskHash !== undefined && new TaskRepository(root, db).get(words.task).hash !== words.expectedTaskHash) return null;
  const event = eventOf(db, words);
  if (!event) return null;
  return (words.writer === null ? null : takeOver(db, words.writer, event)) ?? startPass(db, root, words.id, event, words.writer);
}

/**
 * The words to record in place of the ones written, or undefined when they go in as they are. Refused with the reason
 * when an automation sent them back, and with a request to come back when they take longer than `holdMs`.
 */
export async function passRecordWords(root: string, engine: PassEngine | undefined, words: RecordWords, holdMs?: number): Promise<PassedWords | undefined> {
  if (!engine || !bundleNowRead(root, db => hasBeforePrograms(db) || passOf(db, words.id))) return undefined;
  const pass = await engine.carry(db => sendRecord(db, root, words), holdMs);
  if (!pass) return undefined;
  if (pass.state !== 'passed') {
    const step = bundleNowRead(root, db => passSteps(db, pass.id)).find(({ outcome }) => outcome === (pass.state === 'rejected' ? 'rejected' : null));
    const automation = step?.automation ?? { id: '', name: '' }, name = `${automation.id} ${JSON.stringify(automation.name)}`;
    if (pass.state === 'passing') throw new Problem(PROBLEM_CODE.busy, `Automation ${name} is still changing this. Nothing is recorded yet; send the same command again with the same operation ID`,
      undefined, { reason: { kind: 'automation_passing', automation: automation.id, name: automation.name } });
    throw new Problem(PROBLEM_CODE.invalidInput, `Automation ${name} sent this back, and nothing was recorded: ${pass.reason}`, undefined,
      { reason: { kind: 'automation_sent_back', automation: automation.id, name: automation.name, words: pass.reason! } });
  }
  if (sameValue(pass.value, pass.event.value)) return undefined;
  const value = pass.value as Exclude<ProgramValue, string>;
  return { title: value.title || undefined, description: value.description || undefined, ...('items' in value && { decide: decideOf(value.items) }) };
}

/** An AI gets its words back only so many times in one Run, so that a check it cannot satisfy does not hold it for good. */
export const SEND_BACKS_PER_RUN = 3;
export const sentBackEnough = (db: DatabaseSync, pass: Pass): boolean => automationValueRejectable(pass.event)
  && Number(db.prepare(`SELECT count(*) AS n FROM automation_passes WHERE state='rejected' AND (writer_run_id,kind,action)=
    (SELECT writer_run_id,kind,action FROM automation_passes WHERE id=?)`).get(pass.id)!.n) >= SEND_BACKS_PER_RUN;

/** The checks a record's words pass when they are written, for what an automation made of them. */
export const recordWordsProblem = (root: string): PassProblem => (db, pass, value: ProgramValue) => {
  const { title, description, ...rest } = value as Exclude<ProgramValue, string>;
  const refused = (title ? reportTitleSchema.safeParse(title).error : undefined) ?? (description ? descriptionSchema.safeParse(description).error : undefined);
  if (refused) return refused.issues[0]!.message;
  try {
    const tasks = new TaskRepository(root, db), task = tasks.get(pass.taskId!);
    validateReportMedia(root, task.path, description);
    if ('items' in rest) writtenValues(db, tasks.ancestry(task.id), task, { decide: decideOf(rest.items) });
    return null;
  } catch (error) {
    if (error instanceof Problem) return error.message;
    throw error;
  }
};
