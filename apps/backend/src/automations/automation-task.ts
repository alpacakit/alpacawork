import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AiRow, AiStackPrefix } from '@alpacawork/contract';
import { automationInputNote } from '@alpacawork/contract/automation';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { isTaskDirectlyCreatedByAutomation } from '@alpacawork/contract/command-access';
import { evaluate, TASK_POLICY } from '@alpacawork/contract/task-policy';
import { Problem } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { hasOpenUserQuestion, type TaskBaseState, type TaskLog } from '@alpacawork/raw';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { MAX_INSTRUCTION_BYTES } from '@alpacawork/raw/values';
import { defaultAiStack } from '../ai-stack.js';
import { launchSnapshot, readAgentsSettings } from '../agents-settings.js';
import { PlacementCommands } from '../control/placement-commands.js';
import { RequestService } from '../control/requests.js';
import { ControlTaskCommands } from '../control/task-commands.js';
import { reportState } from '../control/task-reports.js';
import { tasksIn, type ControlTx } from '../control/task-transition.js';
import { AlpacaworkError } from './bundle-ipc.js';
import { frozenBundleAiFromSettings, type BundleAutomation } from './bundle-store.js';

export type AutomationTaskWritePurpose = 'instruction' | 'stop';

export type AutomationTaskConflictReason =
  | 'task_archived'
  | 'task_held'
  | 'task_stopped'
  | 'task_awaiting_review'
  | 'task_open_user_question'
  | 'task_user_requested_error';

export type AutomationTaskEligibilityFacts = {
  lifecycle: string;
  baseState: TaskBaseState;
  hold: boolean;
  userRequested: boolean;
  openUserQuestion: boolean;
};

export type AutomationTaskRow = {
  lifecycle: unknown;
  base_state: unknown;
  hold: unknown;
  user_requested: unknown;
  parent_id: unknown;
  project_task_id: unknown;
  origin: unknown;
};

export type AutomationTaskWriteEligibility =
  | { ok: true }
  | { ok: false; code: 'forbidden' }
  | { ok: false; code: 'conflict'; reason: AutomationTaskConflictReason };

/** Single authoritative public projection of a Task's automation origin. */
export function publicOrigin(value: unknown): { automationId: string; name: string; runNumber: number } | null {
  if (typeof value !== 'string') return null;
  const { automationId, name, runNumber } = JSON.parse(value) as AutomationOrigin;
  return { automationId, name, runNumber };
}

/** Single authoritative check for whether an automation can request or stop a task it directly created. */
export function automationTaskWriteConflict(
  facts: AutomationTaskEligibilityFacts,
  purpose: AutomationTaskWritePurpose,
): AutomationTaskConflictReason | null {
  if (facts.lifecycle !== 'active') return 'task_archived';
  const authority = evaluate(TASK_POLICY.requestAuthority, {
    baseState: facts.baseState,
    hold: facts.hold,
    userRequested: facts.userRequested,
    purpose,
  });
  if (authority.code === 'user_decides') {
    return facts.baseState === 'waiting' ? 'task_awaiting_review' : 'task_user_requested_error';
  }
  if (purpose === 'stop') return null;
  if (facts.hold) return 'task_held';
  if (facts.baseState === 'stopped') return 'task_stopped';
  if (facts.baseState === 'waiting') return 'task_awaiting_review';
  if (facts.openUserQuestion) return 'task_open_user_question';
  return null;
}

/** Single authoritative check combining direct-creation ownership and write eligibility facts. */
export function evaluateAutomationTaskWrite(
  row: AutomationTaskRow,
  logOrRead: readonly TaskLog[] | (() => readonly TaskLog[]),
  automation: Pick<BundleAutomation, 'id'> | null,
  purpose: AutomationTaskWritePurpose,
  stoppedOverride = false,
): AutomationTaskWriteEligibility {
  if (!automation || !isTaskDirectlyCreatedByAutomation(automation.id, {
    parentId: row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    project: String(row.project_task_id),
    originAutomationId: publicOrigin(row.origin)?.automationId ?? null,
  })) {
    return { ok: false, code: 'forbidden' };
  }
  const log = typeof logOrRead === 'function' ? logOrRead() : logOrRead;
  const conflict = automationTaskWriteConflict({
    lifecycle: String(row.lifecycle),
    baseState: stoppedOverride ? 'stopped' : String(row.base_state) as TaskBaseState,
    hold: Boolean(row.hold),
    userRequested: Boolean(row.user_requested),
    openUserQuestion: hasOpenUserQuestion(log),
  }, purpose);
  return conflict === null ? { ok: true } : { ok: false, code: 'conflict', reason: conflict };
}

