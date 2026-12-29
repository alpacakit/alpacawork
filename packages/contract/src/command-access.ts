/**
 * Who may do what: the one table of grants and the pure decisions shared by authorization and command help.
 * Callers supply facts; this module neither reads the database nor identifies the caller.
 */
import { Problem, PROBLEM_CODE, type FaultReason } from '@alpacawork/core';
import { TASK_POLICY, evaluate } from './task-policy.js';
import { speaksForUser, type TaskActor, type TaskKind, type TaskState, type TaskBaseState } from '@alpacawork/raw';

type CoordinatorSource = Extract<TaskActor, { kind: 'main' }>['provider'];
type OutsideCoordinatorSource = Exclude<CoordinatorSource, 'screen'>;
/** Optional words recorded with a coordinator write; never an authorization input. */
export type Quote = NonNullable<Extract<TaskActor, { kind: 'main' }>['quote']>;
/**
 * Who calls, as resolveCaller identified them. A Run is one of a current placement (an owner Run is its Task's
 * responsible's). A coordinator speaks in the screen's conversation, through the agent its Run uses, or in an outside
 * Claude Code or Codex conversation. The screen Run identifies its coordinator for writes and their receipt replays.
 * Anyone else is a person.
 */
export type Caller =
  | { kind: 'run'; runId: string; placementId: string; taskId: string; role: 'owner' | 'worker'; responsible: boolean }
  | { kind: 'automation_agent_run'; runId: string; projectId: string | null }
  | { kind: 'automation_coordinator_run'; runId: string; automationUuid: string; automationId: string;
      revision: number; runNumber: number; operationId: string; projectId: string; awaitReview: boolean;
      triggerTaskId: string | null }
  | ({ kind: 'coordinator'; conversation: string } &
    ({ source: 'screen'; runId: string } | { source: OutsideCoordinatorSource }))
  | { kind: 'program'; attemptId: string; automationUuid: string; automationId: string; revision: number; runNumber: number;
      stage: 'condition' | 'action'; project: string | null; triggerTaskId: string | null; trial: boolean }
  | { kind: 'program'; attemptId: string; previewActor: TaskActor; stage: 'condition' | 'action'; project: string | null }
  | { kind: 'human' };

export type AutomationAiCaller = Extract<Caller, { kind: 'automation_agent_run' | 'automation_coordinator_run' }>;
export type AutomationCaller = Extract<Caller, { kind: 'program' | 'automation_agent_run' | 'automation_coordinator_run' }>;
export type NonAutomationCaller = Exclude<Caller, AutomationCaller>;
export function isAutomationAiCaller(caller: Caller): caller is AutomationAiCaller {
  return caller.kind === 'automation_agent_run' || caller.kind === 'automation_coordinator_run';
}
export function isAutomationCaller(caller: Caller): caller is AutomationCaller {
  return caller.kind === 'program' || isAutomationAiCaller(caller);
}

export const automationProgramCommands = ['automation/operate'] as const;

/** One Task as the table reads it. */
export type TaskFacts = {
  id: string;
  kind: TaskKind;
  parentId: string | null;
  /** The project it belongs to (`TaskTree.owningProject`): itself for a project. */
  project: string;
  state: TaskState;
  userRequested: boolean;
  /** contract `awaitsReview`: waiting for the user's review, or such a wait held. */
  baseState: TaskBaseState; hold: boolean;
  /** Derived from the Task's own log; absence does not authorize question completion. */
  openUserQuestion?: boolean;
  /** Automation that created this Task (from ordinal 0 log entry's origin.automationId), or null if none. */
  originAutomationId?: string | null;
};
/** What a decision reads besides the caller and the action. */
export type Facts = {
  /**
   * The Task acted on: a new Task's parent (null for a root project), a stopped Run's Task, the Task a question was
   * asked on, the Task a file belongs to; null for an act about no Task.
   */
  task: TaskFacts | null;
  /** The project of a Run caller's own Task; null for any other caller. */
  runProject: string | null;
  /** The projects above that project, nearest first (their policies reach the Run's launches); none when left out. */
  runProjectsAbove?: readonly string[];
  /** The state of a Run caller's own Task (held keeps its Runs to the acts a row lets while held); null for any other. */
  runState: TaskState | null;
  /** Check the installed add-on named by a project file write. */
  isInstalledAddon?: (name: string) => boolean;
  /** Optional record fields; neither changes permission. */
  quote: Quote | null;
  message?: string;
};

