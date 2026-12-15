/**
 * Automation SDK read operations (`tasks.get`, `tasks.list`, `runs.get`) and shared preview/authorization helpers.
 * Reuses the single authoritative Owners for waitingFor (`waiting-for.ts`), write eligibility (`automationTaskWriteConflict`),
 * run carrier traversal (`carrierOf`), bounded run replies (`boundedRunText`), and caller read permissions (`authorize`).
 */
import type { DatabaseSync } from 'node:sqlite';
import { addAnalysisDays } from '@alpacawork/contract/analysis';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import {
  automationTaskListCursorSchema, type AutomationOperationInput, type SdkRun, type SdkRunDetail,
  type SdkTask, type SdkTaskDetail,
} from '@alpacawork/contract/automation-program';
import { isReviewMark, questionText, runIdSchema, type FieldItem } from '@alpacawork/contract';
import { carrierOf, isAutomationRun, isTaskRun, type AutomationRunRecord, type ReadRunRecord } from '@alpacawork/contract/run';
import { openQuestions, type TaskBaseState, type TaskLog } from '@alpacawork/raw';
import { RunStore } from '@alpacawork/runs';
import { TALLY_VERSION } from '../agents/adapters/tally.js';
import { readAgentsSettings } from '../agents-settings.js';
import { defaultAiStack, defaultCoordinatorAiStack } from '../ai-stack.js';
import { calendar, endOfDay } from '../analysis/calendar.js';
import type { Caller } from '../control/authorize.js';
import { placedLaunchModel } from '../control/placement-launch-values.js';
import { questionApplicable } from '../control/question-rules.js';
import { TASK_RECORD_COLUMNS, TASK_RECORD_JOINS, taskEvent } from '../control/task-history.js';
import { withWaitingForPoint, waitingForOf, type TaskReadPoint } from '../control/waiting-for.js';
import { boundedRunText } from '../runs/view.js';
import {
  automationTaskWriteConflict, evaluateAutomationTaskWrite, externalTaskCanRequest, publicOrigin,
  type AutomationTaskRow,
} from './automation-task.js';
import { AlpacaworkError, type BundleJson } from './bundle-ipc.js';
import type { BundleOperationContext } from './bundle-operations.js';
import { authorizePreviewRead, type BundleProjectRef } from './bundle-run-scope.js';
import { automationLocalDay } from './bundle-store.js';

export type PreviewTaskOverlay = {
  created: boolean;
  title: string;
  projectId: string | null;
  awaitReview: boolean;
  requested: boolean;
  stopped: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  owner: SdkTaskDetail['owner'];
  lastRun: SdkRun | null;
};

const hasPreview = (ctx: BundleOperationContext) => 'previewId' in ctx.target;

function bounded(text: string, limit: number): { shortened: string; truncated: boolean } {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return { shortened: text, truncated: false };
  let end = limit;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { shortened: bytes.subarray(0, end).toString('utf8'), truncated: true };
}

function isoDate(value: unknown): string {
  return new Date(String(value)).toISOString();
}

function mapRunState(state: ReadRunRecord['state']): SdkRun['state'] {
  if (state === 'cancelled' || state === 'joined') return 'stopped';
  return state;
}

function toSdkRun(requestedId: string, actual: ReadRunRecord | AutomationRunRecord): SdkRun {
  const { modelId, effort } = launchModelAndEffort(actual.launch);
  return {
    id: requestedId,
    actualRunId: actual.id,
    taskId: isTaskRun(actual) ? actual.task : null,
    state: mapRunState(actual.state),
    reason: actual.reason ?? null,
    agent: actual.agent,
    model: modelId,
    effort,
    startedAt: actual.started_at ? isoDate(actual.started_at) : null,
    endedAt: actual.ended_at ? isoDate(actual.ended_at) : null,
    preview: false,
  };
}

