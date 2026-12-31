import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationRunOutcome } from '@alpacawork/contract/automation-program';
import { automationRunsWithTasks } from './automation-task-records.js';
import { sqlOperationList } from './bundle-run-scope.js';

/** What one run came to. The results, the calendar and the marks beside an automation's name all read it from here. */

/** What a run did that a person can go and look at, besides the tasks it made or asked and the result it handed over. */
const SHOWN_OPERATIONS_SQL = sqlOperationList(['destinations.send', 'tasks.comment', 'tasks.stop']);

/** The runs of an automation that something came of, a value changed or sent back on its way among them; those that made a task or asked one for work are also in `tasks`. */
export function gains(db: DatabaseSync) {
  const known = new Map<SQLOutputValue, { tasks: Set<number>; any: Set<number> }>();
  return (uuid: SQLOutputValue, id: string) => {
    let found = known.get(uuid);
    if (!found) {
      const tasks = automationRunsWithTasks(db, id);
      const others = db.prepare(`SELECT number FROM automation_runs WHERE automation_id=? AND delivery IS NOT NULL
        UNION SELECT run_number FROM automation_operations WHERE automation_id=? AND run_number IS NOT NULL
          AND outcome='done' AND name IN (${SHOWN_OPERATIONS_SQL})
        UNION SELECT run_number FROM automation_pass_steps WHERE automation_id=? AND run_number IS NOT NULL AND outcome IN ('changed','rejected')`).all(uuid, uuid, uuid);
      found = { tasks, any: new Set([...tasks, ...others.map(row => Number(row.number))]) };
      known.set(uuid, found);
    }
    return found;
  };
}

export const outcomeOf = (row: Record<string, SQLOutputValue>, any: ReadonlySet<number>): AutomationRunOutcome => row.state === 'waiting' || row.state === 'running' ? 'active'
  : row.state === 'done' ? any.has(Number(row.number)) ? 'result' : 'quiet' : row.state as 'skipped' | 'failed' | 'stopped';
