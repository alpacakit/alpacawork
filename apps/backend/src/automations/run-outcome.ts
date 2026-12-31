import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationRunOutcome } from '@alpacawork/contract/automation-program';
import { automationRunsWithTasks } from './automation-task-records.js';
import { sqlOperationList } from './bundle-run-scope.js';

/** What one run came to. The results, the calendar and the marks beside an automation's name all read it from here. */

/** What a run did that a person can go and look at, besides the tasks it made or asked and the result it handed over. */
const SHOWN_OPERATIONS_SQL = sqlOperationList(['destinations.send', 'tasks.comment', 'tasks.stop']);

type Gains = { tasks: Set<number>; any: Set<number> };
/**
 * Reads the runs of an automation that something came of, a value changed or sent back on its way among them; those that
 * made a task or asked one for work are also in `tasks`. A reader of only the latest runs gives the first it needs
 * (`since`), so that what it costs does not grow with the history.
 */
export function gainsSince(db: DatabaseSync): (uuid: SQLOutputValue, id: string, since: number) => Gains {
  const withTasks = automationRunsWithTasks(db);
  const others = db.prepare(`SELECT number FROM automation_runs WHERE automation_id=$uuid AND number>=$since AND delivery IS NOT NULL
    UNION ALL SELECT DISTINCT run_number FROM automation_operations WHERE automation_id=$uuid AND run_number>=$since
      AND outcome='done' AND name IN (${SHOWN_OPERATIONS_SQL})
    UNION ALL SELECT DISTINCT run_number FROM automation_pass_steps WHERE automation_id=$uuid AND run_number>=$since AND outcome IN ('changed','rejected')`);
  return (uuid, id, since) => {
    const tasks = withTasks(id, since);
    return { tasks, any: new Set([...tasks, ...others.all({ $uuid: uuid, $since: since }).map(row => Number(row.number))]) };
  };
}

/** `gainsSince` over the whole history, read once for each automation. */
export function gains(db: DatabaseSync): (uuid: SQLOutputValue, id: string) => Gains {
  const known = new Map<SQLOutputValue, Gains>(), read = gainsSince(db);
  return (uuid, id) => {
    let found = known.get(uuid);
    if (!found) known.set(uuid, found = read(uuid, id, 0));
    return found;
  };
}

export const outcomeOf = (row: Record<string, SQLOutputValue>, any: ReadonlySet<number>): AutomationRunOutcome => row.state === 'waiting' || row.state === 'running' ? 'active'
  : row.state === 'done' ? any.has(Number(row.number)) ? 'result' : 'quiet' : row.state as 'skipped' | 'failed' | 'stopped';
