import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { effectiveTaskState, type TaskBaseState } from '@alpacawork/raw';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { UNFINISHED_SQL } from '@alpacawork/runs';
import { CommittedRefusal, withControlWrite, type ControlTx } from '../control/task-transition.js';
import type { RunScope } from './bundle-run-scope.js';
import { bundleVersion } from './bundle-store.js';
import { resultFollowUps } from './result-follow-ups.js';

/**
 * Predicate matching ordinal-0 creation log entries written by an automation run, aligned with the baseline partial
 * index `automation_task_origin`. Callers passing table columns wrap them with unary `+` to strip column affinity so
 * SQLite matches the expression index on `json_extract(...)`.
 */
export const taskOriginForRun = (automation: string, number: string) =>
  `${taskOriginForAutomation(automation)} AND json_extract(l.entry,'$.origin.runNumber')=${number}`;

/** As `taskOriginForRun`, for the tasks of all the automation's runs (the same index's first column). */
const taskOriginForAutomation = (automation: string) =>
  `l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation' ` +
  `AND json_extract(l.entry,'$.origin.automationId')=${automation}`;

/** Reads the numbers of an automation's runs, from the run `since` on, that made a task or asked one for work. */
export function automationRunsWithTasks(db: DatabaseSync): (automationId: string, since: number) => Set<number> {
  const read = db.prepare(`SELECT json_extract(l.entry,'$.origin.runNumber') AS number FROM task_log l WHERE ${taskOriginForAutomation('?')}
      AND json_extract(l.entry,'$.origin.runNumber')>=?
    UNION SELECT json_extract(q.author,'$.runNumber') FROM requests q WHERE q.task_id IS NOT NULL
      AND json_extract(q.author,'$.kind')='automation' AND json_extract(q.author,'$.automationId')=? AND json_extract(q.author,'$.runNumber')>=?`);
  return (automationId, since) => new Set(read.all(automationId, since, automationId, since).map(row => Number(row.number)));
}

/** The tasks an automation created, in one of its runs or in all of them; a task it only asked for work is not one. */
export function automationMadeTaskIds(db: DatabaseSync, automationId: string, runNumber?: number): string[] {
  const rows = db.prepare(`SELECT t.external_id AS task_id FROM task_log l JOIN tasks t ON t.id = l.task_id
    WHERE ${runNumber === undefined ? taskOriginForAutomation('?') : taskOriginForRun('?', '?')}`)
    .all(...runNumber === undefined ? [automationId] : [automationId, runNumber]);
  return rows.map(row => String(row.task_id));
}

/** The last of an automation's runs that asked each of these tasks for work, by the automation and the task. */
export function lastRunAsking(db: DatabaseSync, tasks: ReadonlySet<string>): (automationId: string, task: string) => number {
  const rows = db.prepare(`SELECT q.task_id AS task,json_extract(q.author,'$.automationId') AS automation,max(json_extract(q.author,'$.runNumber')) AS number
    FROM json_each(?) j JOIN requests q ON q.task_id=j.value WHERE json_extract(q.author,'$.kind')='automation' GROUP BY 1,2`).all(JSON.stringify([...tasks]));
  const last = new Map(rows.map(row => [`${row.automation} ${row.task}`, Number(row.number)]));
  return (automationId, task) => last.get(`${automationId} ${task}`) ?? 0;
}

/** The tasks not over yet that an automation, rather than anyone else, last asked for work, by automation. */
export function automationOpenTasksAsked(db: DatabaseSync, read: RunScope): Map<string, string[]> {
  const rows = db.prepare(`SELECT t.external_id AS task,json_extract(q.author,'$.automationId') AS automation
    FROM tasks t JOIN requests q ON q.id=(SELECT own.id FROM requests own WHERE own.task_id=t.external_id AND own.purpose<>'return_continuation'
      ORDER BY own.submitted_at DESC,own.id DESC LIMIT 1)
    WHERE t.lifecycle='active' AND t.kind<>'project' AND t.base_state NOT IN ('done','stopped') AND json_extract(q.author,'$.kind')='automation' AND ${read.owned('t')}
    ORDER BY t.number`).all(read.params);
  const asked = new Map<string, string[]>();
  for (const row of rows) asked.set(String(row.automation), [...asked.get(String(row.automation)) ?? [], String(row.task)]);
  return asked;
}