const UNAVAILABLE_AI_REASONS = new Set(['agent_unavailable', 'invalid_selection', 'selection_required', 'agent_not_configured']);

function isUnavailableAiFailure(error: unknown): boolean {
  return error instanceof Problem && error.reason !== undefined && UNAVAILABLE_AI_REASONS.has(error.reason.kind);
}

export type ResolvedAutomationTaskAi =
  | { kind: 'keep' }
  | { kind: 'default'; first: AiRow }
  | { kind: 'explicit'; rows: readonly AiRow[] };

/** Resolve AI selection for tasks.request / tasks.createAndRequest against ownership and declared aliases. */
export function resolveAutomationTaskAi(
  root: string,
  config: AutomationConfig,
  operation: 'tasks.request' | 'tasks.createAndRequest',
  inputAi: string | readonly string[] | undefined,
  hasOwner: boolean,
): ResolvedAutomationTaskAi {
  if (hasOwner) {
    if (inputAi !== undefined)
      throw new AlpacaworkError('invalid', operation, 'Omit ai when the task already has an owner');
    return { kind: 'keep' };
  }
  const declared = config.uses?.ai;
  const selections = inputAi === undefined ? null : (Array.isArray(inputAi) ? inputAi : [inputAi]).map(alias => {
    if (!declared || !Object.hasOwn(declared, alias))
      throw new AlpacaworkError('forbidden', operation, 'Use an AI declared by this automation');
    return declared[alias]!;
  });
  const settings = readAgentsSettings(root);
  if (settings.ok === false) throw settings.error;
  if (selections === null) {
    const candidates = defaultAiStack(settings.config);
    let first: AiRow | undefined;
    for (const candidate of candidates) {
      try {
        if (launchSnapshot(settings.config, candidate.agent, 'start', process.env.PATH ?? '', candidate.values).ok) {
          first = candidate;
          break;
        }
      } catch (error) {
        if (!isUnavailableAiFailure(error)) throw error;
      }
    }
    if (!first)
      throw new AlpacaworkError('temporary', operation, 'No usable AI is configured', 'ai_unavailable', { reason: 'no_ai' });
    return { kind: 'default', first };
  }
  const rows: AiRow[] = [];
  for (const selection of selections) {
    try {
      rows.push({ agent: selection.agent, values: frozenBundleAiFromSettings(settings.config, selection).values });
    } catch (error) {
      if (!isUnavailableAiFailure(error)) throw error;
    }
  }
  if (!rows.length)
    throw new AlpacaworkError('temporary', operation, 'The declared AI is currently unavailable', 'ai_unavailable', { reason: 'no_ai' });
  return { kind: 'explicit', rows };
}

export type AutomationTaskIdentity = Pick<BundleAutomation, 'id' | 'revision' | 'name'> & { project: string };
export type AutomationTaskActor = { kind: 'automation'; automationId: string; revision: number; runNumber: number };

export function createAutomationTask(
  tx: ControlTx,
  automation: AutomationTaskIdentity,
  options: { number: number; digest?: string; trial: boolean; title: string; awaitReview: boolean },
) {
  const reference = { automationId: automation.id, revision: automation.revision, runNumber: options.number };
  return ControlTaskCommands.createAutomationTask(tx, {
    project: automation.project,
    title: options.title,
    origin: {
      ...reference,
      ...(options.digest ? { digest: options.digest } : {}),
      name: automation.name,
      ...(options.trial ? { trial: true } : {}),
    },
    awaitReview: options.awaitReview,
  });
}

