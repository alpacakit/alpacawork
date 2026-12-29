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

const written = (db: DatabaseSync, ref: string) => !!db.prepare('SELECT 1 FROM task_log WHERE id=?').get(ref);
/** The same words of the same writer for the same place. When they were typed says nothing. */
const sameWords = (a: ProgramBeforeEvent, b: ProgramBeforeEvent) => a.kind === b.kind && a.action === b.action && a.task?.id === b.task?.id
  && JSON.stringify('question' in a ? a.question : null) === JSON.stringify('question' in b ? b.question : null) && sameValue(a.value, b.value);
function rename(db: DatabaseSync, id: string, ref: string): void {
  db.prepare("UPDATE automation_passes SET event=json_set(event,'$.ref',?) WHERE id=?").run(ref, id);
  touch(db, { kind: 'automation_pass', id });
}

/** What this Run already sent on its way in the same words, and then could not record: a refused command is typed again. */
function takeOver(db: DatabaseSync, writer: string, event: ProgramBeforeEvent, inUse: (id: string) => boolean): Pass | null {
  const same = db.prepare(`SELECT id FROM automation_passes p INDEXED BY automation_pass_writer WHERE writer_run_id=? AND way='record'
    AND kind=? AND action=? AND task_id=? AND state<>'rejected' AND event -> '$.value'=? AND event -> '$.question' IS ?
    AND NOT EXISTS (SELECT 1 FROM task_log WHERE id=p.ref) ORDER BY at DESC`)
    .all(runNumber(writer), event.kind, event.action, event.task!.id, JSON.stringify(event.value), 'question' in event ? JSON.stringify(event.question) ?? null : null)
    .map(({ id }) => String(id)).find(id => !inUse(id));
  if (same === undefined) return null;
  rename(db, same, event.ref);
  return passOf(db, 'record', event.ref);
}

function sendRecord(db: DatabaseSync, root: string, words: RecordWords, inUse: (id: string) => boolean): Pass | null {
  const known = passOf(db, 'record', words.id);
  if (!known && !hasBeforePrograms(db)) return null;
  const event = eventOf(db, words);
  if (!event) return null;
  if (known) {
    const writer = Number(db.prepare('SELECT writer_run_id FROM automation_passes WHERE id=?').get(known.id)!.writer_run_id ?? 0);
    if (sameWords(known.event, event) && writer === (words.writer === null ? 0 : runNumber(words.writer))) return known;
    // The write compares the command with the one it recorded under this ID.
    if (written(db, words.id)) return null;
    if (inUse(known.id)) throw new Problem(PROBLEM_CODE.conflict, 'Another command with this operation ID is still being recorded', undefined,
      { reason: { kind: 'operation_id_already_used' } });
    // Another command that recorded nothing leaves its ID to this one.
    rename(db, known.id, known.id);
  }
  // The write refuses a Task that has changed, so nothing is sent for it.
  if (words.expectedTaskHash !== undefined && new TaskRepository(root, db).get(words.task).hash !== words.expectedTaskHash) return null;
  return (words.writer === null ? null : takeOver(db, words.writer, event, inUse)) ?? startPass(db, root, event, words.writer);
}

/** What to record in place of the words as written, for as long as the command that records them holds it. */
export type HeldWords = { passed?: PassedWords; release(): void | Promise<void> };

/**
 * The words to record, with none of them when they go in as they are. Refused with the reason when an automation sent
 * them back, and with a request to come back when they take longer than `holdMs`. Until the command releases them, no
 * other one takes them over.
 */
export async function passRecordWords(root: string, engine: PassEngine | undefined, words: RecordWords, holdMs?: number): Promise<HeldWords> {
  if (!engine || !bundleNowRead(root, db => hasBeforePrograms(db) || passOf(db, 'record', words.id))) return { release: () => undefined };
  let release: HeldWords['release'] = () => undefined;
  try {
    const pass = await engine.carry(db => {
      const sent = sendRecord(db, root, words, id => engine.inUse(id));
      if (sent) release = engine.use(sent.id);
      return sent;
    }, holdMs);
    return { passed: pass ? arrivedWords(root, pass) : undefined, release };
  } catch (error) {
    await release();
    throw error;
  }
}
function arrivedWords(root: string, pass: Pass): PassedWords | undefined {
  if (pass.state !== 'passed') {
    const steps = bundleNowRead(root, db => passSteps(db, pass.id));
    // Past its last automation, a value is still on its way until it is written down as passed.
    const step = steps.find(({ outcome }) => outcome === (pass.state === 'rejected' ? 'rejected' : null)) ?? steps.at(-1);
    const automation = step?.automation ?? { id: '', name: '' }, name = `${automation.id} ${JSON.stringify(automation.name)}`;
    if (pass.state === 'passing') throw new Problem(PROBLEM_CODE.busy, `Automation ${name} is still changing this. Nothing is recorded yet; send the same command again with the same operation ID`,
      undefined, { reason: { kind: 'automation_passing', automation: automation.id, name: automation.name } });
    throw new Problem(PROBLEM_CODE.invalidInput, `Automation ${name} sent this back, and nothing was recorded: ${pass.reason}`, undefined,
      { reason: { kind: 'automation_sent_back', automation: automation.id, name: automation.name, words: pass.reason! } });
  }
  if (!pass.changed) return undefined;
  const value = pass.value as Exclude<ProgramValue, string>;
  return { title: value.title || undefined, description: value.description || undefined, ...('items' in value && { decide: decideOf(value.items) }) };
}

/** An AI gets its words back only so many times in one Run, so that a check it cannot satisfy does not hold it for good. */
export const SEND_BACKS_PER_RUN = 3;
export const sentBackEnough = (db: DatabaseSync, pass: Pass): boolean => automationValueRejectable(pass.event)
  && Number(db.prepare(`SELECT count(*) AS n FROM automation_passes WHERE state='rejected'
    AND writer_run_id=(SELECT writer_run_id FROM automation_passes WHERE id=?)`).get(pass.id)!.n) >= SEND_BACKS_PER_RUN;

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