type UpdateField = 'title' | 'values' | 'cwd' | 'color' | 'alias' | 'userRequested' | 'analysisSubject';
/** What the caller asks to do, with what decides who may do it. */
export type Action =
  | { name: 'automation.types' | 'automation.get' | 'automation.list' | 'automation.calendar' | 'automation.run.list' | 'automation.run.get' |
      'automation.save' | 'automation.pull' | 'automation.versions' | 'automation.rename' | 'automation.destination.list' |
      'automation.preview' | 'automation.try' |
      'automation.new' | 'automation.enable' | 'automation.disable' | 'automation.approval.set' |
      'automation.result.set' | 'automation.result.read' | 'automation.pass' |
      'automation.restore' | 'automation.delete' | 'automation.signal' | 'automation.input' | 'automation.run.now' | 'automation.run.stop' |
      'automation.destination.set' | 'automation.destination.set.from_request' | 'automation.hook.new' | 'automation.hook.rotate' | 'automation.hook.delete' | 'automation.hook.get' }
  | { name: 'automation.operate' }
  | { name: 'sdk.write' }
  /** One Task: task get, task returns, a question's text, a file read; run get reads its Run's Task. */
  | { name: 'task.read' }
  /** The tree (task list): a Run reads its own project's. */
  | { name: 'task.list' }
  /** task new, --plan-file too: --from-user (true), --no-from-user (false), or neither (null). */
  | { name: 'task.new'; kind: TaskKind; userRequested: boolean | null }
  | { name: 'task.update'; fields: readonly [UpdateField, ...UpdateField[]] }
  /** The new parent and the Tasks above it, nearest first. */
  | { name: 'task.move'; to: readonly string[] }
  | { name: 'task.archive' | 'task.delete' | 'task.restore' }
  /** task report --state: waiting is an owner's question, the user's review submission, or a hold's return. */
  | { name: 'task.report'; state: TaskState; checkpoint?: boolean }
  | { name: 'task.withdraw' }
  | { name: 'task.comment'; urgent: boolean }
  /** task request to the Task's responsible, or to a worker of the Task that --agent names. */
  | { name: 'task.request'; worker: boolean }
  /** The original destination of a question (null: the user). */
  | { name: 'task.decide' }
  | { name: 'task.answer'; askedTo: string | null; closed?: boolean }
  | { name: 'dependency.write' }
  | { name: 'agent.assign'; worker: boolean; replace?: boolean }
  | { name: 'agent.release'; worker: boolean }
  | { name: 'agent.handover' }
  /** run stop: the Task acted on is the Run's. */
  | { name: 'run.stop' }
  | { name: 'deliverable.write' }
  | { name: 'file.write'; path?: string }
  /** field list reads the workspace's field definitions; field set and field delete change them. */
  | { name: 'field.list' | 'field.set' | 'field.delete' }
  /** field use: the Task acted on is the project whose own schema it replaces. */
  | { name: 'field.use' }
  /**
   * screen: the person's screen (its index and the reads made from it, the person's own state it keeps, voice input).
   * runtime: the running serve's own control and status (quiesce, preflight, readiness, diagnostics), the release's.
   * release: building releases and switching this PC's serve between them, decided on the Run's own Task.
   */
  | { name: 'update.review' | 'update.confirm' | 'update.cancel' | 'update.automatic' | 'update.check' }
  /** settings get and settings set: the person's own settings, the screen's and the AI's reply language. */
  | { name: 'settings.read' | 'settings.set' }
  /**
   * The settings a project can decide for itself, workspace-wide or for the project acted on. The definitions in
   * scoped-settings narrow each one further: which a Run reads, and which only a person changes.
   */
  | { name: 'scoped-settings.read' | 'scoped-settings.set' | 'scoped-settings.set.person' }
  /** snippet list, get, set and delete: the texts the person calls in the input. */
  | { name: 'snippet.list' | 'snippet.read' | 'snippet.add' | 'snippet.set' }
  /** host measurements: numbers this machine and the open screens recorded, which name no task. */
  | { name: 'host.measurements' }
  | { name: 'check.project' | 'check.promote' | 'check.global' | 'checklist.manage' | 'checklist.result' }
  /** policy set: the global policy and each project's own. */
  | { name: 'policy.set' }
  /** change-history exclusions set and add: what every view of the change history leaves out. */
  | { name: 'change-exclusions.set' }
  | { name: 'screen' | 'coordinator.screen' | 'coordinator.memo' | 'coordinator.message' | 'runtime' | 'config.inspect' | 'config.set' | 'model.rules.write' | 'admin' | 'release' };

