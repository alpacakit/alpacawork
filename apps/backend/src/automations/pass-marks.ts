/** What automations did with words on their way, as the person sees it under those words. */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationPassMark } from '@alpacawork/contract/automation';

type Step = AutomationPassMark['steps'][number];
/** An automation that left the words alone is not said. */
const said = "s.pass_id=p.id AND (s.outcome IS NULL OR s.outcome NOT IN ('declined','unchanged'))";
/** Words that arrived as they were written, with nothing going wrong on the way, have no mark; nor do ones an AI got back. */
const marked = `(p.state='passing' OR p.state='passed' AND EXISTS (SELECT 1 FROM automation_pass_steps s WHERE ${said}))`;
/** The long values are left where they are: a mark opens onto them on a press. */
const columns = `p.id,p.kind,p.state,p.changed,p.at,CASE WHEN p.state='passing' AND p.way='record' THEN NULL ELSE p.ref END AS record,
  CASE WHEN p.state='passing' AND p.way='record' THEN COALESCE(NULLIF(event ->> '$.value.title',''),substr(event ->> '$.value.description',1,80)) END AS title,
  (SELECT json_group_array(json_array(a.external_id,a.name,s.run_number,s.outcome,s.reason_kind) ORDER BY s.ordinal)
  FROM automation_pass_steps s JOIN automations a ON a.id=s.automation_id WHERE ${said}) AS steps`;

function markOf(row: Record<string, SQLOutputValue>): AutomationPassMark {
  const passing = row.state === 'passing';
  const steps = JSON.parse(String(row.steps)) as [string, string, number | null, Step['outcome'], string | null][];
  return { id: String(row.id), kind: row.kind as AutomationPassMark['kind'], record: row.record === null ? null : String(row.record), title: row.title === null ? null : String(row.title),
    passing, changed: !passing && Number(row.changed) === 1, at: new Date(String(row.at)).toISOString(),
    steps: steps.map(([id, name, run, outcome, reasonKind]) => ({ automation: { id, name }, run, outcome, reasonKind })) };
}

/**
 * Of the records a page of one task's History holds, and of its Runs: what their words went through. With what is on its
 * way there now, which may have no record yet.
 */
export function historyPassMarks(db: DatabaseSync, task: string, events: readonly { id: string; runId?: string }[]): AutomationPassMark[] {
  const ids = JSON.stringify([...new Set(events.map(({ id }) => id))]);
  const runs = JSON.stringify([...new Set(events.flatMap(({ runId }) => runId ?? []))]);
  return db.prepare(`WITH sent(way,ref) AS (SELECT w.value,e.value FROM json_each('["record","delivery"]') w,json_each($ids) e
      UNION SELECT 'reply',value FROM json_each($runs) UNION SELECT 'reply','R'||r.id FROM json_each($ids) e CROSS JOIN runs r ON r.request_id=e.value),
    held(id) AS (SELECT p.id FROM sent CROSS JOIN automation_passes p ON p.way=sent.way AND p.ref=sent.ref
      UNION SELECT id FROM automation_passes INDEXED BY automation_pass_open WHERE state='passing')
    SELECT ${columns} FROM held CROSS JOIN automation_passes p ON p.id=held.id WHERE p.task_id=$task AND ${marked} ORDER BY p.at DESC`)
    .all({ $ids: ids, $runs: runs, $task: task }).map(markOf);
}

/** Of messages in the chat, by the request each came as: its words on their way to the coordinator, and the reply on its way back. */
export function messagePassMarks(db: DatabaseSync, messages: readonly { request: string; run: string }[]): Map<string, AutomationPassMark[]> {
  const marks = new Map<string, AutomationPassMark[]>();
  for (const row of db.prepare(`SELECT ${columns},m.value ->> '$.request' AS request FROM json_each(?) m JOIN automation_passes p
      ON (p.way='delivery' AND p.ref=m.value ->> '$.request') OR (p.way='reply' AND p.ref=m.value ->> '$.run')
    WHERE ${marked} ORDER BY p.at`).all(JSON.stringify(messages))) {
    const request = String(row.request);
    marks.set(request, [...marks.get(request) ?? [], markOf(row)]);
  }
  return marks;
}
