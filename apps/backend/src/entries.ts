import type { CoordinatorChange } from '@alpacawork/contract/coordinator';
import { resumeStatus } from './control/auto-resume.js';
import { policyKey, modelRuleKeySchema, modelRulesPreviewLaunchSchema } from '@alpacawork/contract';
import { createPersonSettings, savedLanguage, sdkSettings } from './receiver/person-state.js';
import { readAgentsSettings } from './agents-settings.js';
import { coordinatorModelScope, ModelRules, modelPickInputs } from './control/model-rules.js';
import { attachmentLimit } from './agents-settings.js';
import { prepareFile } from './control/deliverable-versions.js';
import { getCheck, getReferencedCheck, listChecks, writeCatalog, type CatalogWrite } from './control/check-catalog.js';
import { readChecklist, startChecks, writeChecklist, writeChecklistLink } from './control/checklist-commands.js';
import { passRecordWords, type PassedWords, type RecordWords } from './automations/record-pass.js';
import { withCoordinatorTaskBudget } from './automations/automation-task-records.js';
import { bundleCommands, operateProblem } from './automations/bundle-commands.js';
import { requestSdkTask, resolveExternalTaskAi, stopSdkTask } from './automations/automation-task.js';
import { listExternalSdkTasks, readExternalSdkRun, readExternalSdkTask } from './automations/bundle-task-reads.js';
import type { UiLocale } from '@alpacawork/core/ui-language';
import type { DeliverableOverviewTurn } from '@alpacawork/contract';
import type { VerifyHttpDestination } from './automations/http-transport.js';
import { readRunSummary } from './analysis/run-summary-read.js';
import { managedInstallation } from './installation/setup.js';
import { controlTaskHead } from './control/task-dto.js';
import { saveChangeReason, validateChangeReason } from './control/change-history-record.js';
import { listPolicies, readPolicy, writePolicy } from './control/policies.js';
/** Server implementations of shared commands and the local CLI’s workspace administration. */
import type { DatabaseSync } from 'node:sqlite';
import {
  codecs,
  defineEntry,
  defineEntryEndpoint,
  defineEntryNode,
  defineParameter,
  optional,
  type ParameterSet,
} from '@alpacakit/channels';
import { bindHttpEntry } from '@alpacakit/channels/http';
import { z } from 'zod';
import type { WriteGrant } from './control/file-journal.js';
import { removeTaskAttachment, moveTaskAttachments } from './control/task-files.js';
import type { CommandInput, CommandName } from '@alpacawork/contract/commands';
import { setMessageTasks } from './coordinator/message-tasks.js';
import { readCoordinatorMemo, setCoordinatorMemo } from './coordinator/memo.js';
import { readCoordinatorContextForCaller } from './coordinator/continuation.js';
import { replySource, replyPage } from './coordinator/reply.js';
import { mayReadReply } from './coordinator/messages.js';
import { initializeInstallation } from './installation/setup.js';
import { InstallationStore } from './installation/store.js';
import { bindCliOptions, textParameter } from '@alpacawork/cli-kit';
import { defaultParentAt, projectAtCwd, writeProjectLocation } from './control/project-settings.js';
import { inspectServerSettings, readServerSettings, refreshConfiguredModelLists, saveServerSettings } from './server-settings.js';
import { PROBLEM_CODE, Problem, parseInput } from '@alpacawork/core';
import { installationPath } from '@alpacawork/core/installation-path';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import type { AnalysisSubject, TaskActor } from '@alpacawork/raw';
import { requestStop } from './runs/entry.js';
import { readRunFiles } from './runs/view.js';
import { readRunStepIndex } from './runs/run-steps.js';
import { readConditionsView } from './runs/conditions.js';
import { isCoordinatorRun, RUN_STEPS_PAGE_LIMIT } from '@alpacawork/contract/run';
import { configSetInput } from '@alpacawork/contract/config-yaml';
import { emptyInput, chooseFolderInput, foldersInput, makeFolderInput } from '@alpacawork/contract/inputs';
import { addExclusion, readExclusions, setExclusions } from './control/change-exclusions.js';
import { deleteField, listFields, readSchema, setField } from './control/field-commands.js';
import { readValuesAt, readValuesChange } from './control/task-values-store.js';
import { now } from '@alpacawork/raw';
import { ReturnRouter } from './control/return-router.js';
import { readTaskReturns } from './control/return-views.js';
import { assertActive, ControlTaskStore, TaskRepository, TaskTree } from './control/task-store.js';
import { tasksIn, withControlWrite } from './control/task-transition.js';
import { ControlTaskCommands } from './control/task-commands.js';
import { reportedTask, reportWords, TaskReportService } from './control/report.js';
import { decideTask } from './control/task-decide.js';
import { TaskRequestService } from './control/task-request.js';
import { answer, comment } from './control/task-questions.js';
import { replyQuestion } from './control/question-rules.js';
import { taskGet, taskList } from './control/long-read.js';
import { readRunList } from './control/run-list.js';
import { chooseFolder, listFolders, makeFolder } from './control/folders.js';
import { localManagementClaim, resolveCaller } from './control/credentials.js';
import { authorize, canReadHistoryScope, canReadModelRule, commandAction, decide, isAutomationAiCaller, runMayDo, type AccessCommand, type Action, type Caller, type CommandFacts, type Decision } from './control/authorize.js';
import { PlacementCommands } from './control/placement-commands.js';
import { selectWorkspace } from './workspace.js';


export interface Context {
  agentInspection?: import('./agents/availability.js').InspectionEnvironment;
  refreshPath?: () => Promise<void>;
  automationLanguage?: () => UiLocale;
  /** Every change to the person's settings: saves them, then lets what depends on them follow. */
  saveSettings?: ReturnType<typeof createPersonSettings>['save'];
  afterCommit?: (effect: () => void) => void;
  bundleRuntime?: import('./automations/bundle-runtime.js').BundleRuntime;
  passEngine?: import('./automations/pass-engine.js').PassEngine;
  /** What automations made of the words this write records. */
  passed?: PassedWords;
  /** Called once this write has ended, whether or not it recorded them. */
  releasePassed?: () => void | Promise<void>;
  hookOrigin?: string;
  bundleDestination?: { url: URL; signingKey: string; header: { name: string; value: string } | null };
  verifyAutomationHttp?: VerifyHttpDestination;
  root?: string;
  webBuild?: string;
  changed?: () => void;
  /** What the change history leaves out was changed. */
  exclusionsChanged?: () => void;
  /** False when the check got no answer about newer versions. */
  checkForUpdates?: () => Promise<boolean>;
  reconcileUpdates?: () => void;
  /** The local CLI that administers the server: where it runs (`requireRoot`) and what it claims (`requireAdmin`). */
  cli?: { env: Readonly<Record<string, string | undefined>>; cwd: string };
  /**
   * Who calls an HTTP entry: server.ts resolves it (resolveCaller) when asked, and for a write before it begins; a
   * write's entry gets the caller its transaction checked again.
   */
  caller?: () => Caller;
  cliTransport?: boolean;
  uploads?: readonly Uint8Array[];
  preparedVersion?: import('./control/deliverable-versions.js').PreparedVersion;
  evidenceFiles?: readonly ReturnType<typeof prepareFile>[];
  /** The actor authorize decided for a write, on what its node says it is to authorize (server.ts, the command’s act). */
  actor?: TaskActor;
  /** Records a changed setting in this screen message's write transaction. */
  recordSetting?: (change: Omit<Extract<CoordinatorChange, { kind: 'setting' }>, 'kind'>) => void;
  serve?: (root: string, port: number, options: { publicHost?: string; timing?: boolean; mcp?: boolean }) => Promise<void>;
  /**
   * The request's idempotency key: `config set` keeps its own operation record under it, a comment's record takes it,
   * and a project's code location is published under one derived from it (`locationOperation`).
   */
  opId?: string;
  /**
   * The request is this server's own page asking, opened at a loopback name, so its person is at this PC: the public
   * name may be another device, and another site open in the same browser asks cross-site (Fetch Metadata).
   */
  local?: boolean;
  /** Aborted when the request's connection is gone. */
  signal?: AbortSignal;
  readOperation?: (opId: string, caller: Caller) => unknown;
  grantFileWrite?: (task: string) => WriteGrant;
  fileChanged?: (task: string) => Promise<void>;
  /** A person's CLI working directory (its real path, `X-Alpacawork-Cwd`; null when not sent), for the cwd rule (`projectAtCwd`). */
  cwd?: string | null;
  /** Server-only: the History turn each deliverable version was added in, from the published History. */
  versionTurns?: (task: string, versions: readonly DeliverableTurnInput[]) => Promise<ReadonlyMap<number, DeliverableOverviewTurn>>;
}