/**
 * Who a grant names. own: the Task's responsible Run. parent: the responsible Run of the Task's parent. placement: a
 * Run of a current placement of the Task. asked: whoever the question asked. responsible: the responsible Run of any
 * Task. user: a person or coordinator (raw speaksForUser).
 */
type Grant = Extract<FaultReason, { kind: 'authorization_required' }>['grants'][number];
export type Seat = Grant[0];
/** What a grant also requires: of the Task, or (within) that a move keeps it below the Run's own Task. */
type Condition = Exclude<Grant[number], Seat>;
/**
 * One act: who may do it, and whether a Run whose own Task is held may do it too (whatever Task it acts on).
 */
export type Row = { readonly grants: readonly Grant[]; readonly whileHeld?: true };

/**
 * Who may do what: the only table. A Run acts only in its own project (its seats include its Task, its Task's children,
 * the Task its question went to and project-wide records) and reads only there. While its own Task is held, a Run
 * only reads, reports work,
 * asks, withdraws and records (an urgent comment and a file are records too): the rows marked whileHeld.
 * It neither works on its own Task nor acts on its children, whom it would otherwise instruct, stop or rearrange.
 * Task management belongs to a person or coordinator. Approval requirements are skill promises; these grants do
 * not confer the owner's reporting, question, checkpoint or worker-instruction duties, or human-only server access.
 */