function resolvePreviewAiChoice(
  root: string,
  ctx: BundleOperationContext,
  inputAi: unknown,
  fallbackOwner: SdkTaskDetail['owner'],
  coordinator = false,
): NonNullable<SdkTaskDetail['owner']> {
  const declared = ctx.config.uses?.ai;
  if (typeof inputAi === 'string' && declared && Object.hasOwn(declared, inputAi)) {
    const choice = declared[inputAi]!;
    return { agent: choice.agent, model: choice.model ?? null, effort: choice.effort ?? null };
  }
  if (Array.isArray(inputAi)) {
    for (const alias of inputAi) {
      if (typeof alias === 'string' && declared && Object.hasOwn(declared, alias)) {
        const choice = declared[alias]!;
        return { agent: choice.agent, model: choice.model ?? null, effort: choice.effort ?? null };
      }
    }
  }
  if (fallbackOwner) return fallbackOwner;
  const settings = readAgentsSettings(root);
  if (settings.ok) {
    const first = (coordinator ? defaultCoordinatorAiStack(settings.config) : defaultAiStack(settings.config))[0];
    if (first) {
      const adapter = settings.config.agents[first.agent]?.adapter ?? null;
      const { modelId, effort } = launchModelAndEffort({ adapter, values: first.values });
      return { agent: first.agent, model: modelId, effort };
    }
  }
  return { agent: 'default', model: null, effort: null };
}

function resolvePreviewProjectId(ctx: BundleOperationContext, inputProjectId: unknown): string {
  if (typeof inputProjectId === 'string') return inputProjectId;
  if (ctx.scopeProject) return ctx.scopeProject.id;
  if (ctx.project) return ctx.project.id;
  return 'P1';
}

export function readPreviewTaskOverlay(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  taskId: string,
): PreviewTaskOverlay | null {
  if (!('previewId' in ctx.target)) return null;
  const rows = db.prepare(`SELECT o.name, o.at, d.data FROM automation_operations o
    JOIN automation_operation_data d ON d.operation_id=o.id
    WHERE o.preview_id=? AND o.outcome='done'
      AND o.name IN ('tasks.create','tasks.createAndRequest','tasks.request','tasks.stop')
      AND json_extract(d.data,'$.result.taskId')=?
    ORDER BY o.ordinal, o.id`).all(ctx.target.previewId, taskId);
  if (!rows.length) return null;
  let created = false;
  let title = '';
  let projectId: string | null = null;
  let awaitReview = false;
  let requested = false;
  let stopped = false;
  let createdAt: string | null = null;
  let updatedAt: string | null = null;
  let owner: SdkTaskDetail['owner'] = null;
  let lastRun: SdkRun | null = null;
  for (const row of rows) {
    const at = isoDate(row.at);
    updatedAt = at;
    const data = JSON.parse(String(row.data)) as { input?: Record<string, unknown>; result?: Record<string, unknown> };
    if (row.name === 'tasks.create' || row.name === 'tasks.createAndRequest') {
      created = true;
      createdAt ??= at;
      title = typeof data.input?.title === 'string' ? data.input.title : '';
      projectId = resolvePreviewProjectId(ctx, data.input?.projectId);
      awaitReview = Boolean(data.input?.awaitReview);
      if (row.name === 'tasks.createAndRequest') {
        requested = true;
        const ai = resolvePreviewAiChoice(root, ctx, data.input?.ai, owner);
        owner = ai;
        const runId = typeof data.result?.runId === 'string' ? data.result.runId : null;
        if (runId) {
          lastRun = {
            id: runId, actualRunId: runId, taskId, state: 'queued', reason: null,
            agent: ai.agent, model: ai.model, effort: ai.effort,
            startedAt: null, endedAt: null, preview: true,
          };
        }
      }
    } else if (row.name === 'tasks.request') {
      requested = true;
      const ai = resolvePreviewAiChoice(root, ctx, data.input?.ai, owner);
      owner ??= ai;
      const runId = typeof data.result?.runId === 'string' ? data.result.runId : null;
      if (runId) {
        lastRun = {
          id: runId, actualRunId: runId, taskId, state: 'queued', reason: null,
          agent: ai.agent, model: ai.model, effort: ai.effort,
          startedAt: null, endedAt: null, preview: true,
        };
      }
    } else if (row.name === 'tasks.stop') {
      stopped = true;
    }
  }
  return { created, title, projectId, awaitReview, requested, stopped, createdAt, updatedAt, owner, lastRun };
}

