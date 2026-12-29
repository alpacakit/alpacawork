/**
 * Automation operation boundary and dispatcher shared by the IPC runner and program credentials.
 * Delegates destination HTTP calls (`bundle-destinations.ts`), AI runs (`bundle-ai-operations.ts`),
 * preview simulation (`bundle-preview.ts`), and ledger/budget bookkeeping (`bundle-operation-ledger.ts`)
 * to their single authoritative Owners.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  automationIncludesAutomated,
  automationOperations, type AutomationOperation, type AutomationOperationInput,
} from '@alpacawork/contract/automation-program';
import { isTaskCommentableByAutomation } from '@alpacawork/contract/command-access';
import type { TaskKind } from '@alpacawork/raw';
import { RunStore } from '@alpacawork/runs';
import { readAgentsSettings } from '../agents-settings.js';
import { systemChangeReason } from '../control/change-history-record.js';
import { initialPlacementValues } from '../control/placement-launch-values.js';
import { requestAiPlan } from '../control/request-ai.js';
import { fileDigest, requirePublished } from '../control/file-journal.js';
import { comment } from '../control/task-questions.js';
import { readControl, readTask } from '../control/task-store.js';
import { tasksIn, withControlWrite, type ControlTx } from '../control/task-transition.js';
import { readCoordinatorContext, readCoordinatorContextForCaller } from '../coordinator/continuation.js';
import { createPersonSettings, sdkSettings } from '../receiver/person-state.js';
import { StopDeliveryOwner } from '../runs/execution-control.js';
import {
  assertAutomationInstructionSize, createAutomationTask, createAutomationTaskAndRequest,
  evaluateAutomationTaskWrite, requestSdkTask, resolveAutomationTaskAi, type ResolvedAutomationTaskAi,
  stopSdkTask, type AutomationTaskRow,
} from './automation-task.js';
import { AiWaitTracker, runAgent, runCoordinator, RunSlotGate } from './bundle-ai-operations.js';
import { askDestination } from './bundle-destinations.js';
import { isFolderWrite, type BundleFolder, type FolderWrite, type FolderWriteOperation } from './bundle-folder.js';
import {
  AGENT_RUN_PER_RUN_PARALLEL, AlpacaworkError, BUNDLE_PHASE_MARGIN_MS, inputInvalidError,
  validateOperationTimeout, type BundlePhase, type OperationCallOptions, type PhaseClockHandle,
} from './bundle-ipc.js';
import {
  abortError, checkTaskLimit, finishOperation, hasPreview, nextOrdinal, operationActor,
  operationRemainingMs, operationRowsTarget, operationTouch, permit, PHASE_MARGIN_OPERATIONS,
  reserveOperation, resolveOperationFault, taskTriggerId, todayUsage,
  type BundleOperationContext, type Evidence, type OperationRecord, type OperationResult,
  type OperationTarget, type OperatorDependencies,
} from './bundle-operation-ledger.js';
import {
  isPreviewTaskId, nextPreviewRunId, nextPreviewTaskId, readPreviewTaskOverlay,
  type PreviewTaskOverlay,
} from './bundle-preview.js';
import type { BundleCallbacks } from './bundle-process.js';
import { publicOrigin, resolveAutomationProject } from './bundle-run-scope.js';
import { settleFolderWrite } from './bundle-runs.js';
import { AUTOMATION_COMMENT_LOOP, AUTOMATION_SYSTEM_REASONS, bundleLifecycle, readBundleAutomation } from './bundle-store.js';
import {
  buildSdkTaskDetail, listSdkTasks, readSdkRun, readSdkTask, readSdkTaskWaitingFor,
} from './bundle-task-reads.js';

export type { BundleOperationContext, OperatorDependencies } from './bundle-operation-ledger.js';

type Input<Name extends AutomationOperation> = AutomationOperationInput<Name>;

const taskHeadColumns = `t.external_id,t.title,t.base_state,t.user_requested,t.id,
  json_extract(l.entry,'$.origin') AS origin`;
const taskJoin = `LEFT JOIN task_log l ON l.task_id=t.id AND l.ordinal=0`;

function visibleTaskRow(
  db: DatabaseSync,
  ctx: BundleOperationContext,
  name: 'tasks.request' | 'tasks.stop' | 'tasks.comment',
  taskId: string,
) {
  const scope = ctx.scopeProject;
  const row = db.prepare(`SELECT ${taskHeadColumns},t.kind,t.hold,t.lifecycle,t.parent_id,t.project_task_id
    FROM tasks t ${taskJoin} WHERE (? IS NULL OR t.project_task_id=?) AND
    t.external_id=? AND t.kind='task' AND t.lifecycle<>'deleted'`).get(scope?.uuid ?? null, scope?.uuid ?? null, taskId);
  if (!row) throw new AlpacaworkError('not_found', name, 'Task does not exist');
  return row;
}

function allowedComment(root: string, db: DatabaseSync, ctx: BundleOperationContext, task: string): void {
  if (automationIncludesAutomated(ctx.config.on, 'comment')) throw new AlpacaworkError('forbidden', 'tasks.comment', AUTOMATION_COMMENT_LOOP);
  if (hasPreview(ctx) && isPreviewTaskId(task) && readPreviewTaskOverlay(root, db, ctx, task)?.created) return;
  const row = visibleTaskRow(db, ctx, 'tasks.comment', task);
  const triggerTaskId = taskTriggerId(ctx);
  const allowed = ctx.automation
    ? isTaskCommentableByAutomation(ctx.automation.id, triggerTaskId, {
        id: task,
        kind: String(row.kind) as TaskKind,
        project: String(row.project_task_id),
        originAutomationId: publicOrigin(row.origin)?.automationId ?? null,
      }, ctx.scopeProject?.uuid ?? null)
    : triggerTaskId !== null && task === triggerTaskId;
  if (!allowed) {
    throw new AlpacaworkError('forbidden', 'tasks.comment', 'Only the trigger task or a task created by this automation can be commented on');
  }
}

function assertAutomationTaskWrite(
  root: string,
  tx: ControlTx,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  row: ReturnType<typeof visibleTaskRow>,
  operation: 'tasks.request' | 'tasks.stop',
  overlay: PreviewTaskOverlay | null,
): void {
  const purpose = operation === 'tasks.stop' ? 'stop' : 'instruction';
  const responsible = purpose === 'instruction' ? tx.runs.responsiblePlacement(String(row.external_id)) : null;
  const head = responsible ? tx.runs.conversationHead(responsible.id) : null;
  const check = evaluateAutomationTaskWrite(
    row as AutomationTaskRow,
    () => readTask(db, String(row.external_id), 'none', root).meta.log,
    ctx.automation,
    purpose,
    Boolean(overlay?.stopped),
    head,
  );
  if (check.ok) return;
  if (check.code === 'forbidden') {
    throw new AlpacaworkError('forbidden', operation, 'Only tasks directly created by this automation can be modified');
  }
  throw new AlpacaworkError('conflict', operation, `Cannot perform ${operation} while ${check.reason}`, undefined, { reason: check.reason });
}

function createTask(tx: ControlTx, db: DatabaseSync, ctx: BundleOperationContext, input: Input<'tasks.create'>): OperationResult {
  const project = resolveAutomationProject(db, { defaultProject: ctx.project, scopeProject: ctx.scopeProject }, 'tasks.create', input.projectId);
  checkTaskLimit(db, ctx, 'tasks.create');
  if (hasPreview(ctx)) return { value: { taskId: nextPreviewTaskId(db, ctx.target), preview: true } };
  const actor = operationActor(ctx);
  const { trial, digest } = ctx.target as Extract<OperationTarget, { runNumber: number }>;
  const created = createAutomationTask(tx, { ...ctx.automation!, project: project.id, revision: actor.revision }, {
    number: actor.runNumber,
    digest,
    trial,
    title: input.title,
    awaitReview: input.awaitReview ?? false,
  });
  return { value: { taskId: created.id, preview: false }, task: created.id };
}

function previewTaskRequest(db: DatabaseSync, ctx: BundleOperationContext, taskId: string, ai: ResolvedAutomationTaskAi): OperationResult {
  const value = { taskId, runId: nextPreviewRunId(db, ctx.target), preview: true };
  if (ai.kind === 'keep') return { value };
  return { value, evidence: { ...value, selectedAi: ai.kind === 'default' ? ai.first : ai.rows[0],
    ...(ai.kind === 'default' && { modelSummary: ai.summary }) } };
}

function createAndRequestTask(
  root: string,
  tx: ControlTx,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  input: Input<'tasks.createAndRequest'>,
  at: Date,
): OperationResult {
  const project = resolveAutomationProject(db, { defaultProject: ctx.project, scopeProject: ctx.scopeProject }, 'tasks.createAndRequest', input.projectId);
  checkTaskLimit(db, ctx, 'tasks.createAndRequest');
  const ai = resolveAutomationTaskAi(root, db, project.id, ctx.config, 'tasks.createAndRequest', input.ai, false);
  if (hasPreview(ctx)) {
    const taskId = nextPreviewTaskId(db, ctx.target);
    assertAutomationInstructionSize('tasks.createAndRequest', taskId, input.instruction, input.data !== undefined);
    return previewTaskRequest(db, ctx, taskId, ai);
  }
  const actor = operationActor(ctx);
  const { trial, digest } = ctx.target as Extract<OperationTarget, { runNumber: number }>;
  const created = createAutomationTaskAndRequest(tx, { ...ctx.automation!, project: project.id, revision: actor.revision }, {
    number: actor.runNumber,
    digest,
    trial,
    title: input.title,
    awaitReview: input.awaitReview ?? false,
    instruction: input.instruction,
    data: input.data,
    ai,
    at,
  });
  return {
    value: { taskId: created.task.id, runId: created.runId, preview: false },
    task: created.task.id,
    request: created.requestId,
    urgent: !trial && !!input.urgent,
  };
}

function requestTask(
  root: string,
  tx: ControlTx,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  input: Input<'tasks.request'>,
  at: Date,
): OperationResult {
  const overlay = readPreviewTaskOverlay(root, db, ctx, input.taskId);
  if (hasPreview(ctx) && isPreviewTaskId(input.taskId)) {
    if (!overlay?.created) throw new AlpacaworkError('not_found', 'tasks.request', 'Task does not exist');
    if (overlay.stopped) {
      throw new AlpacaworkError('conflict', 'tasks.request', 'Cannot perform tasks.request while task_stopped', undefined, { reason: 'task_stopped' });
    }
    checkTaskLimit(db, ctx, 'tasks.request', input.taskId);
    const ai = resolveAutomationTaskAi(root, db, overlay.projectId, ctx.config, 'tasks.request', input.ai, overlay.requested);
    assertAutomationInstructionSize('tasks.request', input.taskId, input.instruction, input.data !== undefined);
    return previewTaskRequest(db, ctx, input.taskId, ai);
  }
  const row = visibleTaskRow(db, ctx, 'tasks.request', input.taskId);
  assertAutomationTaskWrite(root, tx, db, ctx, row, 'tasks.request', overlay);
  checkTaskLimit(db, ctx, 'tasks.request', input.taskId);
  const placement = tx.runs.responsiblePlacement(input.taskId);
  const hasOwner = Boolean(placement || overlay?.requested);
  const tasks = tasksIn(tx), project = tasks.projectFor(input.taskId);
  const ai = resolveAutomationTaskAi(root, db, project, ctx.config, 'tasks.request', input.ai, hasOwner);
  if (hasPreview(ctx)) {
    assertAutomationInstructionSize('tasks.request', input.taskId, input.instruction, input.data !== undefined);
    if (!placement || ai.kind !== 'keep') return previewTaskRequest(db, ctx, input.taskId, ai);
    const settings = readAgentsSettings(root);
    if (!settings.ok) throw settings.error;
    const task = tasks.get(input.taskId);
    const plan = requestAiPlan(db, settings.config, placement, { taskId: input.taskId }, project,
      tx.runs.conversationHead(placement.id), tx.runs.conversationRuns(placement.id), {
        userNamed: false, automation: true, initial: initialPlacementValues(task.meta.log, placement.id, tx.runs.runsOfTask(task.id)),
      });
    return previewTaskRequest(db, ctx, input.taskId, { kind: 'default', first: plan.rows[0]!, summary: plan.summary });
  }
  const actor = operationActor(ctx);
  const { trial } = ctx.target as Extract<OperationTarget, { runNumber: number }>;
  const requested = requestSdkTask(tx, actor, {
    operation: 'tasks.request',
    taskId: input.taskId,
    instruction: input.instruction,
    data: input.data,
    ai,
    at,
  });
  return {
    value: { taskId: requested.task.id, runId: requested.runId, preview: false },
    task: requested.task.id,
    request: requested.requestId,
    urgent: !trial && !!input.urgent,
  };
}

function stopTask(
  root: string,
  tx: ControlTx,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  input: Input<'tasks.stop'>,
  record: OperationRecord,
): OperationResult {
  const overlay = readPreviewTaskOverlay(root, db, ctx, input.taskId);
  if (hasPreview(ctx) && isPreviewTaskId(input.taskId)) {
    if (!overlay?.created) throw new AlpacaworkError('not_found', 'tasks.stop', 'Task does not exist');
    return { value: { taskId: input.taskId, preview: true } };
  }
  const row = visibleTaskRow(db, ctx, 'tasks.stop', input.taskId);
  assertAutomationTaskWrite(root, tx, db, ctx, row, 'tasks.stop', overlay);
  if (hasPreview(ctx)) return { value: { taskId: input.taskId, preview: true } };
  const stopped = stopSdkTask(tx, operationActor(ctx), { taskId: input.taskId, opId: record.id });
  return { value: { taskId: stopped.id, preview: false }, stopOpId: record.id };
}

type LocalOperationName = Exclude<
  AutomationOperation,
  'agent.run' | 'coordinator.run' | 'destinations.get' | 'destinations.send' | 'settings.set' | 'tasks.wait' | FolderWriteOperation
>;

function localOperation(
  root: string,
  tx: ControlTx,
  db: DatabaseSync,
  ctx: BundleOperationContext,
  folder: BundleFolder,
  name: LocalOperationName,
  values: unknown,
  record: OperationRecord,
): OperationResult {
  switch (name) {
    case 'automation.get': return { value: { today: todayUsage(db, ctx, record.at) } };
    case 'settings.get': return { value: sdkSettings(createPersonSettings(root).values()) };
    case 'folder.list': {
      const { projectId } = values as Input<'folder.list'>;
      return { value: folder.list(db, projectId), evidence: null };
    }
    case 'folder.get': {
      const { path, projectId } = values as Input<'folder.get'>;
      const value = folder.get(db, path, projectId);
      return { value, evidence: { path, ...(projectId === undefined ? {} : { projectId }), digest: value.digest, bytes: value.content === null ? null : Buffer.byteLength(value.content) } };
    }
    case 'tasks.get': {
      const task = readSdkTask(root, db, ctx, 'tasks.get', (values as Input<'tasks.get'>).taskId);
      return { value: { task }, evidence: { id: task.id, title: task.title, state: task.state } };
    }
    case 'tasks.list':
      return { value: listSdkTasks(root, db, ctx, values as Input<'tasks.list'>, record.at) };
    case 'runs.get': {
      const run = readSdkRun(root, db, ctx, (values as Input<'runs.get'>).runId);
      return { value: { run }, evidence: { id: run.id, actualRunId: run.actualRunId, state: run.state } };
    }
    case 'coordinator.getContext': {
      if (ctx.config.uses?.coordinator !== true) {
        throw new AlpacaworkError('forbidden', 'coordinator.getContext', 'Declare uses.coordinator to read coordinator context');
      }
      const value = 'previewId' in ctx.target
        ? readCoordinatorContextForCaller(db, ctx.target.caller)
        : readCoordinatorContext(db);
      return { value, evidence: { hasMemo: value.memo !== null, messageCount: value.messages.length, truncated: value.truncated } };
    }
    case 'tasks.create':
      return createTask(tx, db, ctx, values as Input<'tasks.create'>);
    case 'tasks.createAndRequest':
      return createAndRequestTask(root, tx, db, ctx, values as Input<'tasks.createAndRequest'>, record.at);
    case 'tasks.request':
      return requestTask(root, tx, db, ctx, values as Input<'tasks.request'>, record.at);
    case 'tasks.stop':
      return stopTask(root, tx, db, ctx, values as Input<'tasks.stop'>, record);
    case 'tasks.comment': {
      const input = values as Input<'tasks.comment'>;
      allowedComment(root, db, ctx, input.taskId);
      if (!record.replaced) {
        const task = readTask(db, input.taskId, 'none', root);
        comment(tx, {
          actor: operationActor(ctx), runId: null, taskId: input.taskId, opId: record.id,
          expectedTaskHash: task.hash, title: input.title, description: input.description,
        });
      }
      return { value: { taskId: input.taskId, at: record.at.toISOString(), preview: record.replaced } };
    }
    case 'automation.disable':
      if (!record.replaced) {
        bundleLifecycle(db, root, readBundleAutomation(db, ctx.automation!.id),
          { kind: 'disabled' }, systemChangeReason(AUTOMATION_SYSTEM_REASONS.programDisabled), operationActor(ctx), record.at);
      }
      return { value: { preview: record.replaced } };
  }
}

/** The settings live in their own file, so the save is made between recording the call and recording its result. */
async function setSettings(
  root: string,
  ctx: BundleOperationContext,
  phase: BundlePhase,
  input: Input<'settings.set'>,
  evidence: Evidence,
  deps: OperatorDependencies,
  signal: AbortSignal,
  failedBeforeReserve: { value: boolean },
): Promise<unknown> {
  const record = withControlWrite(root, (_tx, db) => {
    permit(ctx, db, phase, 'settings.set', signal);
    const record: OperationRecord = { ...evidence, name: 'settings.set', id: randomUUID(), at: new Date(), ordinal: nextOrdinal(db, ctx) };
    reserveOperation(db, ctx, record);
    return record;
  });
  failedBeforeReserve.value = false;
  try {
    const values = record.replaced ? createPersonSettings(root).preview(input) : (await deps.saveSettings(input)).values;
    const value = automationOperations['settings.set'].output.parse({ ...sdkSettings(values), preview: record.replaced });
    withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, { value }));
    return value;
  } catch (error) {
    const fault = resolveOperationFault('settings.set', error, signal);
    withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, null, fault.recordCode));
    throw fault;
  }
}