export const ACTIONS = {
  'automation.operate': { grants: [] },
  'sdk.write': { grants: [['human']] },
  'automation.types': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.pull': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.versions': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.destination.list': { grants: [['run','same_project'], ['automation_ai', 'same_project'], ['user']], whileHeld: true },
  'automation.save': { grants: [['run', 'same_project'], ['user']] },
  'automation.rename': { grants: [['user']] },
  'automation.get': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.list': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.calendar': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.run.list': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.run.get': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'automation.preview': { grants: [['run'], ['user']], whileHeld: true },
  'automation.try': { grants: [['run', 'same_project'], ['user']] },
  'automation.new': { grants: [['run', 'same_project'], ['user']] },
  'automation.enable': { grants: [['run', 'same_project'], ['user']] },
  /** Whether an automation's new versions wait for a person to enable them: only a person decides, never an edit's author or the coordinator. */
  'automation.approval.set': { grants: [['human']] },
  'automation.result.set': { grants: [['user']] },
  /** Only the person opening a result reads it. */
  'automation.result.read': { grants: [['human']] },
  /** The person sees what automations did with words on the screen, and stops waiting for them. */
  'automation.pass': { grants: [['human']] },
  'automation.disable': { grants: [['run', 'same_project'], ['user']] },
  'automation.restore': { grants: [['user']] },
  'automation.delete': { grants: [['user']] },
  'automation.destination.set': { grants: [['human']] },
  'automation.destination.set.from_request': { grants: [['screen_coordinator']] },
  'automation.hook.new': { grants: [['user']] },
  'automation.hook.rotate': { grants: [['human']] },
  'automation.hook.delete': { grants: [['human']] },
  'automation.hook.get': { grants: [['human']] },
  'automation.signal': { grants: [['run', 'same_project'], ['user']] },
  'automation.input': { grants: [['run', 'same_project'], ['automation_ai', 'same_project'], ['user']], whileHeld: true },
  'automation.run.stop': { grants: [['user']] },
  'automation.run.now': { grants: [['run', 'same_project'], ['user']] },
  /** A Run reads its own project, and the projects above it whose policies its launches carry. */
  'task.read': { grants: [['run', 'same_project'], ['run', 'project_above'], ['automation_ai', 'same_project'], ['automation_ai', 'project_above'], ['user']], whileHeld: true },
  'task.list': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  /** Directly below a project. Children have their own grant. */
  'task.new': { grants: [['own'], ['automation_coordinator', 'same_project'], ['user']] },
  'task.new.child': { grants: [['own']] },
  /** A task requested by the user, as the person or coordinator records it. */
  'task.new.from_user': { grants: [['user']] },
  'task.new.project': { grants: [['user']] },
  'task.update.title': { grants: [['own'], ['parent'], ['user']] },
  /** A Task's values; a project's are its summary and its policy. */
  'task.update.values': { grants: [['own'], ['parent'], ['user']] },
  'task.update.analysisSubject': { grants: [['own'], ['parent'], ['user']] },
  'task.update.cwd': { grants: [['user']] },
  'task.update.color': { grants: [['user']] },
  'task.update.alias': { grants: [['user']] },
  'task.update.userRequested': { grants: [['user']] },
  'task.move': { grants: [['parent', 'within'], ['user']] },
  'task.archive': { grants: [['user']] },
  'task.delete': { grants: [['user']] },
  'task.restore': { grants: [['user']] },
  /** Own reports preserve holds; management reports to the current base restore them. */
  'task.report.doing': { grants: [['own'], ['user', 'held']], whileHeld: true },
  'task.report.waiting': { grants: [['own']], whileHeld: true },
  /** The user's proxy submits a finished Task's result for review; the transition checks the Task's facts. */
  'task.review': { grants: [['user']] },
  'task.report.done': { grants: [['own']] },
  'task.checkpoint': { grants: [['own']] },
  /** The user's proxy can complete a Task with an open user question. Review approval uses task decide. */
  'task.confirm': { grants: [['user']] },
  'task.report.stopped': { grants: [['own'], ['parent'], ['user']] },
  'task.report.restore': { grants: [['parent', 'held'], ['user', 'held']] },
  'task.report.held': { grants: [['user']] },
  'task.withdraw': { grants: [['own']], whileHeld: true },
  'task.comment': { grants: [['run', 'same_project'], ['automation_coordinator', 'automation_commentable'], ['user']], whileHeld: true },
  'task.comment.urgent': { grants: [['own']], whileHeld: true },
  /** A parent responsible, person or coordinator instructs the Task's responsible. */
  'task.request': { grants: [['parent'], ['automation_coordinator', 'automation_direct'], ['user']] },
  'task.request.worker': { grants: [['own']] },
  /**
   * A failed request from the user is retried only by their proxy. Stopping a waiting review also remains their
   * decision; an ordinary instruction to that waiting Task uses the usual parent/user grant.
   */
  'task.request.user': { grants: [['user']] },
  'task.report.stopped.user': { grants: [['user']] },
  'task.decide': { grants: [['own'], ['parent'], ['user']] },
  'task.answer': { grants: [['asked']] },
  'dependency.write': { grants: [['parent'], ['user']] },
  'agent.assign': { grants: [['parent'], ['automation_coordinator', 'automation_direct'], ['user']] },
  'agent.assign.replace': { grants: [['parent'], ['user']] },
  'agent.handover': { grants: [['parent'], ['user']] },
  'agent.release': { grants: [['parent'], ['user']] },
  'agent.assign.worker': { grants: [['own'], ['user']] },
  'agent.release.worker': { grants: [['own'], ['user']] },
  'run.stop': { grants: [['parent'], ['user']] },
  'deliverable.write': { grants: [['placement'], ['user']], whileHeld: true },
  'file.write': { grants: [['placement'], ['human'], ['run', 'same_project', 'project_addon']], whileHeld: true },
  'field.list': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  /** Field definitions are shared by every project: only a person or the coordinator changes them. */
  'field.set': { grants: [['user']] },
  'field.delete': { grants: [['user']] },
  /** A project's schema (which fields, in what order): also a responsible Run of a Task in that project. */
  'field.use': { grants: [['responsible', 'same_project'], ['user']] },
  'update.review': { grants: [['human']] },
  'update.confirm': { grants: [['human']] },
  'update.cancel': { grants: [['human']] },
  'update.automatic': { grants: [['human']] },
  'update.check': { grants: [['human']] },
  'screen': { grants: [['human']] },
  'coordinator.screen': { grants: [['human']] },
  'coordinator.memo': { grants: [['screen_coordinator']] },
  'coordinator.message': { grants: [['user']] },
  'runtime': { grants: [['human']] },
  'config.inspect': { grants: [['user']] },
  'config.set': { grants: [['user']] },
  'model.rules.write': { grants: [['user']] },
  'policy.set': { grants: [['user']] },
  /** Not a Run: it could keep its own changes from the reader. */
  'change-exclusions.set': { grants: [['user']] },
  /**
   * The person's settings, read and saved by the person and the coordinator that talks with them. A Run hears the user
   * only through quoted words, so it neither reads nor changes them.
   */
  'settings.read': { grants: [['user']] },
  'settings.set': { grants: [['user']] },
  /** A Run reads the settings that decide its own work (its limits, how automation edits apply), in its own project. */
  'scoped-settings.read': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'scoped-settings.set': { grants: [['user']] },
  /** Whether saved automation edits need a person is decided only by a person, never by an edit's author or the coordinator. */
  'scoped-settings.set.person': { grants: [['human']] },
  'check.project': { grants: [['user'], ['run', 'same_project']] },
  'check.promote': { grants: [['user'], ['responsible', 'same_project']] },
  'check.global': { grants: [['user']] },
  'checklist.manage': { grants: [['own']] },
  'checklist.result': { grants: [['placement']] },
  'host.measurements': { grants: [['run'], ['automation_ai'], ['user']], whileHeld: true },
  'snippet.list': { grants: [['user'], ['run'], ['automation_ai']] },
  'snippet.add': { grants: [['user'], ['run']] },
  'snippet.read': { grants: [['user']] },
  'snippet.set': { grants: [['user']] },
  'admin': { grants: [['human']] },
  /** A project's policy names who releases: a person, or the responsible of the Task the user asked for it. */
  'release': { grants: [['own'], ['human']] },
} as const satisfies Record<string, Row>;
export type Act = keyof typeof ACTIONS;
/** Whether the table lets some Run do `act`: else no Run's facts need reading to refuse it. */
export const runMayDo = (act: Act): boolean =>
  (ACTIONS[act].grants as readonly Grant[]).some(([seat]) => seat !== 'user' && seat !== 'human' && seat !== 'screen_coordinator');