export type DeliverableTurnInput = { key: number; created_at: string; run_id: number | null };

/**
 * Largest JSON body the receiver reads for an Entry. The definition binds it to its
 * handler, so the server never switches on a route name.
 */
const DEFAULT_REQUEST_LIMIT = 16 * 1024;
export const LARGE_REQUEST_LIMIT = 512 * 1024;
/** JSON escaping can expand a 1 MiB UTF-8 document to six ASCII bytes per byte. */
export const DOCUMENT_REQUEST_LIMIT = 7 * 1024 * 1024;
const requestLimits = new WeakMap<object, number>();
export function withRequestLimit<Endpoint extends { readonly handler: object }>(
  endpoint: Endpoint,
  bytes: number,
): Endpoint {
  requestLimits.set(endpoint.handler, bytes);
  return endpoint;
}
export function requestLimitFor(handler: object): number {
  return requestLimits.get(handler) ?? DEFAULT_REQUEST_LIMIT;
}
/**
 * What each HTTP entry that is no CLI command is to authorize, bound to its handler as its request limit
 * is: server.ts identifies the caller and asks authorize for it before it reads the request. null names no act of the
 * table: an observation.
 */
const screenEntryOptions = new WeakMap<object, { act: Action | null; execution?: 'lifecycle' }>();
export function withAct<Endpoint extends { readonly handler: object }>(endpoint: Endpoint, act: Action | null, execution?: 'lifecycle'): Endpoint {
  screenEntryOptions.set(endpoint.handler, { act, execution });
  return endpoint;
}
/** The action declared by a screen entry, or null for a public observation. */
export function entryActFor(handler: object): Action | null | undefined {
  return screenEntryOptions.get(handler)?.act;
}
/** A lifecycle entry may do asynchronous work that queues its own ordered writes. */
export function entryExecutionFor(handler: object) {
  return screenEntryOptions.get(handler)?.execution;
}
/**
 * The person's screen: its index and the reads made from it, and the person's own state the screen keeps (settings,
 * read checkpoints, presence, notification devices), the host status and the folders it shows. A Run or a coordinator
 * has none.
 */
export const SCREEN: Action = { name: 'screen' };
/** What a write is to authorize: its act, the Task it acts on (Target.task) and optional words to record. */
export type WriteAct = { action: Action; task: string | null; quote?: string };
/** Where a write's act is read: the write's connection, its caller, and the working directory a person's CLI sent. */
export type WriteReading = { root: string; db: DatabaseSync; caller: Caller; cwd: string | null };
const SDK_WRITE_ACT: WriteAct = { action: { name: 'sdk.write' }, task: null };

export function requireRoot(context: Context, intent: 'inspect' | 'existing' = 'inspect'): string {
  if (context.cli) {
    const selection = selectWorkspace({ explicit: context.root, ...context.cli,
      record: managedInstallation(context.cli.env) ?? new InstallationStore(installationPath(context.cli.env)).read(), intent });
    return selection.root;
  }
  if (context.root !== undefined) return context.root;
  throw new Problem(PROBLEM_CODE.invalidInput, '--workspace is required', undefined,
    { reason: { kind: 'workspace_required' }, issues: [{ path: 'workspace', code: 'required', message: '--workspace is required' }] });
}
/**
 * Whether the local CLI may do `action` (an administration of the server, or a release). The local CLI speaks for no
 * conversation, so a Run's credential in its environment, even an incomplete one, is all it can claim; anyone else is a
 * person. A person's act reads no facts, so the table decides it without the database, which maintenance may yet have
 * to migrate, and a person's release on no workspace needs none. A Run's is decided on its own Task in the workspace
 * (`root`), which is read only then, and only for an act the table lets a Run do.
 */
export function requireLocal(context: Context, action: { name: 'admin' | 'release' }, root: () => string): Caller {
  const claim = localManagementClaim(context.cli?.env ?? {});
  if (!claim.run) {
    const decided = decide(resolveCaller('', claim, null), action, { task: null, runProject: null, runState: null, quote: null });
    if (decided instanceof Problem) throw decided;
    return {kind:'human'};
  }
  const workspace = root();
  const store = runMayDo(action.name) ? RunStore.openReadable(workspace, { busyTimeoutMs: 1000 }) : null;
  try {
    const caller = resolveCaller(workspace, claim, store);
    authorize(store!.connection, caller, action, { task: caller.kind === 'run' ? caller.taskId : null, quote: null });
    return caller;
  } finally { store?.close(); }
}
/** Only a person administers the server from this PC (`requireLocal`). */
export const requireAdmin = (context: Context, root: () => string): void => { requireLocal(context, { name: 'admin' }, root); };
/** Who calls an HTTP entry, as server.ts resolves it; throws resolveCaller's refusal. */
export function requireCaller(context: Context): Caller {
  if (!context.caller) throw new Error('server.ts names the caller of an HTTP entry');
  return context.caller();
}
export function requireActor(context: Context): TaskActor {
  if (!context.actor) throw new Error('server.ts authorizes a write before its entry runs');
  return context.actor;
}

function modelQueryJson(value: string | undefined, flag: string): unknown {
  if (value === undefined) return undefined;
  try { return JSON.parse(value); }
  catch { throw new Problem(PROBLEM_CODE.invalidInput, `--${flag} must be valid JSON`); }
}

function modelRules(root: string, db: DatabaseSync) {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  return new ModelRules(db, settings.config);
}

/** One read of the control database; inside a write, on the write's own connection, which ControlStore borrows. */
export function readControl<T>(root: string, read: (db: DatabaseSync) => T): T {
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try { return store.read(read); } finally { store.close(); }
}
/** A read entry asks authorize on its own read: throws the refusal; a Run's decision names the project it reads. */
export function authorizeRead(root: string, context: Context, action: Action, task: string | null): Decision {
  return readControl(root, db => authorize(db, requireCaller(context), action, { task, quote: null }));
}

type Input = z.ZodType<Record<string, unknown>>;
function endpoint<Schema extends Input, Result extends object>(name: string, parameters: ParameterSet,
  method: 'GET' | 'POST', schema: Schema, run: (root: string, input: z.output<Schema>, context: Context) => Promise<Result>) {
  const entry = defineEntry({ name, parameters, project: ({ values }) => values });
  return defineEntryEndpoint(entry, {
    handler: async (input: Record<string, unknown>, context: Context) => {
      return run(requireRoot(context), parseInput(schema, input), context);
    },
    channels: [bindHttpEntry({ method })],
  });
}
const optionalText = (name: string, description: string) => defineParameter({
  name, description, codec: codecs.string(), requirement: optional(),
});