function readPreviewTask(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  taskId: string,
): SdkTaskDetail | null {
  if (!hasPreview(ctx) || !/^preview-\d+$/.test(taskId)) return null;
  const overlay = readPreviewTaskOverlay(root, db, ctx, taskId);
  if (!overlay?.created) return null;
  const { automation } = ctx;
  const now = new Date().toISOString();
  const origin = automation ? { automationId: automation.id, name: automation.name, runNumber: 1 } : null;
  return {
    id: taskId,
    projectId: overlay.projectId ?? resolvePreviewProjectId(ctx, undefined),
    parentId: null,
    title: overlay.title,
    state: overlay.stopped ? 'stopped' : 'todo',
    held: false,
    waitingFor: null,
    userRequested: overlay.awaitReview,
    origin,
    createdAt: overlay.createdAt ?? now,
    updatedAt: overlay.updatedAt ?? overlay.createdAt ?? now,
    preview: true,
    owner: overlay.owner,
    lastRun: overlay.lastRun,
    canRequest: automationTaskWriteConflict({
      lifecycle: 'active',
      baseState: overlay.stopped ? 'stopped' : 'todo',
      hold: false,
      userRequested: overlay.awaitReview,
      openUserQuestion: false,
    }, 'instruction') === null,
    report: null,
    question: null,
    values: {},
    records: [],
    skills: null,
  };
}

function readPreviewRun(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  runId: string,
): SdkRunDetail | null {
  if (!('previewId' in ctx.target) || !/^preview-run-\d+$/.test(runId)) return null;
  const row = db.prepare(`SELECT o.name, d.data FROM automation_operations o
    JOIN automation_operation_data d ON d.operation_id=o.id
    WHERE o.preview_id=? AND o.outcome='done'
      AND o.name IN ('tasks.createAndRequest','tasks.request','coordinator.run')
      AND json_extract(d.data,'$.result.runId')=?
    ORDER BY o.ordinal, o.id LIMIT 1`).get(ctx.target.previewId, runId);
  if (!row) return null;
  const data = JSON.parse(String(row.data)) as { input?: Record<string, unknown>; result?: Record<string, unknown> };
  const isCoordinatorPreview = row.name === 'coordinator.run';
  const taskId = isCoordinatorPreview ? null : (typeof data.result?.taskId === 'string' ? data.result.taskId : null);
  let existingOwner: SdkTaskDetail['owner'] = null;
  if (taskId) {
    const overlay = readPreviewTaskOverlay(root, db, ctx, taskId);
    existingOwner = overlay?.owner ?? null;
    if (!existingOwner && !/^preview-\d+$/.test(taskId)) {
      const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
      try {
        const snapshot = store.snapshot(undefined, [taskId]);
        const responsible = snapshot.placements.find(p => p.active && p.responsible && p.taskId === taskId);
        if (responsible) {
          existingOwner = { agent: responsible.profileKey, model: null, effort: null };
        }
      } finally {
        store.close();
      }
    }
  }
  const ai = resolvePreviewAiChoice(root, ctx, data.input?.ai, existingOwner, isCoordinatorPreview);
  return {
    id: runId,
    actualRunId: runId,
    taskId,
    state: 'queued',
    reason: null,
    agent: ai.agent,
    model: ai.model,
    effort: ai.effort,
    startedAt: null,
    endedAt: null,
    preview: true,
    automation: isCoordinatorPreview
      ? { automationId: ctx.automation?.id ?? null, runNumber: null, kind: 'coordinator' }
      : null,
    reply: null,
    replyStatus: 'pending',
  };
}

const recordKind = (record: TaskLog): SdkTaskDetail['records'][number]['kind'] | null => {
  switch (record.kind) {
    case 'reported': return record.toState === null && record.stage === undefined ? 'comment' : 'report';
    case 'asked': return 'question';
    case 'answered': return 'answer';
    case 'review_sent_back': return 'send_back';
    case 'review_approved': return 'accept';
    default: return null;
  }
};