/** For each of the tasks, the automation that made it, or else the nearest task above it that one made. */
export function automationsBehind(db: DatabaseSync, tasks: ReadonlySet<string>): Map<string, AutomationOrigin> {
  const rows = db.prepare(`WITH RECURSIVE up(task,id,parent_id,height) AS (
      SELECT t.external_id,t.id,t.parent_id,0 FROM json_each(?) j JOIN tasks t ON t.external_id=j.value
      UNION ALL SELECT up.task,p.id,p.parent_id,up.height+1 FROM up JOIN tasks p ON p.id=up.parent_id
    ) SELECT up.task,json_extract(l.entry,'$.origin') AS origin FROM up JOIN task_log l ON l.task_id=up.id
    WHERE l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation' ORDER BY up.height DESC`).all(JSON.stringify([...tasks]));
  // The nearest comes last, so it is the one kept.
  return new Map(rows.map(row => [String(row.task), JSON.parse(String(row.origin)) as AutomationOrigin]));
}

/**
 * Predicate matching automation-authored requests for a run, aligned with partial covering index `requests_automation_run`.
 * Includes all accepted requests regardless of later `delivery_state` (matching code-SDK operation counting).
 */
export const taskRequestForRun = (alias: string, automation: string, number: string) =>
  `${alias}.task_id IS NOT NULL AND json_extract(${alias}.author,'$.kind')='automation' ` +
  `AND json_extract(${alias}.author,'$.automationId')=${automation} ` +
  `AND json_extract(${alias}.author,'$.runNumber')=${number}`;

/** Filter for the live runs that these tasks' events started, that made one of them, or that asked one for work. */
export const automationRunsOnTasks = (alias: string, tasks: readonly string[]): [string, string] => [
  `${alias}.mode='live' AND (${alias}.automation_id,${alias}.number) IN (
    WITH tree(external_id) AS (SELECT value FROM json_each(?))
    SELECT e.automation_id,e.number FROM tree JOIN automation_runs e ON e.task_id=tree.external_id AND e.mode='live'
    UNION SELECT a.id,json_extract(l.entry,'$.origin.runNumber')
      FROM tree JOIN tasks t ON t.external_id=tree.external_id
      JOIN task_log l ON l.task_id=t.id AND l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation'
      JOIN automations a ON a.external_id=json_extract(l.entry,'$.origin.automationId')
    UNION SELECT a.id,json_extract(q.author,'$.runNumber')
      FROM tree JOIN requests q ON q.task_id=tree.external_id AND json_extract(q.author,'$.kind')='automation'
      JOIN automations a ON a.external_id=json_extract(q.author,'$.automationId')
  )`, JSON.stringify(tasks)];

/**
 * Single authoritative check for whether touching or creating tasks fits within `limits.tasksPerRun`.
 * Re-requesting an already-counted task in the same run costs 0 additional slots.
 */
export function hasAutomationTaskBudget(
  touched: ReadonlySet<string>,
  limit: number,
  target: { existingTaskId?: string; additionalCount?: number } = {},
): boolean {
  if (target.existingTaskId !== undefined && touched.has(target.existingTaskId)) return true;
  return touched.size + (target.additionalCount ?? 1) <= limit;
}

/**
 * Single authoritative count of distinct tasks created or requested during one automation run
 * (both code SDK writes and `coordinator.run` CLI writes). Used for `limits.tasksPerRun`.
 */
export function automationRunTouchedTaskIds(db: DatabaseSync, automationId: string, runNumber: number): Set<string> {
  const rows = db.prepare(`SELECT t.external_id AS task_id
    FROM task_log l JOIN tasks t ON t.id = l.task_id
    WHERE ${taskOriginForRun('?', '?')}
    UNION
    SELECT q.task_id FROM requests q
    WHERE ${taskRequestForRun('q', '?', '?')}`).all(automationId, runNumber, automationId, runNumber);
  return new Set(rows.map(row => String(row.task_id)));
}

