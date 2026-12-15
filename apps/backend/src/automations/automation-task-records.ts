import type { DatabaseSync } from 'node:sqlite';
import { ControlStore, touch } from '@alpacawork/db';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { bundleVersion } from './bundle-store.js';

export const taskOriginForRun = (automation: string, number: string) => `l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation'
  AND json_extract(l.entry,'$.origin.automationId')=${automation} AND json_extract(l.entry,'$.origin.runNumber')=${number}`;

/**
 * Single authoritative count of distinct tasks created or requested during one automation run
 * (both code SDK writes and `coordinator.run` CLI writes). Used for `limits.tasksPerRun`.
 */
export function automationRunTouchedTaskIds(db: DatabaseSync, automationId: string, runNumber: number): Set<string> {
  const rows = db.prepare(`SELECT t.external_id AS task_id
    FROM tasks t JOIN task_log l ON l.task_id = t.id
    WHERE ${taskOriginForRun('?', '?')}
    UNION
    SELECT task_id FROM requests
    WHERE task_id IS NOT NULL AND delivery_state <> 'aborted'
      AND json_extract(author, '$.kind') = 'automation'
      AND json_extract(author, '$.automationId') = ?
      AND json_extract(author, '$.runNumber') = ?`).all(automationId, runNumber, automationId, runNumber);
  return new Set(rows.map(row => String(row.task_id)));
}

/**
 * Single authoritative list of distinct tasks requested during one automation run
 * (both code SDK requests and `coordinator.run` CLI requests). Used for `limits.waitForPrevious`.
 */
export function automationRunRequestedTaskIds(db: DatabaseSync, automationId: string, runNumber: number): Set<string> {
  const rows = db.prepare(`SELECT DISTINCT task_id FROM requests
    WHERE task_id IS NOT NULL AND delivery_state <> 'aborted'
      AND json_extract(author, '$.kind') = 'automation'
      AND json_extract(author, '$.automationId') = ?
      AND json_extract(author, '$.runNumber') = ?`).all(automationId, runNumber);
  return new Set(rows.map(row => String(row.task_id)));
}

/** Distinct task IDs created or requested by one `coordinator.run` call across its Run attempt(s). */
export function coordinatorCallTaskIds(db: DatabaseSync, runIds: readonly string[]): string[] {
  if (!runIds.length) return [];
  const placeholders = runIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT task_id FROM (
    SELECT t.external_id AS task_id, min(l.rowid) AS ord
    FROM tasks t JOIN task_log l ON l.task_id = t.id
    WHERE l.ordinal = 0 AND json_extract(l.entry, '$.actor.kind') = 'automation'
      AND json_extract(l.entry, '$.actor.runId') IN (${placeholders})
    GROUP BY t.external_id
    UNION ALL
    SELECT task_id, min(rowid) AS ord
    FROM requests
    WHERE task_id IS NOT NULL AND delivery_state <> 'aborted'
      AND json_extract(author, '$.kind') = 'automation'
      AND json_extract(author, '$.runId') IN (${placeholders})
    GROUP BY task_id
  ) GROUP BY task_id ORDER BY min(ord), task_id`).all(...runIds, ...runIds);
  return rows.map(row => String(row.task_id));
}

/** Whether a `coordinator.run` Run attempt has already recorded any write (task creation, assignment, comment, or request). */
export function coordinatorRunHasWrites(db: DatabaseSync, runId: string): boolean {
  const logged = db.prepare(`SELECT 1 FROM task_log
    WHERE json_extract(entry, '$.actor.kind') = 'automation' AND json_extract(entry, '$.actor.runId') = ? LIMIT 1`).get(runId);
  if (logged) return true;
  const requested = db.prepare(`SELECT 1 FROM requests
    WHERE task_id IS NOT NULL AND delivery_state <> 'aborted'
      AND json_extract(author, '$.kind') = 'automation' AND json_extract(author, '$.runId') = ? LIMIT 1`).get(runId);
  return requested !== undefined;
}

/** Persists one `tasksPerRun` refusal counter increment on the reserved `coordinator.run` operation record. */
export function recordCoordinatorLimitRefusal(
  root: string,
  target: { automationId: string; runNumber: number; operationId: string },
): void {
  const control = new ControlStore(root);
  try {
    control.write(db => {
      db.prepare(`UPDATE automation_operation_data
        SET data = json_set(data, '$.refusedByLimit', coalesce(json_extract(data, '$.refusedByLimit'), 0) + 1)
        WHERE operation_id = ?`).run(target.operationId);
      touch(db, { kind: 'automation', id: target.automationId });
      touch(db, { kind: 'automation_run', id: JSON.stringify([target.automationId, target.runNumber]) });
    });
  } finally {
    control.close();
  }
}

/** Reads the accumulated `tasksPerRun` refusal count recorded during a `coordinator.run` operation. */
export function readCoordinatorLimitRefusals(db: DatabaseSync, operationId: string): number {
  const row = db.prepare(`SELECT coalesce(json_extract(data, '$.refusedByLimit'), 0) AS refused
    FROM automation_operation_data WHERE operation_id = ?`).get(operationId);
  return Number(row?.refused ?? 0);
}

/** Reads the canonical automation origin and `tasksPerRun` limit for a running `automation_coordinator_run`. */
export function readCoordinatorRunContext(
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
