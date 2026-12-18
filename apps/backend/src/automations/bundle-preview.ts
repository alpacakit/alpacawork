/**
 * Single authoritative Owner for preview-only task/run ID formatting, matching, and virtual state projection
 * replayed from recorded `automation_operations`.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AutomationConfig, SdkRun, SdkRunDetail, SdkTaskDetail } from '@alpacawork/contract/automation-program';
import { RunStore } from '@alpacawork/runs';
import { aiRowSchema } from '@alpacawork/contract';
import { automationTaskWriteConflict } from './automation-task.js';
import { resolvePreviewAiChoice } from './bundle-ai-selection.js';
import {
  AUTOMATION_PREVIEW_RUN_OPERATIONS_SQL, AUTOMATION_TASK_CREATE_OPERATIONS_SQL,
  AUTOMATION_TASK_WRITE_OPERATIONS_SQL, type BundleProjectRef,
} from './bundle-run-scope.js';

export type PreviewContext = {
  target: { previewId: string } | { runNumber: number };
  automation: { id: string; name: string } | null;
  project: BundleProjectRef | null;
  scopeProject: BundleProjectRef | null;
  config: Pick<AutomationConfig, 'uses'>;
};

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

const PREVIEW_TASK_ID_RE = /^preview-\d+$/;
const PREVIEW_RUN_ID_RE = /^preview-run-\d+$/;
const PREVIEW_TASK_ID_GLOBAL_RE = /preview-\d+/g;

export const isPreviewTaskId = (id: string): boolean => PREVIEW_TASK_ID_RE.test(id);
export const isPreviewRunId = (id: string): boolean => PREVIEW_RUN_ID_RE.test(id);

export function replacePreviewTaskIds(text: string, titles: ReadonlyMap<string, string>): string {
  return text.replace(PREVIEW_TASK_ID_GLOBAL_RE, id => titles.get(id) ?? id);
}

export function nextPreviewTaskId(db: DatabaseSync, target: PreviewContext['target']): string {
  if (!('previewId' in target)) return 'preview-1';
  const count = Number(db.prepare(`SELECT count(*) AS count FROM automation_operations
    WHERE preview_id=? AND name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL}) AND outcome='done'`).get(target.previewId)!.count);
  return `preview-${count + 1}`;
}

export function nextPreviewRunId(db: DatabaseSync, target: PreviewContext['target']): string {
  if (!('previewId' in target)) return 'preview-run-1';
  const count = Number(db.prepare(`SELECT count(*) AS count FROM automation_operations
    WHERE preview_id=? AND name IN (${AUTOMATION_PREVIEW_RUN_OPERATIONS_SQL}) AND outcome='done'`).get(target.previewId)!.count);
  return `preview-run-${count + 1}`;
}

function resolvePreviewProjectId(ctx: Pick<PreviewContext, 'project' | 'scopeProject'>, inputProjectId: unknown): string {
  if (typeof inputProjectId === 'string') return inputProjectId;
  if (ctx.scopeProject) return ctx.scopeProject.id;
  if (ctx.project) return ctx.project.id;
  return 'P1';
}

function recordedPreviewAi(result: Record<string, unknown> | undefined): SdkTaskDetail['owner'] {
  const parsed = aiRowSchema.safeParse(result?.selectedAi);
  if (!parsed.success) return null;
  const { agent, values } = parsed.data;
  return { agent, model: values.model ?? null, effort: values.effort ?? null };
}

function buildPreviewQueuedRun(runId: string, taskId: string, ai: NonNullable<SdkTaskDetail['owner']>): SdkRun {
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
  };
}

export function readPreviewTaskOverlay(
  root: string,
  db: DatabaseSync,
  ctx: PreviewContext,
  taskId: string,
): PreviewTaskOverlay | null {
  if (!('previewId' in ctx.target)) return null;
  const rows = db.prepare(`SELECT o.name, o.at, d.data FROM automation_operations o
    JOIN automation_operation_data d ON d.operation_id=o.id
    WHERE o.preview_id=? AND o.outcome='done'
      AND o.name IN (${AUTOMATION_TASK_WRITE_OPERATIONS_SQL})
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
    const at = new Date(String(row.at)).toISOString();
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
        const ai: NonNullable<SdkTaskDetail['owner']> = recordedPreviewAi(data.result) ?? resolvePreviewAiChoice(root, db, ctx.config, data.input?.ai, owner, false, projectId);
        owner = ai;
        if (typeof data.result?.runId === 'string') lastRun = buildPreviewQueuedRun(data.result.runId, taskId, ai);
      }
    } else if (row.name === 'tasks.request') {
      requested = true;
      const ai: NonNullable<SdkTaskDetail['owner']> = recordedPreviewAi(data.result) ?? resolvePreviewAiChoice(root, db, ctx.config, data.input?.ai, owner, false, projectId);
      owner ??= ai;
      if (typeof data.result?.runId === 'string') lastRun = buildPreviewQueuedRun(data.result.runId, taskId, ai);
    } else if (row.name === 'tasks.stop') {
      stopped = true;
    }
  }
  return { created, title, projectId, awaitReview, requested, stopped, createdAt, updatedAt, owner, lastRun };
}

export function readPreviewTask(
  root: string,
  db: DatabaseSync,
  ctx: PreviewContext,
  taskId: string,
): SdkTaskDetail | null {
  if (!('previewId' in ctx.target) || !isPreviewTaskId(taskId)) return null;
  const overlay = readPreviewTaskOverlay(root, db, ctx, taskId);
  if (!overlay?.created) return null;
  const { automation } = ctx;
  const now = new Date().toISOString();
  const origin = automation ? { automationId: automation.id, name: automation.name, runNumber: 1 } : null;
  const state = overlay.stopped ? 'stopped' : 'todo';
  return {
    id: taskId,
    projectId: overlay.projectId ?? resolvePreviewProjectId(ctx, undefined),
    parentId: null,
    title: overlay.title,
    state,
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
      baseState: state,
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

export function readPreviewRun(
  root: string,
  db: DatabaseSync,
  ctx: PreviewContext,
  runId: string,
): SdkRunDetail | null {
  if (!('previewId' in ctx.target) || !isPreviewRunId(runId)) return null;
  const row = db.prepare(`SELECT o.name, d.data FROM automation_operations o
    JOIN automation_operation_data d ON d.operation_id=o.id
    WHERE o.preview_id=? AND o.outcome='done'
      AND o.name IN (${AUTOMATION_PREVIEW_RUN_OPERATIONS_SQL})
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
    if (!existingOwner && !isPreviewTaskId(taskId)) {
      const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
      try {
        const snapshot = store.snapshot(undefined, [taskId]);
        const responsible = snapshot.placements.find(p => p.active && p.responsible && p.taskId === taskId);
        if (responsible) existingOwner = { agent: responsible.profileKey, model: null, effort: null };
      } finally {
        store.close();
      }
    }
  }
  const ai: NonNullable<SdkTaskDetail['owner']> = recordedPreviewAi(data.result) ?? resolvePreviewAiChoice(root, db, ctx.config, data.input?.ai, existingOwner, isCoordinatorPreview);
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