const flag = (name: string, description: string) => defineParameter({
  name, description, codec: codecs.boolean(), requirement: optional(),
});

/** The act of a write on the Task it names, with the words it records. */
const taskAct = (command: AccessCommand, input: { task: string; quote?: string } & Record<string, unknown>, facts?: CommandFacts): WriteAct =>
  ({ action: commandAction(command, input, facts), task: input.task, quote: input.quote });
function exclusionsChanged(context: Context, counts: { added: number; removed: number }) {
  context.recordSetting?.({ area: 'exclusions', project: null,
    summary: counts.added || counts.removed ? { kind: 'exclusions', ...counts } : undefined });
  if (context.exclusionsChanged) context.afterCommit?.(context.exclusionsChanged);
}

/** The ID a write's records take: the request's idempotency key. */
function operationId(context: Context): string {
  if (!context.opId) throw new Problem(PROBLEM_CODE.invalidInput, 'This write requires an operation ID', undefined, { reason: { kind: 'write_requires_operation_id' } });
  return context.opId;
}
/**
 * A project's code location goes to this PC's config.yaml after its Task write and before the operation commits, so a
 * refused location leaves no Task write. Its own operation ID derives from the request's, so a rerun replays it.
 */
const locationOperation = (context: Context) => `${operationId(context)}:location`;

/** The Task of Run `runId`; a coordinator's Run is no Task's, so it is not found. */
function runTask(root: string, db: DatabaseSync, runId: string): string {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    const task = store.get(runId)?.task;
    if (!task) throw new Problem(PROBLEM_CODE.notFound, 'Run does not exist', { run: runId }, { reason: { kind: 'run_does_not_exist' } });
    return task;
  } finally { store.close(); }
}
/**
 * Target Task for `run/stop`: the Task ID for a Task Run, `null` for an automation Run (so only humans/coordinators
 * satisfy `run.stop`'s `user` grant and Task Runs are refused), and `not_found` for missing or coordinator Runs.
 */
function stoppableRunTask(root: string, db: DatabaseSync, runId: string): string | null {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    const run = store.runtimeGet(runId);
    if (!run || isCoordinatorRun(run)) throw new Problem(PROBLEM_CODE.notFound, 'Run does not exist', { run: runId }, { reason: { kind: 'run_does_not_exist' } });
    return run.task;
  } finally { store.close(); }
}
function answerTask(db: DatabaseSync, question: string, supplied?: string): string {
  const row = db.prepare("SELECT t.external_id FROM task_log l JOIN tasks t ON t.id=l.task_id WHERE l.id=? AND l.kind='asked'").get(question);
  if (!row || supplied !== undefined && row.external_id !== supplied)
    throw new Problem(PROBLEM_CODE.notFound, 'Question does not exist');
  return String(row.external_id);
}
/** Whether placement `placementId` of `task` is a member (a worker) rather than its responsible. */
function isWorker(root: string, db: DatabaseSync, task: string, placementId: string): boolean {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    const placement = store.getPlacement(placementId);
    if (!placement || placement.taskId !== task)
      throw new Problem(PROBLEM_CODE.notFound, 'Placement does not exist on this Task', { task, agent: placementId },
        { reason: { kind: 'placement_does_not_exist_on_task' } });
    return !placement.responsible;
  } finally { store.close(); }
}
/**
 * The parent a Task is created under: the named one, none for a top project; else, for a person and the coordinator,
 * the cwd rule's project (`defaultParentAt`). A Run creates below its own Task and names it.
 */
function creationParent(root: string, db: DatabaseSync, parent: string | undefined, caller: Caller,
  cwd: string | null): string | null {
  if (parent !== undefined) return parent === 'none' ? null : parent;
  if (caller.kind === 'automation_coordinator_run') return caller.projectId;
  if (caller.kind === 'run')
    throw new Problem(PROBLEM_CODE.invalidInput, 'A Run creates below its own Task and names it with --parent', undefined,
      { reason: { kind: 'run_creates_below_own_task_and_names_it_with_parent' }, issues: [{ path: 'parent', code: 'required', message: '--parent is required' }] });
  return defaultParentAt(root, db, cwd, 'parent');
}
/** A member's placement changes against the responsible's revision. */
function responsibleRevision(value: number | undefined): number {
  if (value !== undefined) return value;
  throw new Problem(PROBLEM_CODE.invalidInput, 'A member needs --expected-responsible-revision', undefined,
    { reason: { kind: 'member_needs_expected_responsible_revision' }, issues: [{ path: 'expectedResponsibleRevision', code: 'required',
      message: '--expected-responsible-revision is required' }] });
}
/**
 * The Task whose schema field get returns: the named one; else a Run's own; else the cwd rule's project, and null (the
 * default schema) when the rule gives none. A Run reads only its own project's.
 */
function schemaTask(root: string, task: string | undefined, context: Context): string | null {
  const caller = requireCaller(context);
  const named = task ?? (caller.kind === 'run' ? caller.taskId
    : isAutomationAiCaller(caller) ? caller.projectId
    : readControl(root, db => projectAtCwd(root, db, context.cwd ?? null, 'task')));
  if (named !== null) authorizeRead(root, context, { name: 'task.read' }, named);
  return named;
}

/** A placement write answers with the placement and its Task as they now are. */
const placementReceipt = async <Agent>(root: string, agent: Agent, task: string) =>
  ({ agent, task: controlTaskHead(await new ControlTaskStore(root).get(task)) });

/** The Runs a stop reached by their Task, for its audit; the stop stands whether this reads or not. */
function stoppedByTask(root: string, ids: readonly string[]): Map<string, string[]> {
  const unread = (cause?: unknown) => new Problem(PROBLEM_CODE.saveUnconfirmed, 'Runs stopped but their audit could not be read', undefined,
    { reason: { kind: 'runs_stopped_but_their_audit_could_not_read' }, ...(cause === undefined ? {} : { cause }) });
  const store = RunStore.openExisting(root, { busyTimeoutMs: 0 });
  if (!store) throw unread();
  try {
    const affected = new Map<string, string[]>();
    for (const run of ids.flatMap(id => store.get(id) ?? [])) affected.set(run.task, [...(affected.get(run.task) ?? []), run.id]);
    return affected;
  } catch (error) { throw unread(error); }
  finally { store.close(); }
}

/** The local CLI's: it makes the workspace a server runs in. */
const initEntry = defineEntry({ name: 'init', parameters: [], project: () => ({}) });
export const initNode = defineEntryNode({ name: 'init', description: 'Create a new workspace (default ~/alpacawork); does not register a service',
  endpoints: [defineEntryEndpoint(initEntry, {
    handler: (input: unknown, context: Context) => {
      parseInput(emptyInput, input);
      requireAdmin(context, () => requireRoot(context));
      if (!context.cli) throw new Problem(PROBLEM_CODE.forbidden, 'init is only available from the local CLI', undefined,
        { reason: { kind: 'init_only_available_from_local_cli' } });
      return initializeInstallation({ explicit: context.root, ...context.cli });
    }, channels: [bindCliOptions(initEntry.parameters)] })] });