function taskRecords(db: DatabaseSync, taskUuid: string): SdkTaskDetail['records'] {
  const rows = db.prepare(`SELECT ${TASK_RECORD_COLUMNS},x.text AS answer_body,q.body AS request_body FROM task_log l
    ${TASK_RECORD_JOINS} LEFT JOIN log_texts x ON x.log_id=l.id
    WHERE l.task_id=? AND (l.kind IN ('reported','asked','answered','review_approved') OR q.purpose IN ('review_send_back','instruction') AND json_extract(q.author,'$.kind')<>'automation')
    ORDER BY l.ordinal DESC LIMIT 50`).all(taskUuid);
  return rows.flatMap(row => {
    const record = taskEvent(row, null), kind = row.purpose === 'instruction' ? 'instruction' : recordKind(record);
    if (!kind) return [];
    const by = record.actor.kind === 'automation' ? 'automation' : record.actor.kind === 'placement' ? 'ai' : 'human';
    let body = kind === 'answer' ? row.answer_body : (kind === 'send_back' || kind === 'instruction') ? row.request_body : record.description;
    if (kind === 'question' && record.decide)
      body = [record.description, questionText(record.decide as FieldItem[])].filter(Boolean).join('\n\n');
    const { shortened, truncated } = bounded(typeof body === 'string' ? body : record.description ?? '', 16_384);
    return [{ at: new Date(record.at).toISOString(), by, kind, title: record.title ?? '', description: shortened, truncated }];
  });
}

function taskSkills(db: DatabaseSync, taskId: string): SdkTaskDetail['skills'] {
  const rows = db.prepare(`SELECT s.names,s.state FROM runs r LEFT JOIN analysis_run_skills s ON s.run_id=r.id AND s.parser_version=?
    WHERE r.task_id=? AND json_extract(r.record,'$.pids.agent') IS NOT NULL`).all(TALLY_VERSION, taskId);
  const observed = rows.filter(row => typeof row.names === 'string');
  if (!observed.length) return null;
  return {
    names: [...new Set(observed.flatMap(row => JSON.parse(String(row.names)) as string[]))].sort(),
    complete: rows.every(row => row.state === 'complete'),
  };
}

function latestCompletionReport(log: readonly TaskLog[]): SdkTaskDetail['report'] {
  for (let index = log.length - 1; index >= 0; index--) {
    const entry = log[index]!;
    if (isReviewMark(entry) || (entry.kind === 'reported' && entry.toState === 'done' &&
      (entry.stage?.action === 'report_done' || entry.stage === undefined))) {
      return {
        at: new Date(entry.at).toISOString(),
        title: entry.title ?? '',
        description: entry.description ?? '',
      };
    }
  }
  return null;
}

const taskRowColumns = `t.id, t.external_id, t.kind, t.number, t.title, t.base_state, t.hold, t.lifecycle,
  t.user_requested, t.parent_id, t.project_task_id, t.created_at, t.updated_at,
  proj.external_id AS project_external_id, parent.external_id AS parent_external_id,
  json_extract(l.entry,'$.origin') AS origin`;
const taskRowJoins = `JOIN tasks proj ON proj.id = t.project_task_id
  LEFT JOIN tasks parent ON parent.id = t.parent_id
  LEFT JOIN task_log l ON l.task_id = t.id AND l.ordinal = 0`;

function toSdkTaskSummary(
  row: Record<string, unknown>,
  waitingFor: SdkTask['waitingFor'],
): SdkTask {
  const directUnderProject = row.parent_id === row.project_task_id;
  return {
    id: String(row.external_id),
    projectId: String(row.project_external_id),
    parentId: directUnderProject || row.parent_external_id === null ? null : String(row.parent_external_id),
    title: String(row.title),
    state: String(row.base_state) as TaskBaseState,
    held: Boolean(row.hold),
    waitingFor,
    userRequested: Boolean(row.user_requested),
    origin: publicOrigin(row.origin),
    createdAt: isoDate(row.created_at),
    updatedAt: isoDate(row.updated_at),
    preview: false,
  };
}

function readScopedTaskRow(
  db: DatabaseSync,
  ctx: BundleOperationContext,
  operation: 'tasks.get' | 'tasks.wait',
  taskId: string,
): Record<string, unknown> {
  const row = db.prepare(`SELECT ${taskRowColumns} FROM tasks t ${taskRowJoins}
    WHERE t.external_id=? AND t.kind='task' AND t.lifecycle<>'deleted'`).get(taskId);
  if (!row) throw new AlpacaworkError('not_found', operation, 'Task does not exist');
  authorizePreviewRead(db, ctx.target, operation, taskId);
  if (ctx.scopeProject !== null && String(row.project_task_id) !== ctx.scopeProject.uuid) {
    throw new AlpacaworkError('not_found', operation, 'Task does not exist');
  }
  return row;
}