/**
 * A task that is not over from the last live run that asked any for work (code SDK requests and `coordinator.run` CLI
 * requests alike), a failed one first; runs since that asked for nothing do not hide it. A task whose owner still works
 * is not over, whatever its state: its last reply is yet to come. Single authority for `limits.waitForPrevious`.
 */
export function previousTaskNotOver(db: DatabaseSync, automation: { uuid: string; id: string }): { task: string; failed: boolean } | null {
  const last = db.prepare(`SELECT r.number FROM requests q JOIN automation_runs r
      ON r.automation_id=? AND r.mode='live' AND r.number=json_extract(q.author,'$.runNumber')
    WHERE q.task_id IS NOT NULL AND json_extract(q.author,'$.kind')='automation' AND json_extract(q.author,'$.automationId')=?
    ORDER BY json_extract(q.author,'$.runNumber') DESC LIMIT 1`).get(automation.uuid, automation.id);
  if (!last) return null;
  const row = db.prepare(`SELECT t.external_id AS task,t.base_state='error' AS failed FROM tasks t
    WHERE t.external_id IN (SELECT q.task_id FROM requests q WHERE ${taskRequestForRun('q', '?', '?')})
      AND t.lifecycle='active' AND (t.hold=1 OR t.base_state IN ('todo','doing','error') OR EXISTS(SELECT 1 FROM runs o
        WHERE o.task_id=t.external_id AND o.state IN (${UNFINISHED_SQL}) AND json_extract(o.record,'$.role')='owner'))
    ORDER BY failed DESC,t.number LIMIT 1`).get(automation.id, last.number!);
  return row ? { task: String(row.task), failed: Boolean(row.failed) } : null;
}