/** A person's folder fields: HTTP only, with the same screen authorization for listing and making. */
export const foldersNode = defineEntryNode({ name: 'folders',
  description: 'List the folders in a folder of this PC, for choosing a project\'s code location',
  endpoints: [withAct(endpoint('folders', [optionalText('path', 'Folder to list (absolute or ~/…)'),
    optionalText('prefix', 'Only names starting with this'), flag('hidden', 'Include hidden folders')], 'GET', foldersInput,
  async (root, input) => listFolders(root, input)), SCREEN)],
  children: [defineEntryNode({ name: 'new', description: 'Make one folder and choose it for a project',
    endpoints: [withAct(endpoint('new', [textParameter('path', 'Parent folder (absolute or ~/…)'),
      textParameter('name', 'New folder name')], 'POST', makeFolderInput,
      async (root, input) => makeFolder(root, input)), SCREEN)] }),
  defineEntryNode({ name: 'choose', description: 'Show this PC\'s own folder chooser to a person at this PC and answer the folder chosen',
    endpoints: [withAct(endpoint('choose', [optionalText('path', 'Folder to open at (absolute or ~/…)'),
      textParameter('title', 'Title of the chooser')], 'GET', chooseFolderInput,
      async (root, input, context) => chooseFolder(root, input, { local: context.local === true, signal: context.signal })), SCREEN)] })] });

export type JsonCommandName = Exclude<CommandName, `task/file/${string}` | 'task/attachment/put'>;
export type ServerCommand<Input, C extends Context = Context> = {
  run: (root: string, input: Input, context: C) => unknown;
  /** Authorized before `act` resolves database facts, so unauthorized callers are refused before target lookups. */
  preAct?: WriteAct;
  act?: (input: Input, reading: WriteReading) => WriteAct;
  limit?: number;
  journaled?: true;
  uploads?: (input: Input) => number;
  /** Network checks happen after authorization and before the ordered write. */
  prepareWrite?: (root: string, input: Input, context: C) => Promise<Partial<C>>;
  replayFromRun?: true;
  /** Trigger traffic has a bounded intake and rechecks its caller on replay. */
  automationIngress?: (input: Input) => string;
  inputEvidence?: (query: (name: string) => string | undefined) => { replyTo?: string };
  readThread?: (input: Input) => boolean;
};
type LocalCommands = Exclude<JsonCommandName, `deliverable/${string}` | `checklist/${string}` | `task/checklist/${string}` | `analysis/${string}` | `settings/${string}` | `scoped-settings/${string}` | `snippet/${string}` | 'host/measurements' | 'project/shelf' | 'workspace/url' | 'operation/get' | 'help' | 'guide'>;

/** The CLI asks again when this passes, so that no answer takes longer than it waits for one. */
const CLI_HOLD_MS = 20_000;
async function passWords(root: string, context: Context, words: RecordWords | null): Promise<Partial<Context>> {
  if (!words) return {};
  const { passed, release } = await passRecordWords(root, context.passEngine, words, context.cliTransport ? CLI_HOLD_MS : undefined);
  return { passed, releasePassed: release };
}
function commentWords(input: { task: string; title?: string; description?: string; expectedTaskHash?: string }, context: Context): RecordWords {
  const caller = requireCaller(context);
  return { id: operationId(context), actor: requireActor(context), writer: 'runId' in caller && caller.runId ? caller.runId : null, said: { kind: 'comment' },
    task: input.task, title: input.title, description: input.description, expectedTaskHash: input.expectedTaskHash };
}

function lifecycleCommand(action: 'archive' | 'delete' | 'restore'): ServerCommand<CommandInput<'task/archive'>> {
  return {
    act: input => taskAct(`task.${action}`, input),
    run: (root, input, context) => new ControlTaskCommands(root, requireActor(context)).lifecycle({
      id: input.task, action, expectedTaskHash: input.expectedTaskHash,
    }),
  };
}

/** A Task reference in a write carries the same read grant as task get. */
function authorizeAnalysisSubject(root: string, context: Context, subject: AnalysisSubject | null | undefined): void {
  if (subject?.kind === 'task')
    authorizeRead(root, context, { name: 'task.read' }, subject.task);
}

function checkProject(root: string, db: DatabaseSync, project: string | undefined, caller: Caller, cwd: string | null): string {
  const selected = project ?? (caller.kind === 'run' ? new TaskRepository(root, db).projectFor(caller.taskId)
    : isAutomationAiCaller(caller) ? caller.projectId
    : projectAtCwd(root, db, cwd, 'task'));
  if (!selected) throw new Problem(PROBLEM_CODE.invalidInput, 'Select a project with --project');
  return selected;
}

function readCatalogCommand<T>(root: string, input: { project?: string }, context: Context,
  read: (db: DatabaseSync, project: string) => T): T {
  return readControl(root, db => {
    const caller = requireCaller(context), project = checkProject(root, db, input.project, caller, context.cwd ?? null);
    authorize(db, caller, { name: 'task.read' }, { task: project, quote: null });
    return read(db, project);
  });
}

type CatalogCommandName = 'checklist/folder/set' | 'checklist/set' | 'checklist/delete' | 'checklist/promote' | 'checklist/follow' | 'checklist/unfollow';
type CatalogInput<Name extends CatalogCommandName> = Omit<CommandInput<Name>, 'project' | 'expectedRevision'>;
function catalogCommand<Name extends CatalogCommandName>(name: Name,
  change: (input: CatalogInput<Name>) => CatalogWrite): ServerCommand<CommandInput<Name>> {
  return {
    act: ({ project }, { root, db, caller, cwd }) => ({
      action: { name: name === 'checklist/promote' ? 'check.promote' : 'check.project' },
      task: checkProject(root, db, project, caller, cwd),
    }),
    run: (root, { project, expectedRevision, ...input }, context) => {
      const caller = requireCaller(context);
      const selected = readControl(root, db => checkProject(root, db, project, caller, context.cwd ?? null));
      return writeCatalog(root, selected, expectedRevision, change(input as CatalogInput<Name>), requireActor(context), caller, operationId(context));
    },
    replayFromRun: true,
  };
}

function checklistCaller(context: Context) {
  const caller = requireCaller(context);
  if (caller.kind !== 'run') throw new Problem(PROBLEM_CODE.forbidden, 'Only a task Run can write its checklist');
  return caller;
}

function checklistCommand<Name extends 'task/checklist/add' | 'task/checklist/exclude' | 'task/checklist/reopen' | 'task/checklist/ok'
  | 'task/checklist/ng' | 'task/checklist/test'>(name: Name): ServerCommand<CommandInput<Name>> {
  const kind = name.slice('task/checklist/'.length) as Parameters<typeof writeChecklist>[2]['kind'];
  return {
    prepareWrite: kind === 'ok' || kind === 'ng' ? async (root, _, context) => {
      if (!context.uploads?.length) return {};
      const limit = attachmentLimit(root);
      return { evidenceFiles: context.uploads.map(bytes => prepareFile(root, bytes, limit)) };
    } : undefined,
    uploads: kind === 'ok' || kind === 'ng' ? input => 'evidence' in input ? input.evidence?.length ?? 0 : 0 : undefined,
    act: (input, { caller }) => ({
      action: { name: kind === 'add' || kind === 'exclude' || kind === 'reopen' ? 'checklist.manage' : 'checklist.result' },
      task: reportedTask(input, caller),
    }),
    run: (root, { task, ...input }, context) => {
      const caller = checklistCaller(context);
      const change = 'evidence' in input && Array.isArray(input.evidence)
        ? { ...input, evidence: input.evidence.map((part, i) => ({ ...part, ...context.evidenceFiles![i]! })) } : input;
      return writeChecklist(root, reportedTask({ task }, caller), { kind, input: change } as Parameters<typeof writeChecklist>[2],
        requireActor(context), caller, operationId(context), !context.cliTransport);
    },
    replayFromRun: true,
  };
}