export type ScopedTaskWaitingFor =
  | { preview: true; waitingFor: null; task: SdkTaskDetail }
  | { preview: false; waitingFor: SdkTask['waitingFor']; row: Record<string, unknown>; readPoint: TaskReadPoint };

/** Lightweight wait-loop read: evaluates only `waitingFor` without loading records, skills, or detail fields. */
export function readSdkTaskWaitingFor(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  operation: 'tasks.get' | 'tasks.wait',
  taskId: string,
): ScopedTaskWaitingFor {
  const simulated = readPreviewTask(root, db, ctx, taskId);
  if (simulated) return { preview: true, waitingFor: null, task: simulated };
  const row = readScopedTaskRow(db, ctx, operation, taskId);
  return withWaitingForPoint(root, db, [taskId], readPoint => {
    if (!readPoint.tasksById.has(taskId)) throw new AlpacaworkError('not_found', operation, 'Task does not exist');
    return { preview: false, waitingFor: waitingForOf(readPoint.source, taskId), row, readPoint };
  });
}

function assembleSdkTaskDetail(
  db: DatabaseSync,
  row: Record<string, unknown>,
  readPoint: TaskReadPoint,
  waitingFor: SdkTask['waitingFor'],
  taskId: string,
  canRequest: boolean,
): SdkTaskDetail {
  const task = readPoint.tasksById.get(taskId)!;
  const summary = toSdkTaskSummary(row, waitingFor);

  const responsible = readPoint.responsibleByTask.get(taskId);
  const latestRun = readPoint.source.latestOwnerRun(taskId);
  const lastRun = latestRun ? toSdkRun(latestRun.id, latestRun) : null;

  let owner: SdkTaskDetail['owner'] = null;
  if (responsible) {
    if (latestRun && latestRun.placementId === responsible.id) {
      owner = { agent: lastRun!.agent, model: lastRun!.model, effort: lastRun!.effort };
    } else {
      const creation = task.meta.log.find(entry =>
        entry.placementId === responsible.id &&
        entry.placementRevision === 1 &&
        (entry.kind === 'responsible_changed' || entry.kind === 'placement_changed') &&
        (entry.placementEffect === 'responsible' || entry.placementEffect === 'member'),
      );
      const launch = creation ? placedLaunchModel(creation) : { modelId: null, effort: null };
      owner = { agent: responsible.profileKey, model: launch.modelId, effort: launch.effort };
    }
  }

  const openUserAsked = [...openQuestions(task.meta.log)].reverse()
    .find(asked => asked.askedTo === null && questionApplicable(task.id, asked, readPoint.source.questions));
  const question: SdkTaskDetail['question'] = openUserAsked
    ? {
      id: openUserAsked.id,
      title: openUserAsked.title ?? '',
      description: [openUserAsked.description, questionText(openUserAsked.decide as FieldItem[])].filter(Boolean).join('\n\n'),
    }
    : null;

  const values: Record<string, BundleJson> = {};
  if (task.values) {
    for (const [key, value] of Object.entries(task.values)) {
      if (value !== undefined) values[key] = value as BundleJson;
    }
  }

  return {
    ...summary,
    owner,
    lastRun,
    canRequest,
    report: latestCompletionReport(task.meta.log),
    question,
    values,
    records: taskRecords(db, String(row.id)),
    skills: taskSkills(db, taskId),
  };
}

export function buildSdkTaskDetail(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  state: ScopedTaskWaitingFor,
  taskId: string,
): SdkTaskDetail {
  if (state.preview) return state.task;
  const { row, readPoint, waitingFor } = state;
  const task = readPoint.tasksById.get(taskId)!;
  const overlay = readPreviewTaskOverlay(root, db, ctx, taskId);
  const responsible = readPoint.responsibleByTask.get(taskId);
  const head = responsible ? readPoint.source.head(responsible.id) : null;
  const canRequest = evaluateAutomationTaskWrite(
    row as AutomationTaskRow,
    task.meta.log,
    ctx.automation,
    'instruction',
    Boolean(overlay?.stopped),
    head,
  ).ok;
  return assembleSdkTaskDetail(db, row, readPoint, waitingFor, taskId, canRequest);
}