/** Who the history and a Request record as acting (omitted for read-only callers), and where a Run reads. */
export type Decision =
  | { readOnly?: false; actor: TaskActor; readScope: string | null }
  | { readOnly: true; actor?: undefined; readScope: string | null };

/** Shared report meaning for authorization and execution. A Run manages other Tasks, reports on its own. */
export function reportIntent(task: Pick<TaskFacts, 'id' | 'baseState' | 'hold' | 'openUserQuestion'>, state: TaskState,
  caller: Caller, confirmation = false) {
  return evaluate(TASK_POLICY.intent, { ...task, state,
    reporter: caller.kind !== 'run' ? 'outside' : caller.taskId === task.id ? 'own' : 'other', confirmation });
}

/** The acts an action is, given its Task: an update is one act per field it changes. */
export function actsOf(action: Action, task: TaskFacts | null, caller: Caller): readonly Act[] {
  const userDecides = task !== null && evaluate(TASK_POLICY.requestAuthority, { ...task,
    purpose: action.name === 'task.report' && action.state === 'stopped' ? 'stop' : 'instruction' }).code === 'user_decides';
  switch (action.name) {
    case 'task.new':
      return [action.kind === 'project' ? 'task.new.project' : action.userRequested === true ? 'task.new.from_user' : task?.kind === 'task' ? 'task.new.child' : 'task.new'];
    case 'task.update': return action.fields.map(field => `task.update.${field}` as const);
    case 'task.report': {
      const intent = task ? reportIntent(task, action.state, caller, false).code : 'unknown';
      if (intent === 'confirm') return ['task.confirm'];
      if (action.checkpoint && (action.state === 'doing' || action.state === 'waiting' || action.state === 'done'))
        return ['task.checkpoint', `task.report.${action.state}` as const];
      if (intent === 'unhold') return ['task.report.restore'];
      if (intent === 'submit_review') return ['task.review'];
      if (action.state === 'todo' || action.state === 'error') return ['task.report.restore'];
      if (action.state === 'done') return ['task.report.done'];
      if (action.state === 'stopped') return [userDecides ? 'task.report.stopped.user' : 'task.report.stopped'];
      return [`task.report.${action.state}` as const];
    }
    case 'task.comment': return [action.urgent ? 'task.comment.urgent' : 'task.comment'];
    case 'task.answer': return action.closed && userDecides ? ['task.answer', 'task.request.user'] : ['task.answer'];
    case 'task.request': return [action.worker ? 'task.request.worker' : userDecides ? 'task.request.user' : 'task.request'];
    case 'dependency.write': return [userDecides ? 'task.request.user' : 'dependency.write'];
    case 'agent.assign': return [action.worker ? 'agent.assign.worker' : action.replace ? 'agent.assign.replace' : 'agent.assign'];
    case 'agent.release': return [action.worker ? 'agent.release.worker' : 'agent.release'];
    default: return [action.name];
  }
}