/** Distinct task IDs created or requested by one `coordinator.run` call across its Run attempt(s), in chronological order. */
export function coordinatorCallTaskIds(db: DatabaseSync, runIds: readonly string[]): string[] {
  if (!runIds.length) return [];
  const placeholders = runIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT r.task_id FROM (
    SELECT task_id, min(first_at) AS first_at FROM (
      SELECT t.external_id AS task_id, min(l.at) AS first_at
      FROM task_log l JOIN tasks t ON t.id = l.task_id
      WHERE l.ordinal = 0 AND json_extract(l.entry, '$.actor.kind') = 'automation'
        AND json_extract(l.entry, '$.actor.runId') IS NOT NULL
        AND json_extract(l.entry, '$.actor.runId') IN (${placeholders})
      GROUP BY t.external_id
      UNION ALL
      SELECT q.task_id, min(q.submitted_at) AS first_at
      FROM requests q
      WHERE q.task_id IS NOT NULL
        AND json_extract(q.author, '$.kind') = 'automation'
        AND json_extract(q.author, '$.runId') IS NOT NULL
        AND json_extract(q.author, '$.runId') IN (${placeholders})
      GROUP BY q.task_id
    ) GROUP BY task_id
  ) r
  LEFT JOIN tasks t ON t.external_id = r.task_id
  ORDER BY r.first_at, t.number, r.task_id`).all(...runIds, ...runIds);
  return rows.map(row => String(row.task_id));
}

/** Whether a `coordinator.run` Run attempt has already recorded any write (task creation, assignment, comment, or request). */
export function coordinatorRunHasWrites(db: DatabaseSync, runId: string): boolean {
  const logged = db.prepare(`SELECT 1 FROM task_log
    WHERE json_extract(entry, '$.actor.kind') = 'automation'
      AND json_extract(entry, '$.actor.runId') IS NOT NULL
      AND json_extract(entry, '$.actor.runId') = ? LIMIT 1`).get(runId);
  if (logged) return true;
  const requested = db.prepare(`SELECT 1 FROM requests
    WHERE task_id IS NOT NULL
      AND json_extract(author, '$.kind') = 'automation'
      AND json_extract(author, '$.runId') IS NOT NULL
      AND json_extract(author, '$.runId') = ? LIMIT 1`).get(runId);
  return requested !== undefined;
}

export type AutomationRunListTaskRow = {
  automation_id: SQLOutputValue;
  run_number: SQLOutputValue;
  task_id: string;
  title: string | null;
  base_state: SQLOutputValue;
  hold: SQLOutputValue;
  /** Whether its end awaits the person's review. */
  user_requested: SQLOutputValue;
  /** Whether the run asked for work on it, not only created it. */
  requested: SQLOutputValue;
};

/** The task's state now, or null when it was deleted or read without its state. */
export const runListTaskState = (row: AutomationRunListTaskRow) => row.base_state === null ? null
  : effectiveTaskState({ baseState: row.base_state as TaskBaseState, hold: Boolean(row.hold) });

/**
 * Single authoritative task list for a page of automation runs, covering tasks created or requested by both
 * code SDK calls and `coordinator.run` AI Runs, and those created from a follow-up on its result, in chronological order
 * via the partial indexes. A follow-up may create its Task in any project, so a reader held to one gets only that project's.
 */
export function automationRunListTasks(
  db: DatabaseSync,
  page: ReadonlyArray<readonly [SQLOutputValue, SQLOutputValue]>,
  withState: boolean,
  scope: RunScope,
): AutomationRunListTaskRow[] {
  if (!page.length) return [];
  return db.prepare(`WITH page(automation_uuid, number) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
    ),
    refs(automation_uuid, run_number, task_id, at, requested) AS (
      SELECT p.automation_uuid, p.number, t.external_id, l.at, 0
      FROM page p
      CROSS JOIN automations a ON a.id = p.automation_uuid
      CROSS JOIN task_log l ON ${taskOriginForRun('+a.external_id', '+p.number')}
      JOIN tasks t ON t.id = l.task_id
      UNION ALL
      SELECT p.automation_uuid, p.number, q.task_id, q.submitted_at, 1
      FROM page p
      CROSS JOIN automations a ON a.id = p.automation_uuid
      CROSS JOIN requests q ON ${taskRequestForRun('q', '+a.external_id', '+p.number')}
      UNION ALL
      SELECT p.automation_uuid, p.number, t.external_id, l.at, 0
      FROM page p
      CROSS JOIN automations a ON a.id = p.automation_uuid
      CROSS JOIN ${resultFollowUps('+a.external_id', '+p.number')}
      JOIN tasks t ON t.id = l.task_id AND t.lifecycle <> 'deleted'
    )
    SELECT r.automation_uuid AS automation_id, r.run_number, r.task_id,
      CASE WHEN t.lifecycle <> 'deleted' THEN t.title END AS title, t.user_requested, r.requested,
      ${withState
        ? "CASE WHEN t.lifecycle <> 'deleted' THEN t.base_state END AS base_state, CASE WHEN t.lifecycle <> 'deleted' THEN t.hold END AS hold"
        : 'NULL AS base_state, NULL AS hold'}
    FROM (
      SELECT automation_uuid, run_number, task_id, min(at) AS first_at, max(requested) AS requested
      FROM refs
      GROUP BY automation_uuid, run_number, task_id
    ) r
    LEFT JOIN tasks t ON t.external_id = r.task_id
    WHERE ${scope.owned('t')}
    ORDER BY r.automation_uuid, r.run_number, r.first_at, t.number, r.task_id`).all(scope.params, JSON.stringify(page)) as AutomationRunListTaskRow[];
}

/**
 * SQL predicate for `pruneBundleHistory`: whether an automation run still has any active non-terminal task created
 * or requested by that run (both code SDK and `coordinator.run` AI Runs).
 */
export const automationRunHasActiveTaskSql = (automationUuidExpr: string, runNumberExpr: string) => `(
  EXISTS(
    SELECT 1 FROM automations a
    CROSS JOIN task_log l ON ${taskOriginForRun('+a.external_id', `+${runNumberExpr}`)}
    JOIN tasks t ON t.id = l.task_id
    WHERE a.id = ${automationUuidExpr} AND t.lifecycle = 'active' AND t.base_state NOT IN ('done', 'stopped')
  ) OR EXISTS(
    SELECT 1 FROM automations a
    CROSS JOIN requests q ON ${taskRequestForRun('q', '+a.external_id', `+${runNumberExpr}`)}
    JOIN tasks t ON t.external_id = q.task_id
    WHERE a.id = ${automationUuidExpr} AND t.lifecycle = 'active' AND t.base_state NOT IN ('done', 'stopped')
  )
)`;

/**
 * Persists one `tasksPerRun` refusal counter increment on the reserved `coordinator.run` operation record
 * inside the caller's active write transaction.
 */
export function recordCoordinatorLimitRefusal(
  db: DatabaseSync,
  target: { automationId: string; runNumber: number; operationId: string },
): void {
  db.prepare(`UPDATE automation_operation_data
    SET data = json_set(data, '$.refusedByLimit', coalesce(json_extract(data, '$.refusedByLimit'), 0) + 1)
    WHERE operation_id = ?`).run(target.operationId);
  touch(db, { kind: 'automation', id: target.automationId });
  touch(db, { kind: 'automation_run', id: JSON.stringify([target.automationId, target.runNumber]) });
}

/** Reads the accumulated `tasksPerRun` refusal count recorded during a `coordinator.run` operation. */
export function readCoordinatorLimitRefusals(db: DatabaseSync, operationId: string): number {
  const row = db.prepare(`SELECT coalesce(json_extract(data, '$.refusedByLimit'), 0) AS refused
    FROM automation_operation_data WHERE operation_id = ?`).get(operationId);
  return Number(row?.refused ?? 0);
}

/** Reads the canonical automation origin and `tasksPerRun` limit for a running `automation_coordinator_run`. */
function readCoordinatorRunContext(
  db: DatabaseSync,
  caller: { automationUuid: string; automationId: string; revision: number; runNumber: number },
): { origin: AutomationOrigin; tasksPerRun: number } {
  const row = db.prepare(`SELECT a.name, r.digest, r.mode
    FROM automations a JOIN automation_runs r ON r.automation_id = a.id
    WHERE a.id = ? AND r.number = ?`).get(caller.automationUuid, caller.runNumber);
  if (!row) throw new Error(`Missing automation run record for ${caller.automationId}#${caller.runNumber}`);
  const digest = String(row.digest);
  const version = bundleVersion(db, caller.automationUuid, digest);
  const origin: AutomationOrigin = {
    automationId: caller.automationId,
    revision: caller.revision,
    runNumber: caller.runNumber,
    digest,
    name: String(row.name),
    ...(String(row.mode) === 'trial' ? { trial: true as const } : {}),
  };
  return { origin, tasksPerRun: version.config.limits.tasksPerRun ?? 0 };
}

