/** Values that went by lately, as the automations that change them would have been given them: what a trial chooses from. */
import type { DatabaseSync } from 'node:sqlite';
import type { FieldItem } from '@alpacawork/contract';
import { automationBeforeEventSchema, type ProgramBeforeEvent } from '@alpacawork/contract/automation-program';
import { runtimeRunRecordSchema } from '@alpacawork/contract/run';
import { visible } from '../coordinator/requests.js';
import { readTaskEventReference, recentTaskEvents, type TaskEvent } from './events.js';
import { passOf } from './passes.js';
import { questionItems } from './question-items.js';
import { replyOf } from './reply-pass.js';
import { chatRequestEvent } from './request-pass.js';

/** A value as it was written, and the words that arrived in its place. */
export type ValueEvent = { event: ProgramBeforeEvent; arrived: string };

const RUN_REF = /^R[0-9]+$/;

function* replies(db: DatabaseSync, since: string, ref?: string): Iterable<ValueEvent> {
  const rows = db.prepare(`SELECT record,result FROM runs WHERE state='succeeded' AND result_state='present'
    AND json_extract(record,'$.role') IN ('coordinator','worker') AND json_extract(record,'$.replyPassing') IS NULL
    ${ref === undefined ? '' : 'AND id=CAST(substr($ref,2) AS INTEGER)'} ORDER BY id DESC`).iterate(ref === undefined ? {} : { $ref: ref });
  for (const row of rows) {
    const run = runtimeRunRecordSchema.parse(JSON.parse(String(row.record)));
    // A Run asked for later has not ended much earlier; the week is a guide for which to show, not a limit to keep.
    if (Date.parse(run.created_at) < Date.parse(since)) return;
    const event = passOf(db, 'reply', run.id)?.event ?? replyOf(db, run, String(row.result), run.ended_at!);
    if (event) yield { event, arrived: String(row.result) };
  }
}

function* chatRequests(db: DatabaseSync, since: string, ref?: string): Iterable<ValueEvent> {
  const rows = db.prepare(`SELECT q.id,q.body FROM requests q WHERE q.conversation_id IS NOT NULL AND ${visible} AND q.submitted_at>=$since
    ${ref === undefined ? '' : 'AND q.id=$ref'} ORDER BY q.submitted_at DESC`).iterate({ $since: since, ...(ref !== undefined && { $ref: ref }) });
  for (const row of rows) {
    const event = chatRequestEvent(db, String(row.id));
    if (event) yield { event, arrived: String(row.body) };
  }
}

/** The value a record was made from. One that went through automations keeps it as it was before them. */
function recordedValue(db: DatabaseSync, { event, description }: TaskEvent): ValueEvent[] {
  if (event.kind === 'run' || event.kind === 'task') return [];
  const row = db.prepare('SELECT request_id,entry FROM task_log WHERE id=?').get(event.ref)!;
  const passed = passOf(db, 'record', event.ref) ?? passOf(db, 'delivery', row.request_id === null ? event.ref : String(row.request_id));
  if (passed) return [{ event: { ...passed.event, ref: event.ref }, arrived: description }];
  const entry = (row.entry === null ? {} : JSON.parse(String(row.entry)) ?? {}) as { title?: string; description?: string; decide?: FieldItem[] };
  const { title: _title, description: _description, descriptionTruncated: _truncated, ...common } = event;
  const written = { title: entry.title ?? '', description: entry.description ?? '' };
  const value = event.kind === 'comment' || event.kind === 'report' && event.action !== 'sent_back' ? written
    : event.kind === 'question' && event.action === 'asked' ? { ...written, items: questionItems(entry.decide ?? []) } : description;
  // Records that no automation can change, such as one of a person's change of the state, are not values.
  const parsed = automationBeforeEventSchema.safeParse({ ...common, value,
    ...(event.kind === 'question' && event.action === 'asked' && { question: { askedTo: event.question.askedTo } }) });
  return parsed.success ? [{ event: parsed.data, arrived: description }] : [];
}

function* newestFirst(sources: Iterable<ValueEvent>[]): Iterable<ValueEvent> {
  const open = sources.map(source => source[Symbol.iterator]()), heads = open.map(source => source.next());
  try {
    for (;;) {
      let latest = -1;
      heads.forEach((head, index) => {
        if (!head.done && (latest < 0 || head.value.event.at > heads[latest]!.value.event.at)) latest = index;
      });
      if (latest < 0) return;
      yield heads[latest]!.value as ValueEvent;
      heads[latest] = open[latest]!.next();
    }
  } finally { for (const source of open) source.return?.(); }
}

/** Newest first. A project's automation takes only what belongs to its Tasks; the chat has no project. */
export function* recentValues(db: DatabaseSync, project: string | null, kinds: ReadonlySet<ProgramBeforeEvent['kind']>, since: string, until: string,
  ref?: string): Iterable<ValueEvent> {
  const recordKinds = [...kinds].filter(kind => kind !== 'reply');
  const records = function* () {
    if (!recordKinds.length || ref !== undefined && RUN_REF.test(ref)) return;
    for (const events of ref === undefined ? recentTaskEvents(db, project, since, until, { kinds: recordKinds, matchWords: true }) : [readTaskEventReference(db, project, ref)])
      for (const event of events) yield* recordedValue(db, event);
  };
  for (const value of newestFirst([records(),
    ...(kinds.has('request') && project === null ? [chatRequests(db, since, ref)] : []),
    ...(kinds.has('reply') && (ref === undefined || RUN_REF.test(ref)) ? [replies(db, since, ref)] : [])]))
    if (value.event.at >= since && (project === null || value.event.task?.projectId === project)) yield value;
}