export function readSdkTask(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  operation: 'tasks.get' | 'tasks.wait',
  taskId: string,
): SdkTaskDetail {
  const state = readSdkTaskWaitingFor(root, db, ctx, operation, taskId);
  return buildSdkTaskDetail(root, db, ctx, state, taskId);
}

export function readExternalSdkTask(
  root: string,
  db: DatabaseSync,
  caller: Caller,
  readScope: string | null,
  taskId: string,
): SdkTaskDetail {
  const row = db.prepare(`SELECT ${taskRowColumns} FROM tasks t ${taskRowJoins}
    WHERE t.external_id=? AND t.kind='task' AND t.lifecycle<>'deleted'`).get(taskId);
  if (!row) throw new AlpacaworkError('not_found', 'tasks.get', 'Task does not exist');
  if (readScope !== null && String(row.project_external_id) !== readScope) {
    throw new AlpacaworkError('not_found', 'tasks.get', 'Task does not exist');
  }
  return withWaitingForPoint(root, db, [taskId], readPoint => {
    if (!readPoint.tasksById.has(taskId)) throw new AlpacaworkError('not_found', 'tasks.get', 'Task does not exist');
    const waitingFor = waitingForOf(readPoint.source, taskId);
    const responsible = readPoint.responsibleByTask.get(taskId);
    const head = responsible ? readPoint.source.head(responsible.id) : null;
    const canRequest = externalTaskCanRequest({
      callerKind: caller.kind,
      lifecycle: String(row.lifecycle),
      head,
    });
    return assembleSdkTaskDetail(db, row, readPoint, waitingFor, taskId, canRequest);
  });
}

function decodeTaskListCursor(cursor: string): readonly [string, number] {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const parsed = automationTaskListCursorSchema.safeParse(decoded);
    if (!parsed.success) throw new Error('Invalid cursor shape');
    return parsed.data;
  } catch {
    throw new AlpacaworkError('invalid', 'tasks.list', 'Invalid pagination cursor');
  }
}

function encodeTaskListCursor(createdAt: string, number: number): string {
  return Buffer.from(JSON.stringify([createdAt, number]), 'utf8').toString('base64url');
}

function resolveProjectRow(
  db: DatabaseSync,
  projectId: string,
): BundleProjectRef | null {
  const row = db.prepare("SELECT id, external_id FROM tasks WHERE external_id=? AND kind='project' AND lifecycle='active'").get(projectId);
  return row ? { id: String(row.external_id), uuid: String(row.id) } : null;
}

function querySdkTaskPage(
  root: string,
  db: DatabaseSync,
  filter: {
    projectUuid: string | null;
    automationId: string | null;
    title: string | null;
    state: TaskBaseState | readonly TaskBaseState[] | undefined;
    since: string | null;
    until: string | null;
    cursor: string | undefined;
    limit: number | undefined;
  },
): { tasks: SdkTask[]; nextCursor: string | null } {
  const cursor = filter.cursor !== undefined ? decodeTaskListCursor(filter.cursor) : null;
  const states = filter.state === undefined ? null : JSON.stringify(Array.isArray(filter.state) ? filter.state : [filter.state]);
  const limit = filter.limit ?? 20;
  const rows = db.prepare(`SELECT ${taskRowColumns} FROM tasks t ${taskRowJoins}
    WHERE (? IS NULL OR t.project_task_id=?)
      AND t.kind='task' AND t.lifecycle='active'
      AND (? IS NULL OR (t.parent_id=t.project_task_id AND json_extract(l.entry,'$.origin.automationId')=?))
      AND (? IS NULL OR t.title=?)
      AND (? IS NULL OR t.base_state IN (SELECT value FROM json_each(?)))
      AND (? IS NULL OR t.created_at>?)
      AND (? IS NULL OR t.created_at<=?)
      AND (? IS NULL OR t.created_at<? OR (t.created_at=? AND t.number<?))
    ORDER BY t.created_at DESC, t.number DESC LIMIT ?`).all(
    filter.projectUuid, filter.projectUuid,
    filter.automationId, filter.automationId,
    filter.title, filter.title,
    states, states,
    filter.since, filter.since,
    filter.until, filter.until,
    cursor ? cursor[0] : null, cursor ? cursor[0] : null, cursor ? cursor[0] : null, cursor ? cursor[1] : null,
    limit + 1,
  );

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  if (!page.length) return { tasks: [], nextCursor: null };

  const taskIds = page.map(row => String(row.external_id));
  const tasks = withWaitingForPoint(root, db, taskIds, readPoint =>
    page.map(row => toSdkTaskSummary(row, waitingForOf(readPoint.source, String(row.external_id)))));
  const last = page.at(-1)!;
  const nextCursor = hasMore ? encodeTaskListCursor(String(last.created_at), Number(last.number)) : null;
  return { tasks, nextCursor };
}