/**
 * Single authoritative write wrapper for `coordinator.run` CLI operations subject to `limits.tasksPerRun`.
 * Runs optional pre-budget validation inside the control transaction, checks remaining budget, and when exceeded
 * commits the refusal counter increment and throws `CommittedRefusal` with the typed `automation_tasks_per_run_limit` reason.
 */
export function withCoordinatorTaskBudget<T>(
  root: string,
  caller: { automationUuid: string; automationId: string; revision: number; runNumber: number; operationId: string },
  options: {
    existingTaskId?: string;
    additionalCount?: number;
    task?: string;
    beforeBudget?: (tx: ControlTx, db: DatabaseSync) => void;
  },
  work: (tx: ControlTx, db: DatabaseSync, context: { origin: AutomationOrigin; tasksPerRun: number }) => T,
): T {
  const outcome = withControlWrite(root, (tx, db) => {
    options.beforeBudget?.(tx, db);
    const context = readCoordinatorRunContext(db, caller);
    const touched = automationRunTouchedTaskIds(db, caller.automationId, caller.runNumber);
    if (!hasAutomationTaskBudget(touched, context.tasksPerRun, options)) {
      recordCoordinatorLimitRefusal(db, caller);
      return { refused: true as const, limit: context.tasksPerRun };
    }
    return { refused: false as const, value: work(tx, db, context) };
  });
  if (outcome.refused) {
    throw new CommittedRefusal(
      PROBLEM_CODE.automaticLimit,
      'Automation run reached its task limit (tasksPerRun)',
      options.task !== undefined ? { task: options.task } : undefined,
      { reason: { kind: 'automation_tasks_per_run_limit', limit: outcome.limit } },
    );
  }
  return outcome.value;
}