/** Single predicate: whether `task` is a top-level task directly created by `automationId` within `projectId` (or any project when `null`). */
export function isTaskDirectlyCreatedByAutomation(
  automationId: string,
  task: { kind: TaskKind; parentId: string | null; project: string; originAutomationId?: string | null },
  projectId: string | null,
): boolean {
  if (task.kind !== 'task') return false;
  if (projectId !== null && task.project !== projectId) return false;
  return task.parentId === task.project && task.originAutomationId === automationId;
}

/** Single predicate: whether `automationId` (with optional `triggerTaskId`) may comment on `task` within `projectId` (or any project when `null`). */
export function isTaskCommentableByAutomation(
  automationId: string,
  triggerTaskId: string | null,
  task: { id: string; kind: TaskKind; project: string; originAutomationId?: string | null },
  projectId: string | null,
): boolean {
  if (task.kind !== 'task') return false;
  if (projectId !== null && task.project !== projectId) return false;
  return task.originAutomationId === automationId || (triggerTaskId !== null && task.id === triggerTaskId);
}

function recordedActor(caller: Exclude<Caller, { kind: 'automation_agent_run' }>, quote: Quote | null, message?: string): TaskActor {
  switch (caller.kind) {
    case 'run': return { kind: 'placement', placementId: caller.placementId };
    case 'automation_coordinator_run': return { kind: 'automation', automationId: caller.automationId,
      revision: caller.revision, runNumber: caller.runNumber, runId: caller.runId };
    case 'program': return 'previewActor' in caller ? caller.previewActor : { kind: 'automation', automationId: caller.automationId,
      revision: caller.revision, runNumber: caller.runNumber };
    case 'human': return { kind: 'human' };
    case 'coordinator': return { kind: 'main', provider: caller.source,
      conversationId: caller.conversation, ...(quote ? { quote } : {}), ...(message ? { message } : {}) };
  }
}

/** The running owner Run of the current responsible placement of `taskId`. */
const responsibleRun = (caller: Caller, taskId: string | null | undefined) =>
  caller.kind === 'run' && caller.role === 'owner' && caller.responsible && caller.taskId === taskId;

function seated(seat: Seat, caller: Caller, actor: TaskActor | null, action: Action, task: TaskFacts | null): boolean {
  switch (seat) {
    case 'own': return responsibleRun(caller, task?.id);
    case 'parent': return responsibleRun(caller, task?.parentId);
    case 'placement': return caller.kind === 'run' && (caller.role === 'worker' || caller.responsible) &&
      caller.taskId === task?.id;
    // An answer goes to the question's askedTo, fixed when it was asked: the user's proxy, or that Task's responsible.
    case 'asked': return action.name === 'task.answer' &&
      (action.askedTo === null ? (actor !== null && speaksForUser(actor)) : responsibleRun(caller, action.askedTo));
    case 'responsible': return caller.kind === 'run' && caller.role === 'owner' && caller.responsible;
    case 'run': return caller.kind === 'run';
    case 'automation_ai': return isAutomationAiCaller(caller);
    case 'automation_coordinator': return caller.kind === 'automation_coordinator_run';
    case 'user': return actor !== null && speaksForUser(actor);
    case 'human': return caller.kind === 'human';
    case 'screen_coordinator': return caller.kind === 'coordinator' && caller.source === 'screen';
  }
}

