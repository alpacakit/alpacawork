/**
 * Single authoritative Owner for automation operation context, DB reservation/completion recording,
 * operation budgets (daily AI calls, per-run task cap, remaining time), and fault normalization.
 */
import type { PassedWords, RecordWords } from './record-pass.js';
import type { DatabaseSync } from 'node:sqlite';
import {
  AUTOMATION_AI_CALL_OPERATIONS, automationEventTaskId, automationOperations, isAutomationAiCallOperation,
  type AutomationAiCallOperation, type AutomationOperation,
  type ProgramAutomationEvent,
} from '@alpacawork/contract/automation-program';
import { nextLocalTime, type PersonalSettingsResponse } from '@alpacawork/contract';
import { redactSecrets } from '@alpacawork/core';
import { addAutomationStats } from '@alpacawork/db';
import type { Caller } from '../control/authorize.js';
import { automationRunTouchedTaskIds, hasAutomationTaskBudget } from './automation-task-records.js';
import type { BundleFolder } from './bundle-folder.js';
import {
  AlpacaworkError, BUNDLE_PHASE_MARGIN_MS, operationError,
  type AutomationTimingOptions, type BundlePhase, type OperationCallOptions, type PhaseClockHandle,
} from './bundle-ipc.js';
import {
  AUTOMATION_AI_CALL_OPERATIONS_SQL, AUTOMATION_TASK_TOUCH_OPERATIONS_SQL, authorizePreviewRead,
  type BundleProjectRef,
} from './bundle-run-scope.js';
import { bundleDailyUsage, touchBundleRun } from './bundle-runs.js';
import { automationLocalDay, type BundleAutomation, type RunnableConfig } from './bundle-store.js';
import type { PrepareHttp } from './http-transport.js';

export type OperationTarget =
  | { runNumber: number; revision: number; digest?: string; trial: boolean }
  | { previewId: string; caller: Caller };

export type BundleOperationContext = {
  project: BundleProjectRef | null;
  /** The project scope that owns this automation or unsaved preview (`null` for workspace-global scope). */
  scopeProject: BundleProjectRef | null;
  automation: BundleAutomation | null;
  config: RunnableConfig;
  /** The workspace's time zone as the run started: its AI limit counts this day, whatever zone each automation names. */
  workspaceTimezone: string;
  event: ProgramAutomationEvent;
  target: OperationTarget;
  folder: BundleFolder;
  permit(db: DatabaseSync, phase: BundlePhase): boolean;
};

export type OperatorDependencies = {
  /** Takes the words of a record through the automations that change them. */
  passWords?(words: RecordWords): Promise<PassedWords | undefined>;
  prepareHttp?: PrepareHttp;
  timing?: AutomationTimingOptions;
  changed?: (task: string) => void | Promise<void>;
  clock?: PhaseClockHandle;
  /** Saves settings and applies the change to the running server. */
  saveSettings: (choices: Record<string, unknown>) => Promise<PersonalSettingsResponse>;
};

export type AiUsage = { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
export type Evidence = { target: Record<string, unknown> | null; input: unknown; replaced: boolean };
export type OperationRecord = Evidence & { id: string; name: AutomationOperation; ordinal: number; at: Date };
export type OperationResult = {
  value: unknown; evidence?: unknown; task?: string; request?: string; urgent?: boolean; stopOpId?: string;
};

export const hasPreview = (ctx: BundleOperationContext) => 'previewId' in ctx.target;
export const isTrial = (ctx: BundleOperationContext) => 'runNumber' in ctx.target && ctx.target.trial;
export const taskTriggerId = (ctx: BundleOperationContext) => automationEventTaskId(ctx.event);

const WORKSPACE_AI_DAILY_LIMIT = 200;
const PREVIEW_AI_DAILY_LIMIT = 50;

function safeRecord(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(safeRecord);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, part]) => [redactSecrets(key), safeRecord(part)]));
}

export function operationRows(ctx: BundleOperationContext) {
  if ('previewId' in ctx.target) return { where: 'preview_id=?', values: [ctx.target.previewId] as const };
  return { where: 'automation_id=? AND run_number=?', values: [ctx.automation!.uuid, ctx.target.runNumber] as const };
}

export const operationRowsTarget = (ctx: BundleOperationContext) =>
  'previewId' in ctx.target ? ctx.target.previewId : [ctx.automation!.uuid, ctx.target.runNumber];

export function nextOrdinal(db: DatabaseSync, ctx: BundleOperationContext): number {
  const { where, values } = operationRows(ctx);
  return Number(db.prepare(`SELECT coalesce(max(ordinal),0)+1 AS next FROM automation_operations WHERE ${where}`).get(...values)!.next);
}