export function listSdkTasks(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  input: AutomationOperationInput<'tasks.list'>,
  at: Date,
): { tasks: SdkTask[]; nextCursor: string | null } {
  const readScope = authorizePreviewRead(db, ctx.target, 'tasks.list');
  const scope = ctx.scopeProject;

  let targetProject: BundleProjectRef | null = null;
  if (scope !== null) {
    if (input.projectId !== undefined && input.projectId !== scope.id) {
      throw new AlpacaworkError('forbidden', 'tasks.list', 'Only this automation project can be used');
    }
    targetProject = scope;
  } else if (input.projectId !== undefined) {
    if (readScope !== null && input.projectId !== readScope) {
      throw new AlpacaworkError('forbidden', 'tasks.list', 'Preview caller cannot list tasks in this project');
    }
    const found = resolveProjectRow(db, input.projectId);
    if (!found) throw new AlpacaworkError('not_found', 'tasks.list', 'Project does not exist');
    targetProject = found;
  } else if (ctx.project !== null) {
    targetProject = ctx.project;
  }

  if (readScope !== null) {
    if (targetProject !== null && targetProject.id !== readScope) {
      throw new AlpacaworkError('forbidden', 'tasks.list', 'Preview caller cannot list tasks in this project');
    }
    if (targetProject === null) {
      const found = resolveProjectRow(db, readScope);
      if (!found) return { tasks: [], nextCursor: null };
      targetProject = found;
    }
  }

  if (input.createdByThis && !ctx.automation) {
    return { tasks: [], nextCursor: null };
  }

  let since = input.since ?? null;
  let until: string | null = null;
  if (input.createdToday) {
    const today = automationLocalDay(ctx.config.timezone, at);
    const dayInZone = calendar(ctx.config.timezone);
    const cutoff = new Date(endOfDay(addAnalysisDays(today, -1), dayInZone)).toISOString();
    if (since === null || since < cutoff) since = cutoff;
    until = new Date(endOfDay(today, dayInZone)).toISOString();
  }
  return querySdkTaskPage(root, db, {
    projectUuid: targetProject?.uuid ?? null,
    automationId: input.createdByThis ? ctx.automation!.id : null,
    title: input.title ?? null,
    state: input.state,
    since,
    until,
    cursor: input.cursor,
    limit: input.limit,
  });
}

export function listExternalSdkTasks(
  root: string,
  db: DatabaseSync,
  readScope: string | null,
  input: {
    projectId?: string;
    automationId?: string;
    title?: string;
    state?: TaskBaseState | readonly TaskBaseState[];
    since?: string;
    limit?: number;
    cursor?: string;
  },
): { tasks: SdkTask[]; nextCursor: string | null } {
  let targetProject: BundleProjectRef | null = null;
  if (input.projectId !== undefined) {
    if (readScope !== null && input.projectId !== readScope) {
      throw new AlpacaworkError('forbidden', 'tasks.list', 'Caller cannot list tasks in this project');
    }
    const found = resolveProjectRow(db, input.projectId);
    if (!found) throw new AlpacaworkError('not_found', 'tasks.list', 'Project does not exist');
    targetProject = found;
  } else if (readScope !== null) {
    const found = resolveProjectRow(db, readScope);
    if (!found) return { tasks: [], nextCursor: null };
    targetProject = found;
  }

  return querySdkTaskPage(root, db, {
    projectUuid: targetProject?.uuid ?? null,
    automationId: input.automationId ?? null,
    title: input.title ?? null,
    state: input.state,
    since: input.since ?? null,
    until: null,
    cursor: input.cursor,
    limit: input.limit,
  });
}