function meets(condition: Condition, caller: Caller, action: Action, facts: Facts): boolean {
  const task = facts.task;
  switch (condition) {
    case 'held': return task?.hold === true;
    case 'same_project': return task !== null && task.project === facts.runProject;
    case 'project_above': return task?.kind === 'project' && (facts.runProjectsAbove ?? []).includes(task.id);
    case 'project_addon': {
      if (task?.kind !== 'project' || action.name !== 'file.write' || !action.path) return false;
      const [directory, addon, file] = action.path.split('/');
      return directory === 'addons' && !!addon && !!file && facts.isInstalledAddon?.(addon) === true;
    }
    case 'within': return caller.kind === 'run' && action.name === 'task.move' && action.to.includes(caller.taskId);
    case 'automation_direct':
      return caller.kind === 'automation_coordinator_run' && task !== null &&
        isTaskDirectlyCreatedByAutomation(caller.automationId, task, facts.runProject);
    case 'automation_commentable':
      return caller.kind === 'automation_coordinator_run' && task !== null &&
        isTaskCommentableByAutomation(caller.automationId, caller.triggerTaskId, task, facts.runProject);
  }
}

export const SEAT_TEXT: Record<Seat, string> = {
  own: "the Task's responsible Run",
  parent: "the responsible Run of the Task's parent",
  placement: "a Run of the Task's current placement",
  asked: "whoever the question asked",
  responsible: 'a responsible Run',
  run: 'a Run',
  automation_ai: 'an automation AI Run',
  automation_coordinator: 'an automation coordinator Run',
  user: 'a person or the coordinator',
  human: 'a person',
  screen_coordinator: 'the running screen coordinator',
};
export const CONDITION_TEXT: Record<Condition, string> = {
  held: 'while the Task is held',
  same_project: 'in its own project',
  project_above: 'reading a project above its own',
  project_addon: 'writing under addons/<installed add-on>/ in that project',
  within: "keeping the Task below the Run's own",
  automation_direct: 'on a task directly created by this automation',
  automation_commentable: 'on the trigger task or a task created by this automation',
};
const describeGrant = ([seat, ...conditions]: Grant) =>
  [SEAT_TEXT[seat], ...conditions.map(condition => CONDITION_TEXT[condition])].join(' ');

/** Whether the table lets the caller do `act` now: a Run whose own Task is held only does the whileHeld rows. */
const heldOut = (act: Act, caller: Caller, facts: Facts) =>
  caller.kind === 'run' && facts.runState === 'held' && !(ACTIONS[act] as Row).whileHeld;
const granted = (act: Act, caller: Caller, actor: TaskActor | null, action: Action, facts: Facts) =>
  (ACTIONS[act].grants as readonly Grant[]).some(([seat, ...conditions]) => seated(seat, caller, actor, action, facts.task) &&
    conditions.every(condition => meets(condition, caller, action, facts)));

/** On a held Task, a refused caller that may lift its hold now is told how, since lifting may be what it needs instead. */
function liftHint(caller: Caller, actor: TaskActor | null, action: Action, facts: Facts): string {
  const task = facts.task;
  if (!task?.hold || heldOut('task.report.restore', caller, facts) || !granted('task.report.restore', caller, actor, action, facts)) return '';
  return `. ${task.id} is held; you can take its hold off with task report --task ${task.id} --state ${task.baseState} --expected-task-hash <task.hash from task get --task ${task.id}>`;
}

/**
 * Whether the caller may do the action: the actor to record and a Run's read scope (its own project; null reads every project); else the refusal.
 */
