/** What automations did with words on their way, as the person sees it under those words. */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationPassMark } from '@alpacawork/contract/automation';
import { passOf, passSteps, sameValue, type Pass } from './passes.js';

/** Newest first; the rest is in the automations' own runs. */
const TASK_PASSES = 300;

/** Null when the words arrived as they were written and nothing went wrong on the way. */
function markOf(db: DatabaseSync, pass: Pass, of: string | null): AutomationPassMark | null {
  if (pass.state === 'rejected') return null;
  const passing = pass.state === 'passing', changed = !passing && !sameValue(pass.value, pass.event.value);
  const steps = passSteps(db, pass.id).filter(({ outcome }) => outcome !== 'declined' && outcome !== 'unchanged');
  if (!passing && !steps.length) return null;
  return { id: pass.id, kind: pass.event.kind, action: pass.event.action, of, ref: pass.ref, passing, asIs: pass.asIs, changed, at: pass.at,
    steps: steps.map(({ automation, run, outcome, reasonKind }) => ({ automation, run, outcome, reasonKind })) };
}
const present = <T>(value: T | null): value is T => value !== null;

/** Of one task: what its History and its members' results went through, and what a command still waits to record. */
export function taskPassMarks(db: DatabaseSync, task: string): AutomationPassMark[] {
  return db.prepare(`SELECT p.ref,COALESCE((SELECT id FROM task_log WHERE id=p.ref),(SELECT id FROM task_log WHERE request_id=p.ref LIMIT 1),
      CASE WHEN p.kind='reply' THEN p.ref END) AS of
    FROM automation_passes p WHERE p.task_id=? ORDER BY p.at DESC LIMIT ${TASK_PASSES}`).all(task).flatMap((row: Record<string, SQLOutputValue>) => {
    const of = row.of === null ? null : String(row.of), pass = passOf(db, String(row.ref))!;
    // Words that were never recorded, because the task had changed meanwhile, are nowhere to be seen.
    return of === null && pass.state !== 'passing' ? [] : [markOf(db, pass, of)].filter(present);
  });
}

/** Of one message in the chat: its words on their way to the coordinator, and the reply on its way back. */
export function messagePassMarks(db: DatabaseSync, request: string, run: string): AutomationPassMark[] {
  return [request, run].map(ref => {
    const pass = passOf(db, ref);
    return pass && markOf(db, pass, ref);
  }).filter(present);
}