async function waitTask(
  root: string,
  ctx: BundleOperationContext,
  phase: BundlePhase,
  input: Input<'tasks.wait'>,
  evidence: Evidence,
  signal: AbortSignal,
  startedAt: number,
  options: OperationCallOptions | undefined,
  clock: PhaseClockHandle | undefined,
  phaseMarginMs: number,
  failedBeforeReserve: { value: boolean },
): Promise<unknown> {
  // Always read the task state once before checking the deadline so an already-settled task returns even with <5s left.
  const initial = withControlWrite(root, (_tx, db) => {
    permit(ctx, db, phase, 'tasks.wait', signal);
    const state = readSdkTaskWaitingFor(root, db, ctx, 'tasks.wait', input.taskId);
    const record: OperationRecord = { ...evidence, name: 'tasks.wait', id: randomUUID(), at: new Date(), ordinal: nextOrdinal(db, ctx) };
    reserveOperation(db, ctx, record);
    if (state.preview || state.waitingFor !== 'ai') {
      const task = buildSdkTaskDetail(root, db, ctx, state, input.taskId);
      const value = automationOperations['tasks.wait'].output.parse({ task });
      finishOperation(db, ctx, record, { value, evidence: { id: task.id, title: task.title, state: task.state } });
      return { record, done: value };
    }
    return { record, done: null };
  });
  failedBeforeReserve.value = false;
  if (initial.done !== null) return initial.done;
  const { record } = initial;
  try {
    while (true) {
      if (signal.aborted) throw abortError('tasks.wait', signal);
      const remaining = operationRemainingMs('tasks.wait', startedAt, options, clock, Date.now(), phaseMarginMs);
      if (remaining !== null && remaining <= 0) {
        throw new AlpacaworkError('timeout', 'tasks.wait', 'The operation timed out');
      }
      try {
        await sleep(remaining === null ? 100 : Math.min(100, remaining), undefined, { signal });
      } catch {
        throw abortError('tasks.wait', signal);
      }
      const polled = readControl(root, db => {
        if (!ctx.permit(db, phase)) {
          throw new AlpacaworkError('aborted', 'tasks.wait', 'The automation was stopped');
        }
        const state = readSdkTaskWaitingFor(root, db, ctx, 'tasks.wait', input.taskId);
        if (state.waitingFor === 'ai') return null;
        return buildSdkTaskDetail(root, db, ctx, state, input.taskId);
      });
      if (polled !== null) {
        const value = automationOperations['tasks.wait'].output.parse({ task: polled });
        withControlWrite(root, (_tx, db) =>
          finishOperation(db, ctx, record, { value, evidence: { id: polled.id, title: polled.title, state: polled.state } }));
        return value;
      }
    }
  } catch (error) {
    const fault = resolveOperationFault('tasks.wait', error, signal);
    withControlWrite(root, (_tx, db) => finishOperation(db, ctx, record, null, fault.recordCode));
    throw fault;
  }
}