export function decide(caller: Caller, action: Action, facts: Facts): Decision | Problem {
  if (action.name === 'automation.operate' && caller.kind === 'program')
    return { actor: recordedActor(caller, facts.quote, facts.message), readScope: caller.project };
  if (caller.kind === 'program' || action.name === 'automation.operate')
    return new Problem(PROBLEM_CODE.forbidden, 'This operation requires the current automation run credential', { action: action.name });
  const isRunScoped = caller.kind === 'run' || isAutomationAiCaller(caller);
  // A Run read without its project would read every project.
  if (isRunScoped && facts.runProject === null)
    return new Problem(PROBLEM_CODE.forbidden, "A Run acts only in its own project, and the Run's project was not read", undefined,
      { reason: { kind: 'run_acts_only_own_project_and_run_s_project_was_not_read' } });
  // The coordinator always says whose Task it creates: it has no default mark.
  if (action.name === 'task.new' && action.kind === 'task' && caller.kind === 'coordinator' && action.userRequested === null)
    return new Problem(PROBLEM_CODE.invalidInput, 'The coordinator creates a Task with --from-user or --no-from-user', undefined,
      { reason: { kind: 'coordinator_creates_task_with_from_user_or_internal' }, issues: [{ path: 'fromUser', code: 'required', message: '--from-user or --no-from-user is required' }] });
  const actor = caller.kind === 'automation_agent_run' ? null : recordedActor(caller, facts.quote, facts.message);
  const acts = actsOf(action, facts.task, caller);
  for (const act of acts) {
    const row: Row = ACTIONS[act];
    if (caller.kind === 'run' && heldOut(act, caller, facts))
      return new Problem(PROBLEM_CODE.forbidden, `${act} is not for this Run: its own Task ${caller.taskId} is held. The owner of ${caller.taskId}'s parent Task, the coordinator or a person can take that hold off (task report --task ${caller.taskId} --state <its baseState>); until then this Run can only report doing, ask a question or add a record`,
        { action: act, task: caller.taskId }, { reason: { kind: 'not_for_run_while_own_task_held', action: String(act), task: caller.taskId } });
    if (!granted(act, caller, actor, action, facts))
      return new Problem(PROBLEM_CODE.forbidden, `${act} is for ${row.grants.map(describeGrant).join('; or ')}${liftHint(caller, actor, action, facts)}`, { action: act },
        { reason: act === 'task.new.child' ? { kind: 'child_by_its_responsible' }
          : { kind: 'authorization_required', action: act, grants: row.grants } });
  }
  if (caller.kind === 'automation_agent_run') return { readOnly: true, readScope: facts.runProject };
  return { actor: actor!, readScope: isRunScoped ? facts.runProject : null };
}

/** Commands whose validated input determines an authorization action. */
export type AccessCommand = 'task.new' | 'task.update' | 'task.report' | 'task.request' | 'task.answer' | 'task.decide' | 'task.comment' |
  'task.move' | 'task.archive' | 'task.delete' | 'task.restore' | 'agent.assign' | 'agent.handover' | 'agent.release' | 'run.stop';
export type CommandFacts = { worker?: boolean; askedTo?: string | null; closed?: boolean; to?: readonly string[] };
const UPDATE_FIELDS: readonly UpdateField[] = ['title', 'values', 'cwd', 'color', 'alias', 'userRequested', 'analysisSubject'];

/**
 * Translate validated command input once, for both the entry and help examples. Database facts must be supplied
 * explicitly when an argument names a placement, question or destination; guessing them could change permission.
 */
export function commandAction(command: AccessCommand, input: Readonly<Record<string, unknown>>, facts: CommandFacts = {}): Action {
  switch (command) {
    case 'task.new': return { name: command, kind: (input.kind ?? 'task') as TaskKind,
      userRequested: (input.fromUser ?? null) as boolean | null };
    case 'task.update': {
      const [first, ...rest] = UPDATE_FIELDS.filter(field => input[field === 'userRequested' ? 'fromUser' : field] !== undefined);
      if (first === undefined) throw new Error('taskUpdateInput asks for a field to change');
      return { name: command, fields: [first, ...rest] };
    }
    case 'task.report': return input.state === undefined ? { name: 'task.withdraw' } :
      { name: command, state: input.state as TaskState, checkpoint: input.values !== undefined };
    case 'task.request':
      if (input.agent !== undefined && facts.worker === undefined) throw new Error('A member instruction requires placement facts');
      return { name: command, worker: facts.worker ?? false };
    case 'task.answer':
      if (facts.askedTo === undefined) throw new Error('An answer requires the question destination');
      return { name: command, askedTo: facts.askedTo, closed: facts.closed };
    case 'task.decide': return { name: command };
    case 'task.comment': return { name: command, urgent: input.urgent !== undefined };
    case 'task.move': {
      if (input.parent !== 'none' && facts.to === undefined) throw new Error('A move requires destination ancestors');
      return { name: command, to: facts.to ?? [] };
    }
    case 'agent.assign': return { name: command, worker: input.role === 'member', replace: input.replace !== undefined };
    case 'agent.release': {
      if (facts.worker === undefined) throw new Error('A release requires placement facts');
      return { name: command, worker: facts.worker };
    }
    default: return { name: command };
  }
}