export function touchedTaskIds(db: DatabaseSync, ctx: BundleOperationContext): Set<string> {
  if ('previewId' in ctx.target) {
    const { where, values } = operationRows(ctx);
    const rows = db.prepare(`SELECT DISTINCT json_extract(d.data,'$.result.taskId') AS task_id
      FROM automation_operations o JOIN automation_operation_data d ON d.operation_id=o.id
      WHERE ${where} AND o.name IN (${AUTOMATION_TASK_TOUCH_OPERATIONS_SQL}) AND o.outcome='done'
        AND json_extract(d.data,'$.result.taskId') IS NOT NULL`).all(...values);
    return new Set(rows.map(row => String(row.task_id)));
  }
  return automationRunTouchedTaskIds(db, ctx.automation!.id, ctx.target.runNumber);
}

export function checkTaskLimit(
  db: DatabaseSync,
  ctx: BundleOperationContext,
  operation: 'tasks.create' | 'tasks.createAndRequest' | 'tasks.request' | 'coordinator.run',
  existingTaskId?: string,
): void {
  const touched = touchedTaskIds(db, ctx);
  if (!hasAutomationTaskBudget(touched, ctx.config.limits.tasksPerRun ?? 0, { existingTaskId })) {
    throw new AlpacaworkError('limit', operation, 'The run reached its task limit');
  }
}

export function operationTouch(db: DatabaseSync, ctx: BundleOperationContext): void {
  if ('runNumber' in ctx.target) touchBundleRun(db, ctx.automation!, ctx.target.runNumber);
}

function operationData(record: OperationRecord, result: unknown): string {
  return JSON.stringify(safeRecord({ input: record.input ?? null, result: result ?? null, replaced: record.replaced }));
}

export function reserveOperation(db: DatabaseSync, ctx: BundleOperationContext, record: OperationRecord, call?: string): void {
  const at = record.at.toISOString();
  db.prepare(`INSERT INTO automation_operations(id,project_task_id,automation_id,run_number,preview_id,ordinal,name,
    at,local_day,workspace_day,target,outcome,call_id,trial) VALUES (?,?,?,?,?,?,?,?,?,?,?,'running',?,?)`).run(
    record.id, ctx.project?.uuid ?? null, ctx.automation?.uuid ?? null, 'runNumber' in ctx.target ? ctx.target.runNumber : null,
    'previewId' in ctx.target ? ctx.target.previewId : null, record.ordinal, record.name, at,
    automationLocalDay(ctx.config.timezone, record.at), automationLocalDay(ctx.workspaceTimezone, record.at),
    record.target === null ? null : JSON.stringify(safeRecord(record.target)), call ?? null, +isTrial(ctx));
  db.prepare('INSERT INTO automation_operation_data(operation_id,data) VALUES (?,?)').run(record.id, operationData(record, null));
  operationTouch(db, ctx);
}

export function finishOperation(
  db: DatabaseSync,
  ctx: BundleOperationContext,
  record: OperationRecord,
  result: OperationResult | null,
  code: AlpacaworkError['recordCode'] | null = null,
  usage?: AiUsage,
  model?: string,
): void {
  db.prepare(`UPDATE automation_operations SET outcome=?,code=?,requested_task_id=?,request_id=?,urgent=?,model=?,input_tokens=?,
    output_tokens=?,cost_usd=?,duration_ms=? WHERE id=?`).run(
    code === null ? 'done' : 'failed', code, result?.task ?? null,
    result?.request ?? null, +!!result?.urgent, model ?? null, usage?.inputTokens ?? null, usage?.outputTokens ?? null,
    usage?.costUsd ?? null, Math.max(0, Date.now() - record.at.getTime()),
    record.id,
  );
  db.prepare('UPDATE automation_operation_data SET data=? WHERE operation_id=?')
    .run(operationData(record, result && ('evidence' in result ? result.evidence : result.value)), record.id);
  if (isAutomationAiCallOperation(record.name) && !isTrial(ctx) && ctx.automation && 'runNumber' in ctx.target && usage) {
    const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    if (tokens > 0) addAutomationStats(db, { uuid: ctx.automation.uuid }, { tokens });
  }
  operationTouch(db, ctx);
}

export const PHASE_MARGIN_OPERATIONS: ReadonlySet<string> = new Set(['tasks.wait', ...AUTOMATION_AI_CALL_OPERATIONS]);

/**
 * Single authoritative calculation of an operation's remaining budget in milliseconds.
 * Combines explicit `options.timeoutMs` with the parent phase clock, applying `BUNDLE_PHASE_MARGIN_MS`
 * (5 seconds) to long-waiting operations (`tasks.wait`, `agent.run`, `coordinator.run`).
 */