function resolveOperationTimeout(name: AutomationOperation, timeoutMs: unknown): number | undefined {
  if (timeoutMs === undefined) {
    if (name === 'tasks.wait') throw new AlpacaworkError('invalid', name, 'Provide timeoutMs for tasks.wait');
    return undefined;
  }
  return Math.ceil(validateOperationTimeout(name, timeoutMs)!);
}

/** A comment an automation writes goes through the other automations that ask for what automations write. */
const passComment = (ctx: BundleOperationContext, deps: OperatorDependencies, id: string, { taskId: task, title, description }: Input<'tasks.comment'>) =>
  deps.passWords?.({ id, actor: operationActor(ctx), writer: null, task, title, description, said: { kind: 'comment' } });

/** Both the IPC runner and a program credential use the same operation boundary and writer. */
export function createBundleOperator(root: string, ctx: BundleOperationContext, deps: OperatorDependencies): BundleCallbacks['operate'] {
  const { folder } = ctx;
  const perRunGate = new RunSlotGate(AGENT_RUN_PER_RUN_PARALLEL);
  const coordinatorGate = new RunSlotGate(1);
  const waitTracker = new AiWaitTracker();
  return async (phase, name, raw, signal, _number, options) => {
    const contract = automationOperations[name];
    const startedAt = Date.now();
    const failedBeforeReserve = { value: true };
    let writeCommitted = false;
    let evidence: Evidence | null = null;
    let held: Awaited<ReturnType<typeof passComment>>;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let callSignal = signal;
    try {
      withControlWrite(root, (_tx, db) => {
        permit(ctx, db, phase, name, signal);
        folder.checkTrial(db);
      });
      const timeoutMs = resolveOperationTimeout(name, options?.timeoutMs);
      const callOptions: OperationCallOptions | undefined = timeoutMs !== undefined
        ? { ...options, timeoutMs }
        : options;
      const input = contract.input.safeParse(raw ?? {});
      if (!input.success) {
        throw inputInvalidError(name, 'The operation input did not match its schema');
      }
      const parsed = input.data;
      evidence = { ...contract.record(parsed), replaced: contract.write && hasPreview(ctx) };
      if (!PHASE_MARGIN_OPERATIONS.has(name) && timeoutMs !== undefined) {
        const timeoutController = new AbortController();
        const remaining = operationRemainingMs(name, startedAt, callOptions, deps.clock, startedAt) ?? timeoutMs;
        if (remaining <= 0) {
          timeoutController.abort(new AlpacaworkError('timeout', name, 'The operation timed out'));
        } else {
          timeoutTimer = setTimeout(() => {
            timeoutController.abort(new AlpacaworkError('timeout', name, 'The operation timed out'));
          }, remaining);
          timeoutTimer.unref?.();
        }
        callSignal = AbortSignal.any([signal, timeoutController.signal]);
      }
      let result: unknown;
      if (name === 'tasks.wait') {
        result = await waitTask(root, ctx, phase, parsed as Input<'tasks.wait'>, evidence, signal, startedAt, callOptions, deps.clock,
          deps.timing?.phaseMarginMs ?? BUNDLE_PHASE_MARGIN_MS, failedBeforeReserve);
      } else if (name === 'settings.set') {
        result = await setSettings(root, ctx, phase, parsed as Input<'settings.set'>, evidence, deps, callSignal, failedBeforeReserve);
      } else if (name === 'coordinator.run') {
        result = await runCoordinator(root, ctx, phase, parsed as Input<'coordinator.run'>, evidence, deps, callSignal, startedAt, failedBeforeReserve,
          coordinatorGate, waitTracker, callOptions);
      } else if (contract.grant === 'ai') {
        result = await runAgent(root, ctx, phase, parsed as Input<'agent.run'>, evidence, deps, callSignal, startedAt, failedBeforeReserve,
          perRunGate, waitTracker, callOptions);
      } else if (contract.grant === 'destinations') {
        result = await askDestination(root, ctx, phase, name as 'destinations.get' | 'destinations.send',
          parsed as Input<'destinations.get'> | Input<'destinations.send'>,
          evidence, deps, callSignal, failedBeforeReserve);
      } else if (isFolderWrite(name)) {
        const write = parsed as Input<FolderWriteOperation>;
        const id = callOptions?.id === undefined ? randomUUID()
          : fileDigest(Buffer.from(JSON.stringify([operationRowsTarget(ctx), phase, callOptions.id])));
        const { project, path, record } = withControlWrite(root, (_tx, db) => {
          permit(ctx, db, phase, name, callSignal);
          const project = folder.resolveProject(db, name, write.projectId);
          const location = folder.locationFor(project);
          const path = location ? `${location.path}/${write.path}` : write.path;
          const record = { ...evidence!, name, id, at: new Date(), ordinal: nextOrdinal(db, ctx) };
          reserveOperation(db, ctx, record);
          return { project, path, record };
        });
        failedBeforeReserve.value = false;
        let simulated: FolderWrite | null = null;
        let fault: AlpacaworkError | undefined;
        try {
          const plan = withControlWrite(root, (_tx, db) => {
            permit(ctx, db, phase, name, callSignal);
            return folder.plan(db, project, name, write);
          });
          if (hasPreview(ctx)) simulated = plan.result;
          else requirePublished(folder.journal.putTaskFile({ task: project.id, name: path, opId: id, bytes: plan.bytes,
            expectedDigest: write.expectedDigest ?? undefined, result: plan.result, grant: db => {
              permit(ctx, db, phase, name, callSignal);
              folder.checkTrial(db);
              return { actor: operationActor(ctx), task: project.id };
            } }));
        } catch (error) {
          fault = resolveOperationFault(name, error, callSignal);
        }
        const saved = withControlWrite(root, (_tx, db) => {
          if (hasPreview(ctx)) {
            finishOperation(db, ctx, record, simulated && { value: simulated }, fault?.recordCode);
            return simulated;
          }
          const published = settleFolderWrite(db, id, name, fault?.recordCode);
          operationTouch(db, ctx);
          return published;
        });
        if (!saved) throw fault ?? new AlpacaworkError('temporary', name, 'The folder write did not publish');
        writeCommitted = true;
        if (!hasPreview(ctx)) {
          folder.acceptTrialWrite(project.id);
          await deps.changed?.(project.id);
        }
        result = saved;
      } else {
        const opId = randomUUID();
        held = name === 'tasks.comment' && !hasPreview(ctx) ? await passComment(ctx, deps, opId, parsed as Input<'tasks.comment'>) : undefined;
        const written = { ...parsed, ...held?.passed };
        let stopOpId: string | null = null;
        let stopRecord: OperationRecord | null = null;
        result = withControlWrite(root, (tx, db) => {
          permit(ctx, db, phase, name, callSignal);
          const record = { ...evidence!, name, id: opId, at: new Date(), ordinal: nextOrdinal(db, ctx) };
          reserveOperation(db, ctx, record);
          const outcome = localOperation(root, tx, db, ctx, folder, name as LocalOperationName, written, record);
          const value = contract.output.parse(outcome.value);
          finishOperation(db, ctx, record, outcome);
          if (outcome.stopOpId) {
            stopOpId = outcome.stopOpId;
            stopRecord = record;
          }
          return value;
        });
        if (stopOpId && stopRecord) {
          failedBeforeReserve.value = false;
          writeCommitted = true;
          const store = new RunStore(root, { busyTimeoutMs: 10_000 });
          try {
            new StopDeliveryOwner(store).completeOperation(stopOpId);
          } catch (error) {
            const fault = resolveOperationFault(name, error, callSignal, { committed: true });
            withControlWrite(root, (_tx, db) => finishOperation(db, ctx, stopRecord!, null, fault.recordCode));
            throw fault;
          } finally {
            store.close();
          }
        }
      }
      return contract.output.parse(result);
    } catch (error) {
      const fault = resolveOperationFault(name, error, callSignal, { committed: writeCommitted });
      if (failedBeforeReserve.value && !signal.aborted) withControlWrite(root, (_tx, db) => {
        if (!ctx.permit(db, phase)) return;
        const started = { ...(evidence ?? { target: null, input: null, replaced: false }), name, id: randomUUID(),
          at: new Date(), ordinal: nextOrdinal(db, ctx) };
        if (contract.grant === 'destinations') {
          started.input = null;
          const destination = started.target?.name;
          // An unrecognized destination argument may contain a private URL rather than a saved name.
          if (typeof destination !== 'string' || !ctx.config.uses?.destinations?.includes(destination)) started.target = null;
        }
        reserveOperation(db, ctx, started);
        finishOperation(db, ctx, started, null, fault.recordCode);
      });
      throw fault;
    } finally {
      await held?.release();
      clearTimeout(timeoutTimer);
    }
  };
}