export const checklistCommands = {
  'checklist/list': { run: (root, input, context) => readCatalogCommand(root, input, context, (db, project) => listChecks(db, project, input)) },
  'checklist/get': { run: (root, input, context) => {
    const caller = requireCaller(context);
    if (input.project === undefined && (caller.kind === 'human' || caller.kind === 'coordinator'))
      return readControl(root, db => getReferencedCheck(db, caller, input.check));
    return readCatalogCommand(root, input, context, (db, project) => getCheck(db, project, input.check));
  } },
  'checklist/folder/set': catalogCommand('checklist/folder/set', input => ({ kind: 'folder', ...input })),
  'checklist/set': catalogCommand('checklist/set', ({ check, sourceTasks, source, reason, ...definition }) => {
    const sources = sourceTasks === undefined ? {} : { from: sourceTasks };
    return check === undefined ? { kind: 'added', reason, definition: { ...definition as Required<typeof definition>, ...sources as { from: string[] } }, source }
      : { kind: 'changed', reason, check, definition: { ...definition, ...sources } };
  }),
  'checklist/delete': catalogCommand('checklist/delete', input => ({ kind: 'deleted', ...input })),
  'checklist/promote': catalogCommand('checklist/promote', input => ({ kind: 'promoted', input, reason: input.reason })),
  'checklist/follow': catalogCommand('checklist/follow',
    ({ check, to, reason, ...method }) => ({ kind: 'followed', reason, ...(check !== undefined && { check }), ...(to !== undefined && { to }), method })),
  'checklist/unfollow': catalogCommand('checklist/unfollow', input => ({ kind: 'unfollowed', ...input })),
  'task/checklist/get': { run: (root, input, context) => {
    const caller = requireCaller(context);
    const task = reportedTask(input, caller);
    return readControl(root, db => {
      authorize(db, caller, { name: 'task.read' }, { task, quote: null });
      return readChecklist(db, task, input.item, caller);
    });
  } },
  'task/checklist/link': {
    replayFromRun: true,
    act: (input, { caller }) => ({ action: { name: 'checklist.manage' }, task: reportedTask(input, caller) }),
    run: (root, input, context) => {
      const caller = checklistCaller(context);
      return writeChecklistLink(root, reportedTask(input, caller), input, caller);
    },
  },
  'task/checklist/add': checklistCommand('task/checklist/add'),
  'task/checklist/exclude': checklistCommand('task/checklist/exclude'),
  'task/checklist/reopen': checklistCommand('task/checklist/reopen'),
  'task/checklist/start': {
    replayFromRun: true,
    act: (input, { caller }) => ({ action: { name: 'checklist.result' }, task: reportedTask(input, caller) }),
    run: (root, input, context) => {
      const caller = checklistCaller(context);
      return startChecks(root, reportedTask(input, caller), input.items, caller);
    },
  },
  'task/checklist/ok': checklistCommand('task/checklist/ok'),
  'task/checklist/ng': checklistCommand('task/checklist/ng'),
  'task/checklist/test': checklistCommand('task/checklist/test'),
} satisfies { [Name in Extract<JsonCommandName, `checklist/${string}` | `task/checklist/${string}`>]: ServerCommand<CommandInput<Name>> };

