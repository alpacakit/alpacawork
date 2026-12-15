import { randomUUID } from 'node:crypto';
import type { AiRow, AiStackPrefix } from '@alpacawork/contract';
import { automationInputNote } from '@alpacawork/contract/automation';
import type { AutomationConfig, SdkAi } from '@alpacawork/contract/automation-program';
import type { ReadRunRecord } from '@alpacawork/contract/run';
import { evaluate, TASK_POLICY } from '@alpacawork/contract/task-policy';
import { Problem } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { hasOpenUserQuestion, type TaskActor, type TaskBaseState, type TaskLog } from '@alpacawork/raw';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { MAX_INSTRUCTION_BYTES } from '@alpacawork/raw/values';
import { defaultAiStack } from '../ai-stack.js';
import { launchSnapshot, readAgentsSettings, type AgentsSettings } from '../agents-settings.js';
import type { Caller } from '../control/authorize.js';
import { PlacementCommands } from '../control/placement-commands.js';
import { conversationRequiresReview, RequestService } from '../control/requests.js';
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
  | 'task_user_requested_error'
  | 'conversation_requires_review';

export type AutomationTaskEligibilityFacts = {
  lifecycle: string;
  baseState: TaskBaseState;
  hold: boolean;
  userRequested: boolean;
  openUserQuestion: boolean;
  conversationRequiresReview?: boolean;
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
  if (facts.conversationRequiresReview) return 'conversation_requires_review';
  return null;
}

/** Single authoritative check for whether an external SDK caller can currently send tasks.request to a task. */
export function externalTaskCanRequest(facts: {
  callerKind: Caller['kind'];
  lifecycle: string;
  head: Pick<ReadRunRecord, 'state' | 'reason'> | null | undefined;
}): boolean {
  return facts.callerKind === 'human' && facts.lifecycle === 'active' && !conversationRequiresReview(facts.head);
}

/** Single authoritative check combining direct-creation ownership and write eligibility facts. */
export function evaluateAutomationTaskWrite(
  row: AutomationTaskRow,
  logOrRead: readonly TaskLog[] | (() => readonly TaskLog[]),
  automation: Pick<BundleAutomation, 'id'> | null,
  purpose: AutomationTaskWritePurpose,
  stoppedOverride = false,
  head: Pick<ReadRunRecord, 'state' | 'reason'> | null | undefined = null,
): AutomationTaskWriteEligibility {
  if (!automation || publicOrigin(row.origin)?.automationId !== automation.id || row.parent_id !== row.project_task_id) {
    return { ok: false, code: 'forbidden' };
  }
  const log = typeof logOrRead === 'function' ? logOrRead() : logOrRead;
  const conflict = automationTaskWriteConflict({
    lifecycle: String(row.lifecycle),
    baseState: stoppedOverride ? 'stopped' : String(row.base_state) as TaskBaseState,
    hold: Boolean(row.hold),
    userRequested: Boolean(row.user_requested),
    openUserQuestion: hasOpenUserQuestion(log),
    conversationRequiresReview: conversationRequiresReview(head),
  }, purpose);
  return conflict === null ? { ok: true } : { ok: false, code: 'conflict', reason: conflict };
}

const UNAVAILABLE_AI_REASONS = new Set(['agent_unavailable', 'invalid_selection', 'selection_required', 'agent_not_configured']);
const INVALID_AI_REASONS = new Set(['invalid_selection', 'selection_required']);
const EXTERNAL_UNAVAILABLE_AI_REASONS = new Set(['agent_unavailable', 'agent_not_configured']);

function isUnavailableAiFailure(error: unknown): boolean {
  return error instanceof Problem && error.reason !== undefined && UNAVAILABLE_AI_REASONS.has(error.reason.kind);
}

export type ResolvedAutomationTaskAi =
  | { kind: 'keep' }
  | { kind: 'default'; first: AiRow }
  | { kind: 'explicit'; rows: readonly AiRow[] };

function resolveDefaultTaskAi(
  config: AgentsSettings,
  operation: 'tasks.request' | 'tasks.createAndRequest',
): ResolvedAutomationTaskAi {
  const candidates = defaultAiStack(config);
  let first: AiRow | undefined;
  for (const candidate of candidates) {
    try {
      if (launchSnapshot(config, candidate.agent, 'start', process.env.PATH ?? '', candidate.values).ok) {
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
  if (selections === null) return resolveDefaultTaskAi(settings.config, operation);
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

/** Resolve AI selection for external SDK tasks.request / tasks.createAndRequest against configured agents. */
export function resolveExternalTaskAi(
  root: string,
  operation: 'tasks.request' | 'tasks.createAndRequest',
  inputAi: SdkAi | readonly SdkAi[] | undefined,
  hasOwner: boolean,
): ResolvedAutomationTaskAi {
  if (hasOwner) {
    if (inputAi !== undefined)
      throw new AlpacaworkError('invalid', operation, 'Omit ai when the task already has an owner');
    return { kind: 'keep' };
  }
  const settings = readAgentsSettings(root);
  if (settings.ok === false) throw settings.error;
  if (inputAi === undefined) return resolveDefaultTaskAi(settings.config, operation);
  const selections = Array.isArray(inputAi) ? inputAi : [inputAi];
  const rows: AiRow[] = [];
  for (const selection of selections) {
    if (!Object.hasOwn(settings.config.agents, selection.agent)) {
      throw new AlpacaworkError('invalid', operation, `Unknown agent "${selection.agent}"`);
    }
    const requested = {
      ...(selection.model !== undefined ? { model: selection.model } : {}),
      ...(selection.effort !== undefined ? { effort: selection.effort } : {}),
    };
    try {
      const snap = launchSnapshot(settings.config, selection.agent, 'start', process.env.PATH ?? '', requested);
      if (!snap.ok) continue;
      if ((selection.model !== undefined && snap.launch.values.model !== selection.model) ||
          (selection.effort !== undefined && snap.launch.values.effort !== selection.effort)) {
        throw new AlpacaworkError('invalid', operation, 'Choose a valid model and effort for this agent');
      }
      rows.push({ agent: selection.agent, values: snap.launch.values });
    } catch (error) {
      if (error instanceof AlpacaworkError) throw error;
      if (error instanceof Problem && error.reason !== undefined) {
        if (INVALID_AI_REASONS.has(error.reason.kind)) {
          throw new AlpacaworkError('invalid', operation, error.message);
        }
        if (EXTERNAL_UNAVAILABLE_AI_REASONS.has(error.reason.kind)) continue;
      }
      throw error;
    }
  }
  if (!rows.length)
    throw new AlpacaworkError('temporary', operation, 'No usable AI is configured', 'ai_unavailable', { reason: 'no_ai' });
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

export function requestSdkTask(
  tx: ControlTx,
  actor: TaskActor,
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
  return requestSdkTask(tx, actor, {
    operation: 'tasks.createAndRequest',
    taskId: task.id,
    instruction: options.instruction,
    data: options.data,
    ai: options.ai,
    at: options.at,
  });
}

export function stopSdkTask(
  tx: ControlTx,
  actor: TaskActor,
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

export const taskOriginForRun = (automation: string, number: string) => `l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation'
  AND json_extract(l.entry,'$.origin.automationId')=${automation} AND json_extract(l.entry,'$.origin.runNumber')=${number}`;
