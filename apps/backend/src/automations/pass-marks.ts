/** What automations did with words on their way, as the person sees it under those words. */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationPassMark } from '@alpacawork/contract/automation';

type Step = AutomationPassMark['steps'][number];
/** An automation that left the words alone is not said. */
const said = "s.pass_id=p.id AND (s.outcome IS NULL OR s.outcome NOT IN ('declined','unchanged'))";
/** Words that arrived as they were written, with nothing going wrong on the way, have no mark; nor do ones an AI got back. */
const marked = `(p.state='passing' OR p.state='passed' AND EXISTS (SELECT 1 FROM automation_pass_steps s WHERE ${said}))`;
/** The long values are left where they are: a mark opens onto them on a press. */
const columns = `p.id,p.kind,p.ref,p.state,p.changed,p.at,
  CASE WHEN p.state='passing' AND p.way='record' THEN COALESCE(NULLIF(event ->> '$.value.title',''),substr(event ->> '$.value.description',1,80)) END AS title,
  (SELECT json_group_array(json_array(a.external_id,a.name,s.run_number,s.outcome,s.reason_kind) ORDER BY s.ordinal)
  FROM automation_pass_steps s JOIN automations a ON a.id=s.automation_id WHERE ${said}) AS steps`;

function markOf(row: Record<string, SQLOutputValue>): AutomationPassMark {
  const passing = row.state === 'passing';
  const steps = JSON.parse(String(row.steps)) as [string, string, number | null, Step['outcome'], string | null][];
  return { id: String(row.id), kind: row.kind as AutomationPassMark['kind'], record: row.record === null ? null : String(row.record), ref: String(row.ref), title: row.title === null ? null : String(row.title),
    passing, changed: !passing && Number(row.changed) === 1, at: new Date(String(row.at)).toISOString(),
    steps: steps.map(([id, name, run, outcome, reasonKind]) => ({ automation: { id, name }, run, outcome, reasonKind })) };
}

/** Words set out before their record is written: by as long as a command may be held, typed again after a refusal included. */
const BEFORE_RECORD_MS = 60 * 60_000;

/**
 * Of one task: what its History and its members' results went through, and what a command still waits to record. `from`
 * is the start of the History the reader holds.
 */
export function taskPassMarks(db: DatabaseSync, task: string, from?: string): AutomationPassMark[] {
  return db.prepare(`SELECT ${columns},CASE p.way WHEN 'reply' THEN p.ref WHEN 'record' THEN (SELECT id FROM task_log WHERE id=p.ref)
      ELSE COALESCE((SELECT id FROM task_log WHERE request_id=p.ref LIMIT 1),(SELECT id FROM task_log WHERE id=p.ref)) END AS record
    FROM automation_passes p WHERE p.task_id=? AND p.at>=? AND ${marked} ORDER BY p.at DESC`)
    .all(task, from === undefined ? '' : new Date(Date.parse(from) - BEFORE_RECORD_MS).toISOString())
    // Words that were never recorded, because the task had changed meanwhile, are nowhere to be seen.
    .map(markOf).filter(({ record, passing }) => record !== null || passing);
}

/** Of messages in the chat, by the request each came as: its words on their way to the coordinator, and the reply on its way back. */
export function messagePassMarks(db: DatabaseSync, messages: readonly { request: string; run: string }[]): Map<string, AutomationPassMark[]> {
  const marks = new Map<string, AutomationPassMark[]>();
  for (const row of db.prepare(`SELECT ${columns},p.ref AS record,m.value ->> '$.request' AS request FROM json_each(?) m JOIN automation_passes p
      ON (p.way='delivery' AND p.ref=m.value ->> '$.request') OR (p.way='reply' AND p.ref=m.value ->> '$.run')
    WHERE ${marked} ORDER BY p.at`).all(JSON.stringify(messages))) {
    const request = String(row.request);
    marks.set(request, [...marks.get(request) ?? [], markOf(row)]);
  }
  return marks;
}