export function operationRemainingMs(
  name: string,
  startedAt: number,
  options: Pick<OperationCallOptions, 'timeoutMs'> | undefined,
  clock: PhaseClockHandle | undefined,
  now = Date.now(),
  phaseMarginMs = BUNDLE_PHASE_MARGIN_MS,
): number | null {
  const explicitRemaining = options?.timeoutMs !== undefined ? Math.max(0, startedAt + options.timeoutMs - now) : null;
  const phaseRemaining = clock !== undefined
    ? Math.max(0, clock.remainingMs() - (PHASE_MARGIN_OPERATIONS.has(name) ? phaseMarginMs : 0))
    : null;
  if (explicitRemaining !== null && phaseRemaining !== null) return Math.min(explicitRemaining, phaseRemaining);
  return explicitRemaining ?? phaseRemaining;
}

export function abortError(name: AutomationOperation, signal: AbortSignal): AlpacaworkError {
  if (signal.reason instanceof AlpacaworkError) {
    return new AlpacaworkError(signal.reason.code, name, signal.reason.message, signal.reason.recordCode, signal.reason.detail);
  }
  return new AlpacaworkError('aborted', name, 'The operation was aborted');
}

/**
 * Single authority for normalizing operation failures across both DB evidence recording and caller-visible errors.
 * Preserves post-commit failures, `unknown_result`, and already-typed `aborted`/`timeout` errors (including their detail).
 */
export function resolveOperationFault(
  name: AutomationOperation,
  error: unknown,
  callSignal: AbortSignal,
  options?: { committed?: boolean },
): AlpacaworkError {
  const rawFault = operationError(name, error);
  if (options?.committed) return rawFault;
  if (
    callSignal.aborted
    && rawFault.code !== 'unknown_result'
    && rawFault.code !== 'aborted'
    && rawFault.code !== 'timeout'
  ) {
    return abortError(name, callSignal);
  }
  return rawFault;
}

export function permit(
  ctx: BundleOperationContext,
  db: DatabaseSync,
  phase: BundlePhase,
  name: AutomationOperation,
  signal: AbortSignal,
): void {
  if (!ctx.permit(db, phase)) {
    throw new AlpacaworkError('forbidden', name, 'The automation is not allowed to continue this phase');
  }
  if (signal.aborted) throw abortError(name, signal);
  if (automationOperations[name].phase === 'run' && phase !== 'run') {
    throw new AlpacaworkError('forbidden', name, 'This operation is unavailable in the current phase');
  }
}

export function operationActor(ctx: BundleOperationContext) {
  if (!ctx.automation || !('runNumber' in ctx.target)) throw new Error('A real operation must have an automation run');
  return { kind: 'automation' as const, automationId: ctx.automation.id, revision: ctx.target.revision, runNumber: ctx.target.runNumber };
}

export function todayUsage(db: DatabaseSync, ctx: BundleOperationContext, at: Date) {
  const readScope = authorizePreviewRead(db, ctx.target, 'automation.get');
  return bundleDailyUsage(db, ctx.automation?.uuid ?? null, ctx.project?.uuid ?? null, ctx.config.timezone, at, readScope);
}

/** The AI calls counted toward the workspace's limit on the day of `at`; `preview`: those the project's previews made. */
function workspaceAiCalls(db: DatabaseSync, at: Date, timezone: string, project: string | null) {
  const { all, preview } = db.prepare(`SELECT count(call_id) AS "all",
    count(CASE WHEN preview_id IS NOT NULL AND project_task_id IS ? THEN call_id END) AS preview
    FROM automation_operations WHERE workspace_day=? AND name IN (${AUTOMATION_AI_CALL_OPERATIONS_SQL}) AND trial=0`)
    .get(project, automationLocalDay(timezone, at))!;
  return { all: Number(all), preview: Number(preview), reached: Number(all) >= WORKSPACE_AI_DAILY_LIMIT };
}

/** The workspace's daily AI limit while it is reached: every automation's AI calls are refused until the workspace's day turns. */
export function reachedAiLimit(db: DatabaseSync, at: Date, timezone: string): { calls: number; until: string } | null {
  if (!workspaceAiCalls(db, at, timezone, null).reached) return null;
  return { calls: WORKSPACE_AI_DAILY_LIMIT, until: new Date(nextLocalTime(at.getTime(), '00:00', timezone)).toISOString() };
}

export function checkAiDailyBudget(
  db: DatabaseSync,
  ctx: BundleOperationContext,
  at: Date,
  operation: AutomationAiCallOperation = 'agent.run',
): void {
  if (isTrial(ctx)) return;
  const calls = workspaceAiCalls(db, at, ctx.workspaceTimezone, ctx.project?.uuid ?? null);
  if (calls.reached
      || (hasPreview(ctx) && calls.preview >= PREVIEW_AI_DAILY_LIMIT)
      || (!hasPreview(ctx) && todayUsage(db, ctx, at).aiCalls >= (ctx.config.limits.aiCallsPerDay ?? 20))) {
    throw new AlpacaworkError('limit', operation, 'The daily AI call limit has been reached');
  }
}
