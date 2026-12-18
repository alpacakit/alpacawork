/** Database facts and authorization on the entry's own connection. Pure permission rules live in contract. */
import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { RunStore } from '@alpacawork/runs';
import type { TaskActor, TaskKind, TaskState, TaskBaseState } from '@alpacawork/raw';
import { ACTIONS, actsOf, decide, isAutomationAiCaller, type Caller, type Action, type Decision, type Quote, type Row, type Seat, type TaskFacts, type Facts } from '@alpacawork/contract/command-access';
import { hasOpenUserQuestion } from '@alpacawork/raw/questions';
import { loanFor } from './request-loans.js';
import { returnFacts, taskFactsOf, taskFailure, userControlsWork, userWorkRequests } from './return-rules.js';
import { projectsAbove, readTask } from './task-store.js';
export * from '@alpacawork/contract/command-access';

/**
 * What an entry names: the Task acted on and optional words and screen Request to record.
 */
export type Target = { task: string | null; quote: Quote | null; message?: string; isInstalledAddon?: Facts['isInstalledAddon'] };
/** A file write's grant: the actor decided for it and the Task whose files it may write. */
export type AuthorizedWriter = { actor: TaskActor; task: string };

/** The owning project, including a root task's own scope. */
export const projectIdOf = (task: string) => `coalesce(${task}.project_task_id, ${task}.id)`;

/** One Task's facts as the table reads them, on the entry's connection. */
function taskFacts(db: DatabaseSync, id: string): TaskFacts {
  const row = db.prepare(`SELECT t.id, t.kind, t.state, t.base_state, t.hold, t.user_requested, parent.external_id AS parent_id,
      project.external_id AS project, json_extract(l.entry, '$.origin.automationId') AS origin_automation_id
    FROM tasks t
    LEFT JOIN tasks parent ON parent.id = t.parent_id
    JOIN tasks project ON project.id = ${projectIdOf('t')}
    LEFT JOIN task_log l ON l.task_id = t.id AND l.ordinal = 0
    WHERE t.external_id = ?`).get(id);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: id }, { reason: { kind: 'task_does_not_exist' } });
  const kind = String(row.kind) as TaskKind, state = String(row.state) as TaskState;
  const parentId = row.parent_id === null ? null : String(row.parent_id), project = String(row.project);
  const originAutomationId = typeof row.origin_automation_id === 'string' ? row.origin_automation_id : null;
  // A task belongs to its parent when that is a project (TaskRepository.create).
  return { id, kind, parentId, project, state,
    userRequested: Number(row.user_requested) === 1, baseState: String(row.base_state) as TaskBaseState, hold: Boolean(row.hold),
    originAutomationId };
}

/** A Task's facts as a state report reads them: with whether the user has an open question on it. */
export function reportTaskFacts(db: DatabaseSync, id: string): TaskFacts {
  const task = taskFacts(db, id);
  task.openUserQuestion = hasOpenUserQuestion(readTask(db, task.id, 'none').meta.log);
  return task;
}

/**
 * Reads the facts on `db`, the entry's own connection (in a write, writeOperationAsync's; it opens no other), and
 * decides; throws the refusal. A Run's own Task is always read, so that it acts and reads only in its project, and
 * only as its hold lets it. A file write returns its AuthorizedWriter, which FileJournal and task-files take.
 * server.ts's write, screen, file, coordinator, quiesce and config entries and the admin entries call it.
 */
export function authorize(db: DatabaseSync, caller: Caller, action: Extract<Action, { name: 'file.write' }>,
  target: Target): AuthorizedWriter;
export function authorize(db: DatabaseSync, caller: Caller, action: Action, target: Target): Decision;
export function authorize(db: DatabaseSync, caller: Caller, action: Action, target: Target): Decision | AuthorizedWriter {
  const task = target.task === null ? null : action.name === 'task.report' ? reportTaskFacts(db, target.task) : taskFacts(db, target.task);
  const own = caller.kind !== 'run' ? null : task !== null && caller.taskId === task.id ? task : taskFacts(db, caller.taskId);
  // Facts only some seats read are read only for an act that grants those seats.
  const grants = (seat: Seat) => actsOf(action, task, caller).some(act => (ACTIONS[act] as Row).grants.some(([granted]) => granted === seat));
  if (task && own && own.id !== task.id && own.project === task.project) {
    if (own.kind === 'project' && task.parentId === own.id && grants('parent')) task.parentManages = !projectWorkBelongsToUser(db, task);
    if (task.parentId !== own.id && grants('borrower') && loanFor(db, own.id, task.id)) task.lentTo = [own.id];
  }
  const runProject = isAutomationAiCaller(caller) ? caller.projectId : own?.project ?? null;
  const decision = decide(caller, action, { task, runProject,
    runProjectsAbove: runProject === null ? [] : projectsAbove(db, runProject), runState: own?.state ?? null,
    quote: target.quote, message: target.message, isInstalledAddon: target.isInstalledAddon });
  if (decision instanceof Problem) throw decision;
  if (action.name !== 'file.write') return decision;
  if (target.task === null || decision.readOnly) throw new Error('A file write names the Task whose files it writes');
  return { actor: decision.actor, task: target.task };
}

/** Whether the user directs a top Task's work (`userControlsWork`), from the user's Requests that decide it. */
function projectWorkBelongsToUser(db: DatabaseSync, task: TaskFacts): boolean {
  if (task.userRequested) return true;
  const { meta } = readTask(db, task.id, 'none');
  const failure = task.baseState === 'error' ? taskFailure(meta.log) : undefined;
  const ids = userWorkRequests(meta.log, failure?.id);
  if (!ids.length) return false;
  const store = new RunStore('', { busyTimeoutMs: 0 }, true, db);
  try {
    const requests = [...store.getRequests(ids).values()];
    const runs = store.getMany(requests.flatMap(request => request.runId ?? []));
    const responsible = db.prepare('SELECT 1 FROM placements WHERE task_id=? AND ended_at IS NULL AND responsible=1').get(task.id) !== undefined;
    return userControlsWork(task.id, failure?.id, requests, returnFacts([taskFactsOf(meta, responsible)], runs.values()));
  } finally { store.close(); }
}
