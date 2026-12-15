import { randomUUID } from 'node:crypto';
import type { AiRow, AiStackPrefix } from '@alpacawork/contract';
import { automationInputNote } from '@alpacawork/contract/automation';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { touch } from '@alpacawork/db';
import type { TaskBaseState } from '@alpacawork/raw';
import { MAX_INSTRUCTION_BYTES } from '@alpacawork/raw/values';
import { defaultAiStack } from '../ai-stack.js';
import { launchSnapshot, readAgentsSettings } from '../agents-settings.js';
import { PlacementCommands } from '../control/placement-commands.js';
import { RequestService } from '../control/requests.js';
import { ControlTaskCommands } from '../control/task-commands.js';
import { reportState } from '../control/task-reports.js';
import { tasksIn, type ControlTx } from '../control/task-transition.js';
import { AlpacaworkError } from './bundle-ipc.js';
import { frozenBundleAi, type BundleAutomation } from './bundle-store.js';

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

/** Single authoritative check for whether an automation can request or stop a task it directly created. */
export function automationTaskWriteConflict(facts: AutomationTaskEligibilityFacts): AutomationTaskConflictReason | null {
  if (facts.lifecycle !== 'active') return 'task_archived';
  if (facts.hold) return 'task_held';
  if (facts.baseState === 'stopped') return 'task_stopped';
  if (facts.baseState === 'waiting') return 'task_awaiting_review';
  if (facts.openUserQuestion) return 'task_open_user_question';
  if (facts.baseState === 'error' && facts.userRequested) return 'task_user_requested_error';
  return null;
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
  if (inputAi === undefined) {
    const settings = readAgentsSettings(root);
    if (settings.ok === false)
      throw new AlpacaworkError('temporary', operation, 'No usable AI is configured', 'ai_unavailable', { reason: 'no_ai' });
    const rows = defaultAiStack(settings.config);
    const first = rows[0];
    if (!first || !launchSnapshot(settings.config, first.agent, 'start', process.env.PATH ?? '', first.values).ok)
      throw new AlpacaworkError('temporary', operation, 'No usable AI is configured', 'ai_unavailable', { reason: 'no_ai' });
    return { kind: 'default', first };
  }
  const declared = config.uses?.ai;
  const aliases = Array.isArray(inputAi) ? inputAi : [inputAi];
  const selections = aliases.map(alias => {
    if (!declared || !Object.hasOwn(declared, alias))
      throw new AlpacaworkError('forbidden', operation, 'Use an AI declared by this automation');
    return declared[alias]!;
  });
  const rows: AiRow[] = [];
  for (const selection of selections) {
    try {
      rows.push({ agent: selection.agent, values: frozenBundleAi(root, selection).values });
    } catch {
      // Fall through to the next declared fallback alias in order.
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

export const taskOriginForRun = (automation: string, number: string) => `l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='automation'
  AND json_extract(l.entry,'$.origin.automationId')=${automation} AND json_extract(l.entry,'$.origin.runNumber')=${number}`;