export function assertAutomationInstructionSize(
  operation: 'tasks.request' | 'tasks.createAndRequest',
  taskId: string,
  instruction: string,
  hasData: boolean,
  requestId = '00000000-0000-0000-0000-000000000000',
): string {
  const body = instruction + (hasData ? automationInputNote(taskId, requestId) : '');
  if (Buffer.byteLength(body) > MAX_INSTRUCTION_BYTES)
    throw new AlpacaworkError('invalid', operation, 'Shorten the instruction to fit the reference data note');
  return body;
}

export function requestAutomationTask(
  tx: ControlTx,
  actor: AutomationTaskActor,
  options: {
    operation: 'tasks.request' | 'tasks.createAndRequest';
    taskId: string;
    instruction: string;
    data?: unknown;
    ai: ResolvedAutomationTaskAi;
    at: Date;
  },
) {
  const { root, connection } = tx.store;
  const requestId = randomUUID();
  const body = assertAutomationInstructionSize(options.operation, options.taskId, options.instruction, options.data !== undefined, requestId);

  let placement = tx.runs.responsiblePlacement(options.taskId);
  let aiStack: AiStackPrefix | undefined;
  if (!placement) {
    const current = tasksIn(tx).get(options.taskId);
    if (options.ai.kind === 'keep')
      throw new Error('An ownerless task requires a resolved AI before requesting');
    if (options.ai.kind === 'explicit') {
      aiStack = [...options.ai.rows, 'stop' as const];
      placement = new PlacementCommands(root).placeNewResponsibleIn(tx, {
        taskId: options.taskId,
        expectedTaskHash: current.hash,
        aiStack,
        selected: options.ai.rows[0]!.values,
      }, actor).placement;
    } else {
      placement = new PlacementCommands(root).placeNewResponsibleIn(tx, {
        taskId: options.taskId,
        expectedTaskHash: current.hash,
        profileKey: options.ai.first.agent,
        selected: options.ai.first.values,
      }, actor).placement;
    }
  }

  const ready = tasksIn(tx).get(options.taskId);
  const receipt = new RequestService(root).requestIn({
    taskId: options.taskId,
    body,
    requestId,
    expectedTaskHash: ready.hash,
    expectedPlacementRevision: placement.revision,
    ...(aiStack ? { aiStack } : {}),
  }, { purpose: 'instruction', actor }, connection);

  if (options.data !== undefined) {
    connection.prepare('INSERT INTO automation_task_inputs(request_id,task_id,data,saved_at) VALUES (?,?,?,?)')
      .run(receipt.requestId, options.taskId, JSON.stringify(options.data), options.at.toISOString());
    touch(connection, { kind: 'task', id: options.taskId });
  }
  return { task: tasksIn(tx).get(options.taskId), requestId: receipt.requestId, runId: receipt.runId };
}

export function createAutomationTaskAndRequest(
  tx: ControlTx,
  automation: AutomationTaskIdentity,
  options: {
    number: number;
    digest?: string;
    trial: boolean;
    title: string;
    awaitReview: boolean;
    instruction: string;
    data?: unknown;
    ai: ResolvedAutomationTaskAi;
    at: Date;
  },
) {
  const actor: AutomationTaskActor = {
    kind: 'automation',
    automationId: automation.id,
    revision: automation.revision,
    runNumber: options.number,
  };
  const task = createAutomationTask(tx, automation, options);
  return requestAutomationTask(tx, actor, {
    operation: 'tasks.createAndRequest',
    taskId: task.id,
    instruction: options.instruction,
    data: options.data,
    ai: options.ai,
    at: options.at,
  });
}

export function stopAutomationTask(
  tx: ControlTx,
  actor: AutomationTaskActor,
  options: { taskId: string; opId: string },
) {
  const task = tasksIn(tx).get(options.taskId);
  reportState(tx, {
    actor,
    runId: null,
    taskId: task.id,
    opId: options.opId,
    expectedTaskHash: task.hash,
    state: 'stopped',
    intent: 'stop',
  });
  return tasksIn(tx).get(options.taskId);
}