export const taskCommands = {
  ...bundleCommands,
  'sdk/task/create': {
    act: () => SDK_WRITE_ACT,
    run: (root, input, context) => {
      const actor = requireActor(context);
      return withControlWrite(root, tx => {
        const created = ControlTaskCommands.createTaskInTx(tx, actor, {
          project: input.projectId,
          title: input.title,
          awaitReview: input.awaitReview ?? false,
        });
        return { taskId: created.id, preview: false };
      });
    },
  },
  'sdk/task/request': {
    act: () => SDK_WRITE_ACT,
    run: (root, input, context) => {
      const actor = requireActor(context);
      try {
        return withControlWrite(root, tx => {
          const task = tasksIn(tx).get(input.taskId);
          if (task.meta.kind === 'project') {
            throw new Problem(PROBLEM_CODE.invalidInput, 'Cannot request work on a project');
          }
          assertActive(task);
          const hasOwner = tx.runs.responsiblePlacement(task.id) !== null;
          const ai = resolveExternalTaskAi(root, tx.store.connection, tasksIn(tx).projectFor(task.id), 'tasks.request', input.ai, hasOwner);
          const result = requestSdkTask(tx, actor, {
            operation: 'tasks.request',
            taskId: task.id,
            instruction: input.instruction,
            data: input.data,
            ai,
            at: new Date(),
          });
          return { taskId: result.task.id, runId: result.runId, preview: false };
        });
      } catch (error) {
        operateProblem(error);
      }
    },
    limit: LARGE_REQUEST_LIMIT,
  },
  'sdk/task/create-and-request': {
    act: () => SDK_WRITE_ACT,
    run: (root, input, context) => {
      const actor = requireActor(context);
      try {
        return withControlWrite(root, tx => {
          const created = ControlTaskCommands.createTaskInTx(tx, actor, {
            project: input.projectId,
            title: input.title,
            awaitReview: input.awaitReview ?? false,
          });
          const ai = resolveExternalTaskAi(root, tx.store.connection, input.projectId, 'tasks.createAndRequest', input.ai, false);
          const result = requestSdkTask(tx, actor, {
            operation: 'tasks.createAndRequest',
            taskId: created.id,
            instruction: input.instruction,
            data: input.data,
            ai,
            at: new Date(),
          });
          return { taskId: result.task.id, runId: result.runId, preview: false };
        });
      } catch (error) {
        operateProblem(error);
      }
    },
    limit: LARGE_REQUEST_LIMIT,
  },
  'sdk/task/stop': {
    act: () => SDK_WRITE_ACT,
    run: (root, input, context) => {
      const actor = requireActor(context), id = operationId(context);
      return withControlWrite(root, tx => {
        const stopped = stopSdkTask(tx, actor, { taskId: input.taskId, opId: id });
        return { taskId: stopped.id, preview: false };
      });
    },
  },
  'sdk/task/comment': {
    act: input => ({ action: { name: 'task.comment', urgent: false }, task: input.taskId }),
    prepareWrite: (root, { taskId, ...input }, context) => passWords(root, context, commentWords({ task: taskId, ...input }, context)),
    run: (root, input, context) => {
      const caller = requireCaller(context), actor = requireActor(context), id = operationId(context);
      return withControlWrite(root, tx => {
        const task = tasksIn(tx).get(input.taskId);
        if (task.meta.kind === 'project') {
          throw new Problem(PROBLEM_CODE.invalidInput, 'Cannot comment on a project');
        }
        comment(tx, {
          actor,
          runId: caller.kind === 'run' ? caller.runId : null,
          taskId: task.id,
          opId: id,
          expectedTaskHash: task.hash,
          title: input.title,
          description: input.description,
          ...context.passed,
        });
        const updated = tasksIn(tx).get(task.id);
        const entry = updated.meta.log.find(item => item.id === id);
        return { taskId: updated.id, at: new Date(entry ? entry.at : now()).toISOString(), preview: false };
      });
    },
  },
  'sdk/task/answer': {
    preAct: SDK_WRITE_ACT,
    act: (input, { root, db }) => {
      const task = answerTask(db, input.questionId);
      const question = replyQuestion(task, new TaskRepository(root, db).get(task).meta.log, input.questionId);
      return taskAct('task.answer', { task }, { askedTo: question.asked.askedTo, closed: question.closing !== null });
    },
    run: (root, input, context) => {
      const actor = requireActor(context), id = operationId(context);
      return withControlWrite(root, (tx, db) => {
        const taskId = answerTask(db, input.questionId);
        answer(tx, {
          actor,
          taskId,
          questionId: input.questionId,
          body: input.answer,
          opId: id,
          decision: {},
          actorRun: null,
        }, input.answer);
        return { taskId };
      });
    },
    limit: LARGE_REQUEST_LIMIT,
  },
  'sdk/task/get': {
    run: (root, input, context) => {
      const caller = requireCaller(context);
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      try {
        return readControl(root, db => ({ task: readExternalSdkTask(root, db, caller, readScope, input.taskId) }));
      } catch (error) {
        operateProblem(error);
      }
    },
  },
  'sdk/task/list': {
    run: (root, input, context) => {
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      try {
        return readControl(root, db => listExternalSdkTasks(root, db, readScope, input));
      } catch (error) {
        operateProblem(error);
      }
    },
  },
  'sdk/settings/get': {
    run: (root, _input, context) => {
      authorizeRead(root, context, { name: 'settings.read' }, null);
      return sdkSettings(createPersonSettings(root).values());
    },
  },
  'sdk/settings/set': {
    act: () => ({ action: { name: 'settings.set' }, task: null }),
    run: async (_root, input, context) => ({ ...sdkSettings((await context.saveSettings!(input, null)).values), preview: false as const }),
  },
  'sdk/run/get': {
    run: (root, input, context) => {
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      try {
        return readControl(root, db => ({ run: readExternalSdkRun(root, db, readScope, input.runId) }));
      } catch (error) {
        operateProblem(error);
      }
    },
  },
  'task/get': {
    run: async (root, input, context) => {
      const { readScope } = authorizeRead(root, context, { name: 'task.read' }, input.task);
      return taskGet(root, input.task, { log: input.log, runs: input.runs, question: input.question, include: input.include }, readScope);
    },
    readThread: ({ include }) => !include?.some(key => ['files', 'usage', 'openObligations', 'estimateExamples'].includes(key)),
  },
  'task/list': {
    run: async (root, input, context) => {
      const { readScope } = authorizeRead(root, context, { name: 'task.list' }, null);
      return taskList(root, { under: input.under, depth: input.depth, text: input.text, in: input.in, limit: input.limit, cursor: input.cursor, state: input.state,
        all: input.all === true, kind: input.kind }, readScope);
    },
    readThread: ({ text, in: places }) => !text && !places?.length,
  },
  'task/returns': {
    run: async (root, input, context) =>
    readTaskReturns(root, input, authorizeRead(root, context, { name: 'task.read' }, input.task).readScope ?? undefined),
    readThread: () => true,
  },
  'task/values': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, input.task);
      return readControl(root, db => input.changeLog !== undefined
        ? readValuesChange(db, input.task, input.changeLog) : readValuesAt(db, input.task, input.at!));
    },
    readThread: () => true,
  },
  'task/new': {
    act: (input, { root, db, caller, cwd }) => ({
    action: commandAction('task.new', input),
    task: creationParent(root, db, input.parent, caller, cwd), quote: input.quote }),
    run: async (root, input, context) => {
      const caller = requireCaller(context);
      const parentId = readControl(root, db =>
        creationParent(root, db, input.parent, caller, context.cwd ?? null));
      const drafts = input.plan ?? [{ title: input.title!, values: input.values, analysisSubject: input.analysisSubject }];
      for (const draft of drafts) authorizeAnalysisSubject(root, context, draft.analysisSubject);
      const commands = new ControlTaskCommands(root, requireActor(context));
      const creation = { kind: input.kind, color: input.color, alias: input.alias, parentId, tasks: drafts,
        expectedParentHash: input.expectedParentHash };
      if (caller.kind === 'automation_coordinator_run') {
        const tasks = withCoordinatorTaskBudget(root, caller, { additionalCount: drafts.length }, (tx, _db, { origin }) =>
          commands.createIn(tx, { ...creation, userRequested: caller.awaitReview }, origin).tasks);
        return input.plan !== undefined ? { tasks } : { task: tasks[0]! };
      }
      const { tasks } = await commands.create({ ...creation, userRequested: input.fromUser ?? null });
      if (input.plan !== undefined) return { tasks };
      const task = tasks[0]!;
      if (input.cwd !== undefined) await writeProjectLocation(root, task.id, input.cwd, locationOperation(context));
      return { task };
    },
    limit: DOCUMENT_REQUEST_LIMIT,
  },
  'task/update': {
    act: input => taskAct('task.update', input),
    run: async (root, input, context) => {
      authorizeAnalysisSubject(root, context, input.analysisSubject);
      const { task, result } = await new ControlTaskCommands(root, requireActor(context)).update({ id: input.task,
        title: input.title, values: input.values, color: input.color, alias: input.alias, userRequested: input.fromUser, analysisSubject: input.analysisSubject,
        expectedTaskHash: input.expectedTaskHash,
        trigger: input.trigger, triggerNote: input.triggerNote });
      if (input.cwd !== undefined) await writeProjectLocation(root, input.task, input.cwd, locationOperation(context));
      return { task, ...(result && { ignoredTrigger: true as const }) };
    },
    limit: DOCUMENT_REQUEST_LIMIT,
  },
  'task/report': {
    act: (input, { caller }) => {
      const task = reportedTask(input, caller);
      return { action: commandAction('task.report', input), task, quote: input.quote };
    },
    prepareWrite: (root, input, context) =>
      passWords(root, context, reportWords(root, { ...input, opId: operationId(context) }, requireActor(context), requireCaller(context))),
    run: async (root, input, context) =>
      new TaskReportService(root).report({ ...input, ...context.passed, opId: operationId(context) }, requireActor(context), requireCaller(context)),
    limit: DOCUMENT_REQUEST_LIMIT,
    replayFromRun: true,
  },
  'task/resume-status': {
    run: (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, input.task);
      return readControl(root, db => resumeStatus(root, db, input.task));
    },
  },
  'task/request': {
    act: (input, { root, db }) => taskAct('task.request', input, {
      worker: input.agent !== undefined && isWorker(root, db, input.task, input.agent) }),
    run: async (root, { instruction, ...input }, context) =>
      new TaskRequestService(root).request({ ...input, body: instruction, opId: operationId(context) },
        requireActor(context), requireCaller(context)),
    limit: LARGE_REQUEST_LIMIT,
  },
  'task/answer': {
    act: (input, { root, db }) => {
      const task = answerTask(db, input.question, input.task);
      const question = replyQuestion(task, new TaskRepository(root, db).get(task).meta.log, input.question);
      return taskAct('task.answer', { ...input, task }, { askedTo: question.asked.askedTo, closed: question.closing !== null });
    },
    run: async (root, { instruction, ...input }, context) =>
      new TaskRequestService(root).answer({ ...input, task: readControl(root, db => answerTask(db, input.question, input.task)),
        body: instruction, opId: operationId(context) }, requireActor(context), requireCaller(context)),
    limit: LARGE_REQUEST_LIMIT,
  },
  'task/decide': {
    act: input => taskAct('task.decide', input),
    run: (root, input, context) => decideTask(root, input, operationId(context), requireActor(context), requireCaller(context)),
  },
  'task/comment': {
    act: input => taskAct('task.comment', input),
    prepareWrite: (root, input, context) => passWords(root, context, commentWords(input, context)),
    run: async (root, input, context) => {
      const caller = requireCaller(context), actor = requireActor(context), id = operationId(context);
      return withControlWrite(root, (tx, db) => {
        comment(tx, { actor, runId: caller.kind === 'run' ? caller.runId : null,
          taskId: input.task, opId: id, expectedTaskHash: input.expectedTaskHash, title: input.title,
          description: input.description, ...context.passed, urgentReason: input.urgent });
        return { task: controlTaskHead(new TaskRepository(root, db).get(input.task)) };
      });
    },
  },
  'dependency/set': {
    act: input => ({ action: { name: 'dependency.write' }, task: input.task, quote: input.quote }),
    run: async (root, input, context) => new ControlTaskCommands(root, requireActor(context)).dependencies(input),
  },
  'dependency/clear': {
    act: input => ({ action: { name: 'dependency.write' }, task: input.task, quote: input.quote }),
    run: async (root, input, context) => new ControlTaskCommands(root, requireActor(context)).dependencies({ ...input, after: [] }),
  },
  'task/move': {
    act: (input, { root, db }) => {
      if (input.parent === 'none') return taskAct('task.move', input);
      const tasks = new TaskRepository(root, db), tree = new TaskTree(tasks.branch(tasks.projectFor(input.parent)));
      return taskAct('task.move', input, { to: [input.parent, ...tree.ancestors(input.parent).map(task => task.id)] });
    },
    run: async (root, input, context) => new ControlTaskCommands(root, requireActor(context)).move({ id: input.task,
    parentId: input.parent === 'none' ? null : input.parent, expectedTaskHash: input.expectedTaskHash }),
  },
  'agent/assign': {
    act: input => taskAct('agent.assign', input),
    run: async (root, input, context) => {
      const commands = new PlacementCommands(root), actor = requireActor(context);
      const launch = { selected: input.selected, aiStack: input.aiStack, ...modelPickInputs(input), placedAs: input.placedAs, placedNote: input.placedNote };
      const agent = input.role === 'responsible'
        ? await commands.placeNewResponsible({ taskId: input.task, profileKey: input.profile,
          ...launch,
          expectedTaskHash: input.expectedTaskHash, replacePlacementId: input.replace,
          expectedPlacementRevision: input.expectedPlacementRevision }, actor)
        : await commands.placeMember({ taskId: input.task, agentId: input.person, profileKey: input.profile,
          ...launch,
          expectedTaskHash: input.expectedTaskHash,
          expectedResponsibleRevision: responsibleRevision(input.expectedResponsibleRevision) }, actor);
      return placementReceipt(root, agent, input.task);
    },
  },
  'agent/handover': {
    act: input => taskAct('agent.handover', input),
    run: async (root, input, context) => {
      const agent = await new PlacementCommands(root).setResponsible({ taskId: input.task, placementId: input.agent,
        expectedTaskHash: input.expectedTaskHash, expectedPlacementRevision: input.expectedPlacementRevision,
        placedAs: input.placedAs, placedNote: input.placedNote }, requireActor(context));
      return placementReceipt(root, agent, input.task);
    },
  },
  'agent/release': {
    act: (input, { root, db }) => taskAct('agent.release', input, { worker: isWorker(root, db, input.task, input.agent) }),
    run: async (root, input, context) => {
      const commands = new PlacementCommands(root), actor = requireActor(context);
      const caller = requireCaller(context);
      const placement = { taskId: input.task, placementId: input.agent, expectedTaskHash: input.expectedTaskHash,
        expectedPlacementRevision: input.expectedPlacementRevision, decision: input.decision, result: input.result, cause: input.cause,
        aspects: input.aspects, note: input.note };
      // The same fact its act took for authorize: a member's release answers to the responsible's revision.
      const agent = readControl(root, db => isWorker(root, db, input.task, input.agent))
        ? await commands.releaseMember({ ...placement,
          expectedResponsibleRevision: responsibleRevision(input.expectedResponsibleRevision) }, actor, caller.kind === 'run' ? caller.runId : undefined)
        : await commands.release(placement, actor, caller.kind === 'run' ? caller.runId : undefined);
      return placementReceipt(root, agent, input.task);
    },
  },
  'run/get': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, readControl(root, db => runTask(root, db, input.run)));
      return readRunFiles(root, input.run, input.kind ?? 'result');
    },
    readThread: () => true,
  },
  'run/steps': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, readControl(root, db => runTask(root, db, input.run)));
      const index = await readRunStepIndex(root, input.run);
      if (input.step === undefined) return index ? index.range(input.from, input.limit ?? RUN_STEPS_PAGE_LIMIT)
        : { steps: [], total: 0, version: 0, complete: true, generation: 0 };
      const detail = index ? await index.detail(input.step) : null;
      if (!detail) throw new Problem(PROBLEM_CODE.notFound, 'Step does not exist', { run: input.run }, { reason: { kind: 'run_does_not_exist' } });
      return detail;
    },
    readThread: () => true,
  },
  'run/conditions': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, readControl(root, db => runTask(root, db, input.run)));
      return readConditionsView(root, input.run);
    },
    readThread: () => true,
  },
  'run/summary': {
    run: async (root, input, context) => {
      authorizeRead(root, context, { name: 'task.read' }, readControl(root, db => runTask(root, db, input.run)));
      return readRunSummary(root, input.run);
    },
    readThread: () => true,
  },
  'run/list': {
    run: async (root, input, context) =>
      readRunList(root, input, authorizeRead(root, context, { name: 'task.list' }, null).readScope),
    readThread: () => true,
  },
  'run/stop': {
    act: (input, { root, db }) => ({ action: commandAction('run.stop', input), task: stoppableRunTask(root, db, input.run), quote: input.quote }),
    run: async (root, input, context) => {
      const actor = requireActor(context);
      const { result } = requestStop(root, input, context.opId);
      for (const [taskId, runIds] of stoppedByTask(root, [...result.cancelled, ...result.stop_requested]))
        await new ControlTaskCommands(root, actor).recordRunStop({ id: taskId, runIds });
      return result;
    },
  },
  'field/get': {
    run: async (root, input, context) => readSchema(root, schemaTask(root, input.task, context), input.version),
    readThread: () => true,
  },
  'field/use': {
    act: input => ({ action: { name: 'field.use' }, task: input.task, quote: input.quote }),
    run: async (root, input, context) => new ControlTaskCommands(root, requireActor(context)).setSchema({ task: input.task,
    fields: input.inherit ? null : input.fields!, expectedTaskHash: input.expectedTaskHash }),
  },
  'field/list': {
    run: async (root, _input, context) => { authorizeRead(root, context, { name: 'field.list' }, null); return listFields(root); },
  },
  'field/set': {
    act: input => ({ action: { name: 'field.set' }, task: null, quote: input.quote }),
    run: async (root, input) => setField(root, input, now()),
  },
  'field/delete': {
    act: input => ({ action: { name: 'field.delete' }, task: null, quote: input.quote }),
    run: async (root, input) => deleteField(root, input.field),
  },
  'model/rules/list': {
    run: (root, input, context) => readControl(root, db => {
      const caller = requireCaller(context);
      const { readScope } = authorize(db, caller, { name: 'task.list' }, { task: null, quote: null });
      if (input.project) authorize(db, caller, { name: 'task.read' }, { task: input.project, quote: null });
      return modelRules(root, db).list({ ...input, project: input.project ?? readScope ?? undefined },
        key => canReadModelRule(db, caller, key), savedLanguage(root) ?? undefined);
    }),
  },
  'model/rules/get': {
    run: (root, input, context) => readControl(root, db => {
      const caller = requireCaller(context);
      authorize(db, caller, { name: 'task.list' }, { task: null, quote: null });
      const key = input.key === undefined ? undefined : parseInput(modelRuleKeySchema, modelQueryJson(input.key, 'key'));
      const project = key?.project ?? input.project;
      if (project) authorize(db, caller, { name: 'task.read' }, { task: project, quote: null });
      const rules = modelRules(root, db);
      const resolvedKey = rules.commandKey({ ...input, key });
      if (!canReadModelRule(db, caller, resolvedKey)) throw new Problem(PROBLEM_CODE.notFound, 'Model rule does not exist');
      return rules.get(resolvedKey, input.version, undefined, input.history === 'all',
        scope => canReadHistoryScope(db, caller, scope));
    }),
  },
  'model/rules/preview': {
    run: (root, input, context) => readControl(root, db => {
      const caller = requireCaller(context);
      const role = input.role;
      const subject = input.task ?? input.project;
      if (role === 'coordinator') {
        if (subject || input.work !== undefined || input.item !== undefined)
          throw new Problem(PROBLEM_CODE.invalidInput, '--role coordinator does not take --task, --project, --work or --item');
      } else if (input.task && input.project) {
        throw new Problem(PROBLEM_CODE.invalidInput, 'Choose --task or --project');
      }
      authorize(db, caller, { name: subject ? 'task.read' : 'task.list' }, { task: subject ?? null, quote: null });
      const selection = parseInput(modelRulesPreviewLaunchSchema, {
        exclude: modelQueryJson(input.exclude, 'exclude'), policyCandidates: modelQueryJson(input.policyCandidates, 'policy-candidates'),
        aiStack: modelQueryJson(input.aiStack, 'ai-stack'), selected: modelQueryJson(input.selected, 'selected'),
      });
      const rules = modelRules(root, db);
      const options = modelPickInputs({ ...selection, work: input.work, item: input.item });
      const project = subject ? new TaskRepository(root, db).projectFor(subject) : null;
      const scope = role === 'coordinator' ? coordinatorModelScope()
        : { project, key: rules.keyFor(input.task, project, options) };
      return rules.preview({ ...scope, input: modelPickInputs(options, scope.key), workSelector: input.work, prefix: selection.aiStack,
        selected: selection.selected, requestSelected: selection.selected, userNamed: true });
    }),
  },
  'model/rules/set': {
    act: () => ({ action: { name: 'model.rules.write' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) => {
      const rules = modelRules(root, db);
      const result = rules.set(rules.commandEdits(input), {
        changeId: operationId(context), actor: requireActor(context), caller: requireCaller(context), reason: input.reason,
      });
      if (context.changed) context.afterCommit?.(context.changed);
      return result;
    }),
  },
  'model/rules/delete': {
    act: () => ({ action: { name: 'model.rules.write' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) => {
      const result = modelRules(root, db).delete(input, {
        changeId: operationId(context), actor: requireActor(context), caller: requireCaller(context),
      });
      if (context.changed) context.afterCommit?.(context.changed);
      return result;
    }),
  },
  'model/rules/restore': {
    act: () => ({ action: { name: 'model.rules.write' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) => {
      const rules = modelRules(root, db);
      const result = rules.restore(input, {
        changeId: operationId(context), actor: requireActor(context), caller: requireCaller(context),
      });
      if (context.changed) context.afterCommit?.(context.changed);
      return result;
    }),
  },
  'change-history/exclusions/get': {
    run: (root, _input, context) => readControl(root, db => {
      authorize(db, requireCaller(context), { name: 'task.list' }, { task: null, quote: null });
      return readExclusions(db);
    }),
  },
  'change-history/exclusions/set': {
    act: () => ({ action: { name: 'change-exclusions.set' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) =>
      setExclusions(db, input, counts => exclusionsChanged(context, counts))),
    limit: DOCUMENT_REQUEST_LIMIT,
  },
  'change-history/exclusions/add': {
    act: () => ({ action: { name: 'change-exclusions.set' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) =>
      addExclusion(db, input.rule, counts => exclusionsChanged(context, counts))),
  },
  'policy/list': {
    run: (root, input, context) => readControl(root, db => {
      const caller = requireCaller(context);
      authorize(db, caller, { name: input.project === undefined ? 'task.list' : 'task.read' }, { task: input.project ?? null, quote: null });
      return listPolicies(db, input,
        project => canReadHistoryScope(db, caller, { kind: 'policy', targetId: policyKey(project), project }));
    }),
  },
  'policy/get': {
    run: (root, input, context) => readControl(root, db => {
      const project = input.project ?? null;
      authorize(db, requireCaller(context), { name: project === null ? 'task.list' : 'task.read' }, { task: project, quote: null });
      return readPolicy(db, project, input.revision);
    }),
  },
  'policy/set': {
    act: input => ({ action: { name: 'policy.set' }, task: input.project ?? null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) => {
      const project = input.project ?? null, actor = requireActor(context), at = new Date().toISOString();
      const reason = validateChangeReason(requireCaller(context), input.reason);
      writePolicy(db, { project, text: input.text, expectedRevision: input.expectedRevision, actor, at,
        reasonId: () => saveChangeReason(db, { at: Date.parse(at), actor, kind: 'policy/set', reason }) });
      return readPolicy(db, project);
    }),
    limit: DOCUMENT_REQUEST_LIMIT,
  },
  'config/get': {
    run: root => readServerSettings(root),
  },
  'config/refresh-models': {
    act: () => ({ action: { name: 'config.inspect' }, task: null }),
    run: (root, _input, context) => refreshConfiguredModelLists(root, context.agentInspection),
  },
  'config/inspect': {
    act: () => ({ action: { name: 'config.inspect' }, task: null }),
    run: async (root, input, context) => {
      // A check of one typed location looks for nothing on the PATH.
      if (!input.adapter) await context.refreshPath?.();
      return inspectServerSettings(root, input, context.agentInspection);
    },
  },
  'task/attachment/remove': {
    journaled: true,
    act: ({ task }) => ({ action: { name: 'file.write' }, task }),
    run: async (root, input, context) => {
      const result = await removeTaskAttachment(root, input.task, input.requestId, input.name,
        operationId(context), context.grantFileWrite!(input.task));
      await context.fileChanged!(input.task);
      return result;
    },
  },
  'task/attachment/move': {
    journaled: true,
    act: ({ task }) => ({ action: { name: 'file.write' }, task }),
    run: async (root, input, context) => {
      const result = await moveTaskAttachments(root, input.task, input.from, input.to,
        operationId(context), context.grantFileWrite!(input.task));
      await context.fileChanged!(input.task);
      return result;
    },
  },
  'config/set': {
    act: () => ({ action: { name: 'config.set' }, task: null }),
    run: (root, input, context) => saveServerSettings(root, parseInput(configSetInput, input), context.opId, requireActor(context)),
    limit: DOCUMENT_REQUEST_LIMIT,
    journaled: true,
  },
  'workspace/returns': {
    act: () => ({ action: { name: 'admin' }, task: null }),
    run: root => new ReturnRouter(root).pass(),
  },
  'coordinator/memo/get': {
    run: (root, _input, context) => readControl(root, db => readCoordinatorMemo(db, requireCaller(context))),
  },
  'coordinator/context/get': {
    run: (root, _input, context) => readControl(root, db => readCoordinatorContextForCaller(db, requireCaller(context))),
  },
  'coordinator/memo/set': {
    act: () => ({ action: { name: 'coordinator.memo' }, task: null }),
    run: (root, input, context) => withControlWrite(root, (_tx, db) => setCoordinatorMemo(db, requireCaller(context), input.text)),
  },
  'coordinator/message/set': {
    act: () => ({ action: { name: 'coordinator.message' }, task: null }),
    run: (root, input) => withControlWrite(root, (_tx, db) => setMessageTasks(db, input)),
  },
  'coordinator/reply/get': {
    run: async (root, input, context) => readControl(root, db => {
      const caller = requireCaller(context);
      if (caller.kind !== 'coordinator' || !mayReadReply(db, caller, input.message))
        throw new Problem(PROBLEM_CODE.forbidden, 'This Run does not reference that reply', undefined,
          { reason: { kind: 'reply_target_unavailable' } });
      return replyPage(replySource(db, caller.conversation, input.message), input.from);
    }),
    inputEvidence: query => ({ replyTo: query('message') }),
  },
  'task/archive': lifecycleCommand('archive'),
  'task/delete': lifecycleCommand('delete'),
  'task/restore': lifecycleCommand('restore'),
} satisfies { [Name in LocalCommands]: ServerCommand<CommandInput<Name>> };
