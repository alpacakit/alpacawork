import type { DatabaseSync } from 'node:sqlite';
import type { AutomationResultChoice, AutomationResults, AutomationRunDelivery } from '@alpacawork/contract/automation-program';
import { touch } from '@alpacawork/db';
import { automationRunListTasks, runListTaskState } from './automation-task-records.js';
import { bundleRunScope, type RunScope } from './bundle-run-scope.js';
import type { BundleAutomation } from './bundle-store.js';

type Settled = { live: boolean; state: string; report?: string; notify?: boolean };

/**
 * How a settled run's result reaches the person, decided once when it ends. A task the run handed work to that awaits
 * the person's review tells them itself, so the run stays quiet about it.
 */
export function runDelivery(db: DatabaseSync, key: { uuid: string; number: number }, run: Settled): AutomationRunDelivery | null {
  if (!run.live || run.state !== 'done') return null;
  if (automationRunListTasks(db, [[key.uuid, key.number]], false, bundleRunScope(null)).some(task => task.requested && task.user_requested)) return 'task';
  return run.notify ? 'urgent' : run.report ? 'list' : null;
}

/** Whether `r`, joined to its automation's `automation_results` row `s` (absent: the defaults), is still unopened. */
const UNREAD = `r.delivery IN ('list','urgent') AND r.number>coalesce(s.read_run,0)`;

/**
 * What the automations tab shows for each automation: its latest result, and how many the person has not opened.
 * Without statistics SQLite would walk every run by primary key to find the latest result, so the index is named.
 */
export function automationResults(db: DatabaseSync, uuids: string, scope: RunScope): Map<string, AutomationResults> {
  const rows = db.prepare(`WITH listed AS (
      SELECT a.id,coalesce(s.choice,'urgent') AS choice,
        CASE WHEN coalesce(s.choice,'urgent')<>'history' THEN (SELECT r.number FROM automation_runs r INDEXED BY automation_run_delivery
          WHERE r.automation_id=a.id AND r.delivery IS NOT NULL AND ${scope.owned('r')} ORDER BY r.number DESC LIMIT 1) END AS latest,
        CASE WHEN coalesce(s.choice,'urgent')<>'history' THEN (SELECT count(*) FROM automation_runs r
          WHERE r.automation_id=a.id AND ${UNREAD} AND ${scope.owned('r')}) ELSE 0 END AS unread
      FROM json_each(?) i JOIN automations a ON a.id=i.value LEFT JOIN automation_results s ON s.automation_id=a.id
    ) SELECT listed.*,r.finished_at,r.summary FROM listed
    LEFT JOIN automation_runs r ON r.automation_id=listed.id AND r.number=listed.latest`).all(scope.params, uuids);
  const tasks = new Map<string, NonNullable<AutomationResults['latest']>['tasks']>();
  for (const task of automationRunListTasks(db, rows.filter(row => row.latest !== null).map(row => [row.id!, row.latest!] as const), true, scope)) {
    const id = String(task.automation_id);
    tasks.set(id, [...tasks.get(id) ?? [], { id: task.task_id, title: task.title ?? '', state: runListTaskState(task) }]);
  }
  return new Map(rows.map(row => [String(row.id), {
    choice: row.choice as AutomationResultChoice, unread: Number(row.unread),
    latest: row.latest === null ? null : { run: Number(row.latest), at: String(row.finished_at),
      summary: row.summary === null ? null : String(row.summary), tasks: tasks.get(String(row.id)) ?? [] },
  }]));
}

/** The first unopened urgent result of each automation: until it is opened, the ones after it do not notify again. */
export const urgentResults = (db: DatabaseSync) => db.prepare(`SELECT a.external_id,a.name,r.number,r.summary,r.finished_at
  FROM automations a LEFT JOIN automation_results s ON s.automation_id=a.id
  JOIN automation_runs r ON r.automation_id=a.id AND r.number=(SELECT min(r.number) FROM automation_runs r
    WHERE r.automation_id=a.id AND ${UNREAD} AND r.delivery='urgent')
  WHERE a.deleted=0 AND coalesce(s.choice,'urgent')='urgent'`).all();

/** Opening a result reads it and every earlier one. */
export function readAutomationResults(db: DatabaseSync, automation: BundleAutomation, run: number): void {
  const changed = db.prepare(`INSERT INTO automation_results(automation_id,read_run)
    SELECT ?,max(number) FROM automation_runs WHERE automation_id=? AND number<=? HAVING max(number) IS NOT NULL
    ON CONFLICT(automation_id) DO UPDATE SET read_run=excluded.read_run WHERE excluded.read_run>read_run`)
    .run(automation.uuid, automation.uuid, run).changes;
  if (changed) touch(db, { kind: 'automation', id: automation.id });
}

/** Results that came while they were kept off the list are not news once it is back. */
export function chooseAutomationResults(db: DatabaseSync, automation: BundleAutomation, choice: AutomationResultChoice): void {
  db.prepare(`INSERT INTO automation_results(automation_id,choice) VALUES (?,?)
    ON CONFLICT(automation_id) DO UPDATE SET choice=excluded.choice,
      read_run=CASE WHEN choice='history' THEN coalesce((SELECT max(number) FROM automation_runs r WHERE r.automation_id=excluded.automation_id),0)
        ELSE read_run END`).run(automation.uuid, choice);
  touch(db, { kind: 'automation', id: automation.id });
}