function readSdkRunCore(
  root: string,
  db: DatabaseSync,
  runId: string,
  scope: {
    authorizeTask: (taskId: string, projectUuid: string, projectExternalId: string) => void;
    authorizeProject: (projectExternalId: string | null, projectUuid: string | null) => void;
  },
): SdkRunDetail {
  const parsedId = runIdSchema.safeParse(runId);
  if (!parsedId.success) throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');

  const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
  try {
    const requested = store.runtimeGet(parsedId.data);
    if (!requested) throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');

    if (isTaskRun(requested)) {
      const taskRow = db.prepare(`SELECT t.id, t.external_id, t.project_task_id, proj.external_id AS project_external_id
        FROM tasks t JOIN tasks proj ON proj.id = t.project_task_id
        WHERE t.external_id=? AND t.kind='task' AND t.lifecycle<>'deleted'`).get(requested.task);
      if (!taskRow) throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
      scope.authorizeTask(requested.task, String(taskRow.project_task_id), String(taskRow.project_external_id));

      const actual = carrierOf(requested, id => store.get(id) ?? undefined) ?? requested;
      const stored = store.getFileText(actual.id, 'result');
      const replyInfo = stored ? boundedRunText(stored, 'result') : null;
      return {
        ...toSdkRun(requested.id, actual),
        automation: null,
        reply: replyInfo?.text ?? null,
        replyStatus: replyInfo?.state ?? 'missing',
      };
    }

    if (isAutomationRun(requested)) {
      // Only `agent` and `coordinator` runs are readable here (pre-enable `review` is never exposed).
      if (requested.automation.kind !== 'agent' && requested.automation.kind !== 'coordinator') {
        throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
      }
      const { projectId } = requested.automation;
      if (projectId === null) {
        scope.authorizeProject(null, null);
      } else {
        const projectRow = db.prepare(`SELECT id FROM tasks
          WHERE external_id=? AND kind='project' AND lifecycle<>'deleted'`).get(projectId);
        if (!projectRow) throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
        scope.authorizeProject(projectId, String(projectRow.id));
      }

      const stored = store.getFileText(requested.id, 'result');
      const replyInfo = stored ? boundedRunText(stored, 'result') : null;
      return {
        ...toSdkRun(requested.id, requested),
        automation: {
          automationId: requested.automation.automationId,
          runNumber: requested.automation.runNumber,
          kind: requested.automation.kind,
        },
        reply: replyInfo?.text ?? null,
        replyStatus: replyInfo?.state ?? 'missing',
      };
    }

    throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
  } finally {
    store.close();
  }
}

export function readSdkRun(
  root: string,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  runId: string,
): SdkRunDetail {
  const simulated = readPreviewRun(root, db, ctx, runId);
  if (simulated) return simulated;
  return readSdkRunCore(root, db, runId, {
    authorizeTask: (taskId, projectUuid) => {
      authorizePreviewRead(db, ctx.target, 'runs.get', taskId);
      if (ctx.scopeProject !== null && projectUuid !== ctx.scopeProject.uuid) {
        throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
      }
    },
    authorizeProject: (projectExternalId, projectUuid) => {
      if (projectExternalId === null) {
        if (ctx.scopeProject !== null) throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
        authorizePreviewRead(db, ctx.target, 'runs.get', null);
        return;
      }
      authorizePreviewRead(db, ctx.target, 'runs.get', projectExternalId);
      if (ctx.scopeProject !== null && projectUuid !== ctx.scopeProject.uuid) {
        throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
      }
    },
  });
}

export function readExternalSdkRun(
  root: string,
  db: DatabaseSync,
  readScope: string | null,
  runId: string,
): SdkRunDetail {
  const checkScope = (projectExternalId: string | null) => {
    if (readScope !== null && projectExternalId !== readScope) {
      throw new AlpacaworkError('not_found', 'runs.get', 'Run does not exist');
    }
  };
  return readSdkRunCore(root, db, runId, {
    authorizeTask: (_taskId, _projectUuid, projectExternalId) => checkScope(projectExternalId),
    authorizeProject: projectExternalId => checkScope(projectExternalId),
  });
}
