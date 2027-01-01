import { scopedSettingsOfTasks } from '../control/scoped-settings.js';
import { hasDueResume } from '../control/auto-resume.js';
import { defaultAiStack } from '../control/model-rules.js';
import { publicReceipt } from '../deliverable-entries.js';
import { owner as deliverableOwner } from '../control/deliverable-reads.js';
import { attachmentLimit } from '../agents-settings.js';
import { commandUpload, deliverableFileResponse, deliverableGitDiff } from './deliverable-transport.js';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { PassEngine } from '../automations/pass-engine.js';
import { replyLanding, replyProblem } from '../automations/reply-pass.js';
import { passRecordWords, recordWordsProblem, sentBackEnough } from '../automations/record-pass.js';
import { assertWrittenByUser, requestWordsProblem } from '../automations/request-pass.js';
import { BundleEngine } from '../automations/bundle-engine.js';
import { CommittedRefusal } from '../control/task-transition.js';
import { settleRecoveredFolderWrites } from '../automations/bundle-runs.js';
import { BundleRuntime, bundleNowWrite } from '../automations/bundle-runtime.js';
import type { PrepareHttp, VerifyHttpDestination } from '../automations/http-transport.js';
import { AutomationIngress, assertRawSignalDataSize, assertSignalDepth, canonicalTriggerJson } from '../automations/signals.js';
import { isHookIngressPath, readHookUrl } from '../automations/hooks.js';
import { handleHook, hookHeaders } from './automation-hook.js';
import type { AutomationSignalData } from '@alpacawork/contract/automation';
import { automationNotices } from '../automations/push.js';
import { automationIdSchema } from '@alpacawork/contract/automation';
import { AnalysisReader, warmAnalysisWhenIdle } from '../analysis/reads.js';
import { saveRunSkills } from '../analysis/run-skills.js';
import { startTallyJob } from '../analysis/tally-job.js';
import { openTallyScope } from '../analysis/tally-scope.js';
import { openRunGitScope } from '../runs/run-git-scope.js';
import { startRunGitImport } from './run-git-import.js';
import { startChangeWatch, type ChangeWatchJob } from '../changes/job.js';
import { recordFileChanges } from '../control/file-changes.js';
import { mcpRequestBytes, type McpFileReadOptions } from '@alpacawork/contract/mcp';
import { installMcpRoute } from './mcp-route.js';
import { readMcpFile } from './mcp-file.js';
import { appRoot } from '../app-paths.js';
import { uiLocaleOrDefault } from '@alpacawork/core/ui-language';
import { resumeKnownUpdates } from '../release/update-controller.js';
import { openBrowser } from '@alpacawork/cli-kit';
import { TelemetryService } from '../telemetry/service.js';
import { monitorTelemetry } from '../telemetry/monitor.js';
import { installTelemetryRoutes } from '../telemetry/routes.js';
import { DesktopRemovedService, installDesktopRemovedRoutes, monitorDesktopRemoved } from '../installation/desktop-removed.js';
import { countCliWrites } from '../telemetry/server-writes.js';
import { placementAgent } from '../telemetry/report.js';
import { monitorUpdates } from '../release/update-discovery.js';
import { clientContract } from './client-contract.js';
import { beforeRestoreOperationSchema,unknownAfterRestoreOperationSchema } from '@alpacawork/contract/recovery';
import { priorRecoveryOperation,assertRestoredMutation } from '../release/recovery-operations.js';
import { assertServeAdmission, restoreId, restoreIdentity, releaseAdmission, RESTORE_HEADER, RECOVERY_PROTOCOL } from '../release/journal.js';
import { awaitRecoveryCommit } from '../release/recovery-readiness.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { publishedProjectLocations } from '../control/project-settings.js';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import {
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { constants as zlib, createGzip, type Gzip } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { type ContentfulStatusCode } from 'hono/utils/http-status';
import { getRequestListener } from '@hono/node-server';
import { compress } from 'hono/compress';
import { collectHttpRoutes, type HttpRegistration } from '@alpacakit/channels/http';
import { defaultSettings, DESKTOP_PUSH_EVENT, DESKTOP_PUSH_HEADER, DESKTOP_PUSH_OPENED_AT_HEADER, desktopPushTokenSchema, modelRulesResultSchema, SCOPED_PUSH_KEYS } from '@alpacawork/contract';
import { cleanBlobDirectory } from '../control/deliverable-blobs.js';
import { ControlStore, keepControlChanges, keepControlTables, openServerWriter, pruneKeptTasks, holdControlWriter, restoreControlWal, readOperationSlot } from '@alpacawork/db';
import { INDEX_HEARTBEAT_MS, WEB_BUILD_HEADER, type ControlTreeDTO } from '@alpacawork/contract/control';
import { type RawValueMap } from '@alpacakit/channels';
import { commandLinks, commandOrigin } from './command-links.js';
import { screenTree, serverCommandTree, serverCommands, PUBLIC_HOST_PATTERN, type Context, type ServeOptions } from './entries.js';
import { answerOnFrame, historyReads, requireListedTask } from './task-read-entries.js';
import { claimOf, identify, jsonHeaders, requestScope, preflightEntryClaim, requireOperationId } from './request-scope.js';
import { startReadThread, type ReadThread } from './read-thread.js';
import { errorBody, failure, faultReason, platform, PROBLEM_CODE, Problem } from '@alpacawork/core';
import { CONFIG_FILE } from '@alpacawork/raw';
import { entryActFor, entryExecutionFor, requestLimitFor, SCREEN } from '../entries.js';
import { operationReadActions } from '@alpacawork/contract/access-boundaries';
import { RunStore } from '@alpacawork/runs';
import { ExplicitMigrationRequired } from '@alpacawork/db';
import { refuseSandboxedCaller } from '../runs/entry.js';
import { RunReviewState } from '../runs/reviews.js';
import { publishWorkspaceIdentity, importLocalStops } from '../runs/local-stops.js';
import { abortOrphanedAutomationRuns, hasDueAutomationRun } from '../runs/automation-lifetime.js';
import { StopDeliveryOwner, inspectExecution, updateRunSequence } from '../runs/execution-control.js';
import { RunEventImporter } from '../runs/event-importer.js';
import { WorkspaceFileThread, type WatchedRun } from './workspace-file-thread.js';
import { ProjectionOwner } from './projection-owner.js';
import { RoutingOwner } from './routing-owner.js';
import type { ChangeKey, ChangeSeq } from '@alpacawork/db';
import { ServeLifecycle } from './lifecycle.js';
import { thisRelease } from '../release/location.js';
import { managerScript, retryBusy, settle } from '../runs/scheduler.js';
import { connectionPath } from '@alpacawork/contract/connection';
import { createPerformanceReceiver } from '../edition.js';
import { createWebAssets } from './web-assets.js';
import { installVoiceRoutes, readVoiceSettings } from '../voice.js';
import { unreadEnvironmentFile } from '../environment-file.js';
import { hostPushKey, pushReevaluationTasks, PushStore, type PushSender, type HeldNotice, type DesktopPushConnection } from './push.js';
import { HostMonitor } from '../host/monitor.js';
import { AgentLimitsMonitor } from '../agents/limits.js';
import type { HostSource } from '../host/measure.js';
import { hostPushEvent } from '../host/alert.js';
import type { RunRoot } from '../host/measure.js';
import { readUnfinishedRunRecords } from '../runs/view.js';
import { readAgentsSettings } from '../agents-settings.js';
import { CHANGES_EVENT, MODEL_LISTS_CHANGED_EVENT, MODEL_LIST_UPDATES_HEADER, type ChangesEventData } from '@alpacawork/contract';
import { initializeVercelPricing, releaseVercelPricing } from '../agents/vercel-pricing.js';
import { initializeModelLists, releaseModelLists } from '../agents/model-lists.js';
import { ModelRules } from '../control/model-rules.js';
import { readServerSettings, refreshConfiguredModelLists } from '../server-settings.js';
import type { EnvironmentFile, HostNotice } from '@alpacawork/contract';
import { Presence, type PresenceStatus } from './presence.js';
import { readControlEnvironment } from '../control/tree.js';
import { taskFolder } from '../control/task-store.js';
import { FileJournal } from '../control/file-journal.js';
import { installTaskFileRoutes, installAttachmentFileRoutes } from './file-routes.js';
import { installCoordinatorRoutes } from './coordinator-routes.js';
import { installChangeHistoryRoutes } from './change-history-routes.js';
import { installRunStepsRoutes } from './run-steps-routes.js';
import { recordSettingChange } from '../coordinator/changes.js';
import { CoordinatorConversation } from '../coordinator/conversation.js';
import { ReturnRouter } from '../control/return-router.js';
import { createFirstRunState, createNoticeState, createPersonSettings, createSnippets, UNSAVED_SETTINGS } from './person-state.js';
import { FirstRunSkills } from '../installation/first-run-skills.js';
import { resolveCaller, type CallerClaim } from '../control/credentials.js';
import { authorize, canReadModelRule, automationProgramCommands, reportTaskFacts, type Action, type Caller } from '../control/authorize.js';
import { refuse, messageForRun, messageWrote, sourceMessage, deliveredMessages, pendingInput } from '../coordinator/messages.js';
import { taskIdSchema, runIdSchema } from '@alpacawork/contract/fields';
import { automationRunTitle, isAutomationRun, runNumber } from '@alpacawork/contract/run';
import { POLL_INTERVAL_MS } from '../poll-interval.js';
import { commitMigrationOpen, isMigrationVerifying } from '../migration/state.js';

/** `environmentFile`: what `serve` read as it started (environment-file.ts); a receiver started without one read none. */
export type ServerOptions = ServeOptions & { pushSender?: PushSender; prepareAutomationHttp?: PrepareHttp; verifyAutomationHttp?: VerifyHttpDestination; hostSource?: HostSource; environmentFile?: EnvironmentFile;
  /** Brings this process's PATH up to date (current-path.ts); a receiver without it keeps the PATH it was given. */ refreshPath?: () => Promise<void>;
  /** Watches the files the change groups name, with the skills under this home; a receiver without it records none of them. */ changeWatch?: { home: string };
  agentInspection?: import('../agents/availability.js').InspectionEnvironment; scheduleModelRefresh?: boolean;
  automationTiming?: import('../automations/bundle-ipc.js').AutomationTimingOptions };

async function body(request: Request, limit: number, checkSource?: (source: string) => void): Promise<RawValueMap> {
  if (request.headers.get('content-type') !== 'application/json')
    throw new Problem(PROBLEM_CODE.invalidInput, 'Content-Type must be application/json', undefined, { reason: { kind: 'content_type_must_application_json' } });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Problem(PROBLEM_CODE.tooLarge, `Request exceeds ${limit / 1024} KiB`, undefined, { reason: { kind: 'request_exceeds_kib', limit: String(limit / 1024) } });
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  let source: string, parsed: RawValueMap;
  try {
    source = checkSource ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString();
    parsed = JSON.parse(source) as RawValueMap;
  } catch {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Expected JSON', undefined, { reason: { kind: 'expected_json' } });
  }
  checkSource?.(source);
  return parsed;
}
/** resolveCaller again inside a write, on its connection: it imports nothing there and opens no other connection. */
function identifyIn(root: string, db: DatabaseSync, claim: CallerClaim): Caller {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try { return resolveCaller(root, claim, store); } finally { store.close(); }
}
/** Authorize stored receipts using their identity and project, regardless of the version of the view they contain. */
const automationVersionReceipt = z.looseObject({});
const automationReceipt = z.looseObject({
  automation: z.looseObject({ id: automationIdSchema, project: taskIdSchema.nullable(),
    latest: automationVersionReceipt, live: automationVersionReceipt.nullable() }),
  saved: automationVersionReceipt.optional(),
});
/** What a saved Task command response names: a Task, a plan's Tasks, or a stop's Runs. */
const receiptNames = z.object({ task: z.object({ id: z.string() }).optional(), tasks: z.array(z.object({ id: z.string() })).optional(),
  cancelled: z.array(z.string()).optional(), stop_requested: z.array(z.string()).optional() });
function isModelWrite(operation: string): boolean {
  return operation === 'model/rules/set' || operation === 'model/rules/restore' || operation === 'model/rules/delete';
}

/** Only currently visible model rule references leave this boundary. */
function modelWriteReceipt(db: DatabaseSync, caller: Caller, saved: unknown) {
  authorize(db, caller, { name: 'model.rules.write' }, { task: null, quote: null });
  const result = modelRulesResultSchema.parse(saved);
  return {
    rows: result.rows.filter(row => canReadModelRule(db, caller, row.key)),
    ...(result.hidden && { hidden: result.hidden.filter(key => canReadModelRule(db, caller, key)) }),
    changeId: result.changeId,
  };
}

/** The Tasks a saved command response is about, read on `db`: the Tasks it names and those of the Runs it names. */
function receiptTasks(root: string, db: DatabaseSync, body: unknown): string[] {
  const names = receiptNames.safeParse(body);
  if (!names.success) return [];
  const { task, tasks = [], cancelled = [], stop_requested = [] } = names.data;
  const runs = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    return [...task ? [task.id] : [], ...tasks.map(item => item.id),
      ...[...cancelled, ...stop_requested].flatMap(run => runs.get(run)?.task ?? [])];
  } finally { runs.close(); }
}
/** Recorded words are optional, and not verified, but words an automation put in the user's are not the user's. */
function authorizeWriteAct(
  db: DatabaseSync,
  caller: Caller,
  act: import('../entries.js').WriteAct,
  options?: { withQuote?: boolean; message?: string },
) {
  const quote = options?.withQuote ? recordedQuote(caller, act.quote) : null;
  const decision = authorize(db, caller, act.action, {
    task: act.task,
    quote,
    ...(options?.message !== undefined ? { message: options.message } : {}),
  });
  if (quote !== null && caller.kind === 'coordinator' && caller.source === 'screen')
    assertWrittenByUser(db, deliveredMessages(db, caller.runId), options!.message, act.task, quote);
  if (decision.readOnly) {
    throw new Problem(PROBLEM_CODE.forbidden, 'This operation requires write permission', undefined,
      { reason: { kind: 'write_permission_required' } });
  }
  return decision;
}

function authorizeWriteCommand(
  db: DatabaseSync,
  caller: Caller,
  command: Pick<import('../entries.js').ServerCommand<Record<string, unknown>>, 'preAct' | 'act'>,
  input: Record<string, unknown>,
  reading: import('../entries.js').WriteReading,
  options?: { withQuote?: boolean; message?: string },
) {
  if (command.preAct) authorizeWriteAct(db, caller, command.preAct, options);
  return authorizeWriteAct(db, caller, command.act!(input, reading), options);
}

function recordedQuote(caller: Caller, text: string | undefined): string | null {
  if (text === undefined) return null;
  if (caller.kind !== 'coordinator')
    throw new Problem(PROBLEM_CODE.invalidInput, 'Only the coordinator quotes the user', undefined,
      { reason: { kind: 'only_coordinator_quotes_user' }, issues: [{ path: 'quote', code: 'coordinator_only', message: '--quote is the coordinator\'s' }] });
  return text;
}
function screenRunning(db: DatabaseSync, caller: Caller): void {
  if (caller.kind === 'coordinator' && caller.source === 'screen' &&
      !db.prepare("SELECT 1 FROM runs WHERE id=? AND conversation_id=? AND state='running'").get(runNumber(caller.runId), caller.conversation))
    throw new Problem(PROBLEM_CODE.forbidden, 'Coordinator Run is not running', undefined,
      { reason: { kind: 'coordinator_run_not_running' } });
}
/** Resolve only schema-safe existing targets, before parsing the full mutation can reject other fields. */
function rawTarget(db: DatabaseSync, value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const task = Object.hasOwn(raw, 'task') ? raw.task : raw.parent;
  if (task !== undefined) return taskIdSchema.safeParse(task).success &&
    db.prepare('SELECT 1 FROM tasks WHERE external_id=?').get(String(task)) ? String(task) : undefined;
  if (runIdSchema.safeParse(raw.run).success) {
    const run = db.prepare('SELECT task_id FROM runs WHERE id=?').get(runNumber(String(raw.run)));
    if (run?.task_id !== null && run?.task_id !== undefined) return String(run.task_id);
  }
  if (typeof raw.agent === 'string' && raw.agent.length <= 128) {
    const placement = db.prepare('SELECT task_id FROM placements WHERE id=?').get(raw.agent);
    if (placement) return String(placement.task_id);
  }
  if (typeof raw.withdraw === 'string' && raw.withdraw.length <= 128) {
    const task = db.prepare('SELECT t.external_id FROM task_log l JOIN tasks t ON t.id=l.task_id WHERE l.id=?').get(raw.withdraw);
    if (task) return String(task.external_id);
  }
  return undefined;
}
function recordMessage(db: DatabaseSync, caller: Caller, sourceRequest: string | undefined): string | undefined {
  if (caller.kind === 'coordinator' && caller.source === 'screen') return sourceMessage(db, caller.runId, sourceRequest);
  if (sourceRequest !== undefined)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Only screen coordinator writes name a source Request', undefined,
      { reason: { kind: 'only_screen_source_request' } });
  return undefined;
}
/** The Fetch view of a Node request's headers. */
function toHeaders(headers: IncomingHttpHeaders): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers))
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) result.append(name, item);
  return result;
}
function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, jsonHeaders);
  res.end(JSON.stringify(value));
}
function connectionFile(root: string, url: string, publicUrl: string | null, generation: string) {
  const filename = connectionPath(root);
  platform.files.writePrivate(filename, JSON.stringify({ url, publicUrl, generation, runManager: managerScript }));
  return filename;
}
/** An SSE response, gzip-compressed when the client accepts it; every write is flushed as one event. */
type Subscriber = { modelListUpdates: boolean; open(): void; write(text: string): void; end(): void; destroyed(): boolean; backlog(): number };
function subscribe(res: ServerResponse, gzip: boolean, webBuild: string | undefined, modelListUpdates: boolean): Subscriber {
  let zip: Gzip | undefined;
  return {
    modelListUpdates,
    open() {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        // A finished subscription closes its connection instead of returning it to an idle pool.
        Connection: 'close',
        'X-Accel-Buffering': 'no',
        ...(webBuild ? { [WEB_BUILD_HEADER]: webBuild } : {}),
        ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
      });
      if (gzip) {
        zip = createGzip({ flush: zlib.Z_SYNC_FLUSH });
        zip.pipe(res);
      }
      // A resumed cursor may have no delta. Open the connection now so clients
      // can recover pending work without waiting for the next heartbeat.
      res.flushHeaders();
    },
    write(text) { (zip ?? res).write(text); },
    end() { (zip ?? res).end(); },
    destroyed: () => res.destroyed,
    backlog: () => res.writableLength + (zip?.writableLength ?? 0),
  };
}
export async function startServer(root: string, port: number, options: ServerOptions = {}) {
  refuseSandboxedCaller();
  const publicHost = options.publicHost;
  if (publicHost !== undefined && !PUBLIC_HOST_PATTERN.test(publicHost))
    throw new Problem(PROBLEM_CODE.invalidInput, 'public-host must be host[:port] in lower case', undefined,
      { reason: { kind: 'public_host_must_host_port_lower_case' } });
  // `serve --timing`: one JSON line on stderr per reconciliation pass and per tree publication.
  const timing = options.timing
    ? (fields: Record<string, unknown>) => console.error(JSON.stringify({ timing: new Date().toISOString(), ...fields }))
    : undefined;
  await resumeKnownUpdates(root).catch(error=>console.error('Update resume needs attention',error));
  assertServeAdmission(root,thisRelease());
  if(thisRelease())await awaitRecoveryCommit(root,thisRelease()!,port);
  const releaseWriter = holdControlWriter(root);
  const changes = keepControlChanges(root);
  // Keep the journal's bounded history available for automation list cursors.
  const releaseAutomationListReplay = changes.log.register('automation-list-replay');
  let projection: ProjectionOwner;
  const releaseRecords = keepControlTables(root, task => task === null || projection?.keepsTaskRecords(task) === true);
  const startupCleanup: (() => void | Promise<void>)[] = [];
  try {
  startupCleanup.push(() => releaseVercelPricing(root), () => releaseModelLists(root));
  let notifyModelLists = () => {};
  await Promise.all([initializeModelLists(root, options.agentInspection, () => notifyModelLists()), initializeVercelPricing(root)]);
  let migrationVerifying = isMigrationVerifying(root);
  const bootstrap = new ControlStore(root, { busyTimeoutMs: 1000 }, migrationVerifying); bootstrap.close();
  const walRestored = migrationVerifying ? false : restoreControlWal(root);
  const initial = readControlEnvironment(root);
  if (initial.errors.some(error => error.path !== '.alpacawork/alpacawork.sqlite'))
    throw new Problem(PROBLEM_CODE.invalidRoot, 'Workspace requires repair or explicit migration before serve', { errors: initial.errors },
      { reason: { kind: 'workspace_requires_repair_or_explicit_migration_before_serve' } });
  if (initial.errors.some(error => error.path === '.alpacawork/alpacawork.sqlite')) {
    let existingRuns: RunStore | null = null;
    try { existingRuns = RunStore.openReadable(root, { busyTimeoutMs: 0 }); }
    catch (error) {
      if (error instanceof ExplicitMigrationRequired)
        throw new Problem(PROBLEM_CODE.invalidRoot, 'Run database requires explicit migration before serve', { errors: initial.errors },
          { reason: { kind: 'run_database_requires_explicit_migration_before_serve' }, cause: error });
    } finally { existingRuns?.close(); }
  }
  root = initial.root;
  migrationVerifying = isMigrationVerifying(root);
  let closeServerWriter: (() => void) | undefined;
  const openWriter = () => {
    if (closeServerWriter) return;
    closeServerWriter = openServerWriter(root);
    startupCleanup.push(() => { try { closeServerWriter?.(); } finally { closeServerWriter = undefined; } });
  };
  if (!migrationVerifying) {
    openWriter();
    const blobStore = new ControlStore(root);
    try { blobStore.write(db => cleanBlobDirectory(root, db)); } finally { blobStore.close(); }
  }
  const coordinator = new CoordinatorConversation(root, () => republish('coordinator'));
  // Reading predates recovery: an unfinished Run that ends during startup is new, unread information.
  await coordinator.seedSeen();
  const web = createWebAssets(root);
  // Startup recovery reads bodies only for leftover terminal exchange files.
  // A committed reply is safe to clean; a mismatch must remain available for review.
  const runReviews = new RunReviewState();
  let startupRunsReadable = true;
  if (!initial.errors.length && !migrationVerifying) {
    const existing = RunStore.openReadable(root, { busyTimeoutMs: 0 });
    try {
      // Validate every stored Run before cleaning any exchange file, keeping only ID and state.
      const reviewed = existing?.readStates() ?? [];
      for (const run of reviewed) runReviews.cleanup(existing!, run);
    }
    catch (error) { startupRunsReadable = false; console.error('Startup Run review could not be read', error); }
    finally { existing?.close(); }
  }
  // Push needs a contact for VAPID (RFC 8292); Apple rejects localhost, so the tailnet name is used when there is one.
  const desktopStreams = new Map<string, Set<DesktopPushConnection>>();
  const push = await PushStore.open(root, { subject: `https://${publicHost ?? 'localhost'}`, sender: options.pushSender,
    desktopConnection: token => desktopStreams.get(token)?.values().next().value, readOnly: migrationVerifying });
  startupCleanup.push(() => push.close());
  const telemetry = new TelemetryService(root);
  const desktopRemoved = new DesktopRemovedService(root, process.env, () => openBrowser(serverBaseUrl, process.env));
  const presence = new Presence(() => performance.now(), () => telemetry.mark({ kind: 'activity' }));
  let runs: RunStore | undefined,
    settling: Promise<void> | undefined, settleError: string | undefined;
  let orderedTail: Promise<void> = Promise.resolve(), queuedWrites = 0, queuedReads = 0;
  // Request bodies are read before entering this lane. A stalled upload cannot
  // keep the periodic reconciliation behind later writes indefinitely.
  function ordered<T>(work: () => Promise<T> | T): Promise<T> {
    const previous = orderedTail;
    let release!: () => void;
    orderedTail = new Promise<void>(resolve => { release = resolve; });
    const queued = performance.now();
    return previous.then(async () => {
      const started = performance.now();
      try { return await work(); } finally { timing?.({ step: 'write', queueMs: started - queued, bodyMs: performance.now() - started }); }
    }).finally(release);
  }
  async function orderedWrite<T>(work: () => Promise<T> | T): Promise<T> {
    queuedWrites++;
    try { return await lifecycle.run(() => ordered(work)); }
    finally { queuedWrites--; }
  }
  const settleAbort = new AbortController();
  const loopDelay = timing ? monitorEventLoopDelay({ resolution: 10 }) : undefined;
  function recordLoopDelay() {
    if (!loopDelay) return;
    timing?.({ step: 'event_loop', maxMainThreadMs: loopDelay.max / 1e6, maxStallMs: loopDelay.max / 1e6 });
    loopDelay.reset();
  }
  const runStore = () => runs ??= new RunStore(root, { busyTimeoutMs: 0 });
  /** The agent can act before its manager's next receipt poll. Import the named input before deciding its record link. */
  async function refreshInputEvidence(runId: string, target: { sourceRequest?: string; replyTo?: string }): Promise<void> {
    const store = runStore(), importer = new RunEventImporter(store), deadline = performance.now() + 2000;
    for (;;) {
      importer.pass([runId]);
      if (!pendingInput(store.connection, runId, target)) return;
      if (performance.now() >= deadline)
        throw new Problem(PROBLEM_CODE.handoffPending, 'The input receipt is not confirmed yet; retry this operation', undefined,
          { reason: { kind: 'coordinator_request_not_delivered' } });
      await delay(20);
    }
  }
  const tallySince = openTallyScope(root);
  const runGitSince = openRunGitScope(root);
  const analysis = new AnalysisReader(root, tallySince, changes.log);
  startupCleanup.push(() => analysis.close());
  let stopAnalysisTally: (() => Promise<void>) | undefined, stopRunGitHistory: (() => Promise<void>) | undefined, changeWatch: ChangeWatchJob | undefined,
    stopAnalysisWarm: (() => void) | undefined;
  const context: Context = { root, webBuild: web.build, push, presence, analysis, agentInspection: options.agentInspection, refreshPath: options.refreshPath,
    verifyAutomationHttp: options.verifyAutomationHttp };
  const generation = randomUUID();
  startupCleanup.push(() => runs?.close());
  const stopDelivery = new StopDeliveryOwner(runStore());
  const readAbort = new AbortController();
  const lifecycle = new ServeLifecycle(root, generation, async () => { await orderedTail; await projection?.drain(); }, () => stopDelivery.gate(), async () => {
    readAbort.abort(new Problem(PROBLEM_CODE.unavailable, 'Serve is quiescing', undefined, { reason: { kind: 'serve_quiescing' } }));
    projection?.pause();
    await closeAutomations();
  });
  /** The values on their way stop with the runtime that carries them, and go on when the server starts again. */
  async function closeAutomations() {
    automationEngine?.close();
    const passes = passEngine?.close();
    await context.bundleRuntime?.close();
    await passes;
  }
  /** One read of the control database, on its own connection. */
  function readControl<T>(work: (db: DatabaseSync) => T): T {
    const control = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
    try { return control.read(work); } finally { control.close(); }
  }
  /**
   * authorize on a read of the control database, for an act that writes nothing there: the screen's index and reads
   * (it holds every project, so it is a person's), a file read, the coordinator API, quiesce.
   */
  const authorizeRead = (caller: Caller, action: Action, task: string | null = null) =>
    readControl(db => authorize(db, caller, action, { task, quote: null }));
  const personSettings = createPersonSettings(root);
  const noticeState = createNoticeState(root);
  const snippets = createSnippets(root);
  let updates: ReturnType<typeof monitorUpdates> | undefined;
  let latestSettings = defaultSettings();
  let settingsReadable = false;
  let pushNoticesError = false, automationPushDirty = true;
  let publishedPresence: PresenceStatus = { state: 'away', until: null };
  context.presenceSettings = () => latestSettings;
  context.automationLanguage = () => uiLocaleOrDefault(latestSettings.language);
  let pushSettingsError = false;
  const personRevisions: import('@alpacawork/contract/control').ControlIndexDTO['person'] = { settings: personSettings.revision(), notices: noticeState.revision(), snippets: snippets.revision(), coordinator: null, practice: null };
  context.personSettings = personSettings;
  context.saveSettings = async (choices, expectedRevision) => {
    const result = await personSettings.save(choices, expectedRevision);
    context.personChanged?.('settings', result.revision);
    return result;
  };
  context.noticeState = noticeState;
  context.snippets = snippets;
  const firstRun = createFirstRunState(root, () => {
    const settings = readAgentsSettings(root);
    if (!settings.ok) throw settings.error;
    const control = new ControlStore(root);
    try { control.write(db => new ModelRules(db, settings.config).seedRecommended(uiLocaleOrDefault(personSettings.values().language))); }
    finally { control.close(); }
  });
  context.firstRun = firstRun;
  const firstRunSkills = new FirstRunSkills({ locale: () => uiLocaleOrDefault(personSettings.values().language),
    writing: path => changeWatch?.pressed(path) });
  context.skills = firstRunSkills;
  void firstRunSkills.adopt();
  /** The screens subscribed to the index. */
  const streams = new Set<Subscriber>();
  const arrival = new AsyncLocalStorage<{ floor: ChangeSeq }>();
  const fileVersions = new Map<string, { version: string | null; observed: ChangeSeq }>();
  const runFileVersions = new Map<import('@alpacawork/contract').RunId, string | null>();
  type FileReadQueue = { tail: Promise<void>; publication?: { nextVersion?: string } };
  const fileReads = new Map<string, FileReadQueue>();
  let fileWorkerAvailable = false, fileAvailabilityObserved = changes.log.latest;
  const fileVersion = (task: string) => {
    if (!fileWorkerAvailable) return null;
    const observation = fileVersions.get(task);
    return observation ? observation.version : '';
  };
  const runFileVersion = (run: import('@alpacawork/contract').RunId): string | null => {
    if (!fileWorkerAvailable) return null;
    return runFileVersions.get(run) ?? '';
  };
  const fileFaults = new Map<string, ControlTreeDTO['errors'][number]>();
  const watchedRuns = new Map<string, Map<string, { id: import('@alpacawork/contract').RunId; task: string; state: string }>>();
  let routing: RoutingOwner;
  let executionPrompt = true, coordinatorDirty = true;
  let lastDemand = changes.log.latest;
  const watcher = WorkspaceFileThread.start(root, observation => {
    const previousFaults = fileFaults.size;
    if (observation.healthy) fileFaults.delete('');
    const availabilityChanged = observation.available !== undefined && observation.available !== fileWorkerAvailable;
    if (observation.available !== undefined) fileWorkerAvailable = observation.available;
    if (observation.available === false) {
      fileVersions.clear();
      runFileVersions.clear();
      fileFaults.clear();
      for (const queue of fileReads.values()) queue.publication = undefined;
    }
    for (const result of observation.fileVersions) {
      if (result.version !== null) fileFaults.delete(result.task);
      else {
        const queue = fileReads.get(result.task);
        if (queue) queue.publication = undefined;
      }
    }
    for (const fault of observation.faults) fileFaults.set(fault.task ?? '', { code: PROBLEM_CODE.readFailed,
      path: fault.path ?? (fault.task ? taskFolder(fault.task) : 'tasks'), message: fault.message, reason: faultReason(new Error(fault.message)) });
    const keys: ChangeKey[] = observation.keys.filter(key => key.kind !== 'files' || !fileReads.get(key.id)?.publication);
    if (availabilityChanged && projection?.current) {
      for (const task of projection.current.records.taskIds()) {
        keys.push({ kind: 'files', id: task });
        for (const run of projection.current.records.taskFact(task, 'watchedRuns') ?? [])
          keys.push({ kind: 'activity', id: run.id });
      }
    }
    if (observation.faults.length || fileFaults.size !== previousFaults) keys.push({ kind: 'person', id: 'file-health' });
    for (const { run, version } of observation.runFileVersions) runFileVersions.set(run, version);
    const observed = changes.log.append(keys);
    if (availabilityChanged) fileAvailabilityObserved = observed;
    for (const { task, version } of observation.fileVersions) {
      const publication = fileReads.get(task)?.publication;
      if (publication && version !== null) publication.nextVersion = version;
      else fileVersions.set(task, { version, observed });
    }
    if (observation.paths.some(path => path.includes('/protocol/') || path.includes('/local-stops/'))) executionPrompt = true;
  });
  const releaseExecutionDemand = changes.log.subscribe(() => {
    const range = changes.log.read('projection');
    let updateRunsChanged = range.kind === 'overflow';
    if (range.kind === 'overflow') { passEngine?.kick(); executionPrompt = true; coordinatorDirty = true; automationPushDirty = true; }
    else for (const batch of range.batches) if (batch.seq > lastDemand) {
      for (const key of batch.keys) {
        if (key.kind === 'automation' || key.kind === 'automation_run') automationPushDirty = true;
        if (key.kind === 'automation_pass') { passEngine?.kick(); executionPrompt = true; coordinatorDirty = true; }
        if (['request', 'run', 'attempt', 'start_grant', 'stop_epoch'].includes(key.kind)) {
          executionPrompt = true;
          if (key.kind !== 'request') updateRunsChanged = true;
        }
        if (['conversation', 'dialogue', 'refusal', 'config'].includes(key.kind) || key.kind === 'person' && key.id === 'coordinator') coordinatorDirty = true;
        // What a message has written on Tasks so far shows in the conversation while it is still at work.
        if (!coordinatorDirty && key.kind === 'log') coordinatorDirty = readControl(db => messageWrote(db, key.id));
        if (!coordinatorDirty && ['run', 'activity', 'request'].includes(key.kind)) {
          coordinatorDirty = readControl(db => {
            const row = key.kind === 'request' ? db.prepare('SELECT task_id FROM requests WHERE id=?').get(key.id)
              : db.prepare('SELECT task_id FROM runs WHERE id=?').get(Number(key.id.replace(/^R/, '')));
            return !!row && row.task_id === null;
          });
        }
      }
    }
    if (updateRunsChanged) updates?.runsChanged();
    lastDemand = range.through;
  });
  startupCleanup.push(() => watcher.close(), () => releaseExecutionDemand());
  function readPersonalSettings() {
    const previousAwayAfter = settingsReadable ? latestSettings['push.awayAfter'] : null;
    try {
      latestSettings = personSettings.values();
      settingsReadable = true;
      pushSettingsError = false;
    } catch (error) {
      settingsReadable = false;
      if (!pushSettingsError) console.error('Task Push settings could not be read', error);
      pushSettingsError = true;
    }
    const awayAfter = settingsReadable ? latestSettings['push.awayAfter'] : null;
    if (awayAfter !== previousAwayAfter) updates?.changed();
  }
  let observingPush: Promise<void> | undefined;
  const pushPending = new Map<string, number>();
  let pushObservationError = false;
  let coordinatorWork: ReturnType<typeof coordinator.work> = null;
  async function personalProjection() {
    readPersonalSettings();
    personRevisions.settings = settingsReadable ? personSettings.revision() ?? UNSAVED_SETTINGS : null; personRevisions.notices = noticeState.revision(); personRevisions.snippets = snippets.revision(); personRevisions.practice = firstRun.practice();
    if (coordinatorDirty) try {
      const snapshot = coordinator.snapshot(generation);
      personRevisions.coordinator = { id: snapshot.conversation.id, revision: snapshot.revision };
      coordinatorWork = coordinator.work(); coordinatorDirty = false;
    } catch (error) { console.error('Coordinator projection could not be read', error); }
    publishedPresence = presence.status(latestSettings);
    return { person: { ...personRevisions }, presence: publishedPresence, host: hostNotice, coordinatorWork,
      migrationVerify: migrationVerifying,
      errors: [...fileFaults.values(), ...runReviews.issues, ...(settleError ? [{ code: PROBLEM_CODE.readFailed,
        path: '.alpacawork/runs', message: settleError, reason: faultReason(new Error(settleError)) }] : [])] };
  }
  function queuePushObservation() {
    if (migrationVerifying || observingPush || lifecycle.state !== 'accepting' || !settingsReadable || !pushPending.size) return;
    observingPush = lifecycle.run(async () => {
      const frame = projection.current;
      if (!frame || frame.records.environment().errors.length) return;
      const pending = [...pushPending], ids = pending.map(([id]) => id), changed = new Map<string, Map<string, HeldNotice>>();
      for (const id of ids) changed.set(id, projection.notices(id));
      // Each Task notifies as its own project decides.
      const noticed = ids.filter(id => changed.get(id)!.size > 0);
      const decided = noticed.length ? readControl(db => scopedSettingsOfTasks(db, noticed, SCOPED_PUSH_KEYS)) : new Map<string, never>();
      await push.observeChanged(changed, { language: latestSettings.language ?? null, notifies: (task, kind) => decided.get(task)?.[kind] === true }, Date.now());
      for (const [id, version] of pending) if (pushPending.get(id) === version) pushPending.delete(id);
      pushObservationError = false;
    }).catch(error => {
      if (!pushObservationError) console.error('Task Push observation failed', error);
      pushObservationError = true;
    }).finally(() => { observingPush = undefined; });
  }
  function republish(id = 'metadata') { changes.log.append([{ kind: 'person', id }]); }
  const newTallies = new Set<string>();
  projection = new ProjectionOwner({ root, generation, log: changes.log, history: historyReads,
    observations: { fileVersion, runFileVersion, tallies: () => newTallies },
    run: work => lifecycle.run(work), write: work => ordered(work), accepting: () => lifecycle.state === 'accepting', readOnly: () => migrationVerifying, personal: personalProjection, locations: () => publishedProjectLocations(root), timing,
    fault: error => console.error('Projection catch-up failed', error),
    published: (frame, previous, work, full, fileRuns) => {
      pruneKeptTasks(root);
      if (!migrationVerifying && (full || work.through > work.after || work.tasks.size)) routing.enqueue(work, full);
      const ids = full ? new Set([...frame.records.taskIds(), ...previous?.records.taskIds() ?? []])
        : new Set([...(frame.patch?.tasks.upsert.map(row => row.id) ?? []), ...(frame.patch?.tasks.remove ?? []), ...work.tasks]);
      for (const id of pushReevaluationTasks(ids, frame.records, previous?.records)) pushPending.set(id, frame.pv);
      const runUpserts: WatchedRun[] = [...fileRuns.upsert], runRemovals: import('@alpacawork/contract').RunId[] = [...fileRuns.remove];
      for (const id of ids) {
        const old = watchedRuns.get(id) ?? new Map(), next = new Map();
        for (const run of frame.records.taskFact(id, 'watchedRuns') ?? []) {
          const fact = { id: run.id, task: id, state: run.state };
          next.set(run.id, fact);
          if (old.get(run.id)?.state !== run.state) runUpserts.push(fact);
        }
        for (const run of old.keys()) if (!next.has(run)) runRemovals.push(run as import('@alpacawork/contract').RunId);
        if (next.size) watchedRuns.set(id, next); else watchedRuns.delete(id);
      }
      if (runUpserts.length || runRemovals.length) {
        const upserted = new Set(runUpserts.map(item => item.id));
        for (const run of runRemovals) if (!upserted.has(run)) runFileVersions.delete(run);
        watcher.updateRuns({ upsert: runUpserts, remove: runRemovals });
      }
      const event = full ? 'index' : 'patch', body = full ? projection.index() : frame.patch && JSON.stringify(frame.patch);
      if (body) for (const subscriber of streams) publish(subscriber, event, body, `${frame.generation}:${projection.rev}`);
      publishChanges();
      queuePushObservation();
    } });
  startupCleanup.push(() => projection.close());
  const router = new ReturnRouter(root, miss => timing?.({ ...miss }));
  routing = new RoutingOwner(changes.log, router, () => projection.current, work => ordered(work),
    overdue => lifecycle.state !== 'accepting' || !overdue && (queuedWrites > 0 || queuedReads > 0), timing, async overdue => {
      if (starting || lifecycle.state !== 'accepting' || !projection.current) return false;
      const floor = changes.log.latest;
      if (overdue || projection.current.applied >= floor) return true;
      // Do not hold the routing deadline while the projection catches up.
      void projection.read(floor).catch(error => console.error('Projection read failed', error));
      return false;
    });
  startupCleanup.push(() => routing.close());
  context.readFrame = (floor, retain, after) => projection.read(
    Math.max(floor ?? 0, arrival.getStore()?.floor ?? changes.log.latest) as ChangeSeq, readAbort.signal, retain, after);
  context.versionTurns = (task, versions) => answerOnFrame(context, frame => historyReads.versionTurns(frame, task, versions));
  context.readTaskFiles = async task => {
    const queue: FileReadQueue = fileReads.get(task) ?? { tail: Promise.resolve() };
    const prior = queue.tail;
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    queue.tail = turn;
    fileReads.set(task, queue);
    try {
      await prior;
      readAbort.signal.throwIfAborted();
      // The worker sends the observation from the walk before resolving this request.
      const listing = await watcher.readFiles(task);
      if (fileVersion(task) !== listing.version)
        throw new Problem(PROBLEM_CODE.readFailed, 'Task files could not be read', undefined,
          { reason: { kind: 'task_files_unreadable' } });
      // Let the version read by this request reach a frame before publishing further changes to this Task.
      // Only the newest pending version is needed. Other Tasks continue to publish normally.
      const publication: NonNullable<FileReadQueue['publication']> = {};
      queue.publication = publication;
      const floor = Math.max(arrival.getStore()?.floor ?? changes.log.latest, fileAvailabilityObserved,
        fileVersions.get(task)?.observed ?? 0) as ChangeSeq;
      try {
        const frame = await projection.read(floor, readAbort.signal);
        requireListedTask(frame, task);
        const summary = frame.records.summary(task);
        if (queue.publication !== publication || summary && summary.fileVersion !== listing.version)
          throw new Problem(PROBLEM_CODE.readFailed, 'Task files could not be read', undefined,
            { reason: { kind: 'task_files_unreadable' } });
        return { frame, listing };
      } finally {
        if (queue.publication === publication) {
          queue.publication = undefined;
          const version = publication.nextVersion;
          if (version !== undefined && version !== fileVersion(task)) {
            const observed = changes.log.append([{ kind: 'files', id: task }]);
            fileVersions.set(task, { version, observed });
          }
        }
      }
    } finally {
      release();
      if (queue.tail === turn) fileReads.delete(task);
    }
  };
  /** The one test of whether the screen still shows the person's presence; reports, manual away and the poll ask it. */
  function publishPresence(current: PresenceStatus) {
    if (current.state !== publishedPresence.state || current.until !== publishedPresence.until) republish();
  }
  context.presenceChanged = () => {
    publishPresence(presence.status(latestSettings));
    updates?.changed();
  };
  let hostNotice: HostNotice | null = null;
  let automationEngine: BundleEngine | undefined, passEngine: PassEngine | undefined;
  /**
   * Running Runs and their agent processes, read from their own connection so a sample never joins a settle transaction.
   * A coordinator Run has no Task and so no title: whoever shows it names it in the reader's language.
   */
  const runningRoots = (): RunRoot[] => {
    const records = projection.current?.records;
    return readUnfinishedRunRecords(root).flatMap(run => run.state === 'running' && run.pids.agent !== null ? [{
      runId: run.id, taskId: run.task,
      title: isAutomationRun(run) ? automationRunTitle(run.automation)
        : run.task === null ? '' : records?.summary(run.task)?.title ?? '',
      role: run.role,
      model: launchModelAndEffort(run.launch).modelId, pid: run.pids.agent }] : []);
  };
  const host = new HostMonitor({ root, runs: runningRoots, source: options.hostSource,
    parallel: () => { const settings = readAgentsSettings(root); return settings.ok ? settings.config.limits.parallel : null; },
    noticeChanged: notice => { hostNotice = notice; republish(); },
    episodeStarted: (episode, sample) => {
      if (settingsReadable && latestSettings['push.host'] === true)
        void push.record(hostPushEvent(episode, sample, uiLocaleOrDefault(latestSettings.language))).catch(error => console.error('Host Push event could not be saved', error));
    },
    episodeHeld: start => push.holdHost(start === null ? null : hostPushKey(start)),
    log: line => console.error(line) });
  context.host = host;
  context.screenSampling = createPerformanceReceiver !== undefined;
  context.limits = new AgentLimitsMonitor({ environment: options.agentInspection,
    config: async () => {
      const settings = readAgentsSettings(root);
      return settings.ok ? { agents: settings.config.agents, rows: readControl(db => defaultAiStack(db, settings.config)) } : null;
    } });
  /** One SSE event. A subscriber that has stopped reading is dropped rather than buffered without bound. */
  function publish(subscriber: Subscriber, event: 'index' | 'patch' | typeof DESKTOP_PUSH_EVENT | typeof MODEL_LISTS_CHANGED_EVENT | typeof CHANGES_EVENT, data: string, id?: string): boolean {
    try {
      if (!subscriber.destroyed() && subscriber.backlog() <= 4 * 1024 * 1024) {
        subscriber.write((id ? `id: ${id}\n` : '') + `event: ${event}\ndata: ${data}\n\n`);
        return true;
      }
    } catch { /* A disconnected viewer cannot reject a healthy screen read. */ }
    streams.delete(subscriber);
    try { subscriber.end(); } catch { /* The socket is already closed. */ }
    return false;
  }
  let changesTold: number | null = null;
  /** Tells every screen that the change history gained an entry, or that rows which follow files moved (`rewritten`). */
  function publishChanges(rewritten = false): void {
    const latest = Number(readControl(db => db.prepare("SELECT seq FROM sqlite_sequence WHERE name='change_history'").get())?.seq ?? 0);
    if (!rewritten && (changesTold === null || latest === changesTold)) { changesTold = latest; return; }
    changesTold = latest;
    tellChanges('entries');
  }
  function tellChanges(what: ChangesEventData): void {
    for (const subscriber of streams) publish(subscriber, CHANGES_EVENT, what);
  }
  let modelListsChanged = false;
  const modelListProfiles = () => JSON.stringify(readControlEnvironment(root).profiles);
  notifyModelLists = () => {
    if (lifecycle.state !== 'accepting') return;
    modelListsChanged = true;
    const watchers = [...streams].filter(subscriber => subscriber.modelListUpdates);
    if (watchers.length === 0) return;
    const profiles = modelListProfiles();
    for (const subscriber of watchers) publish(subscriber, MODEL_LISTS_CHANGED_EVENT, profiles);
  };
  context.changed = () => { changes.log.append([{ kind: 'config', id: CONFIG_FILE }]); };
  context.exclusionsChanged = () => tellChanges('exclusions');
  context.personChanged = (kind, revision) => {
    if (personRevisions[kind] === revision) return;
    personRevisions[kind] = revision;
    if (kind === 'settings') readPersonalSettings();
    changes.log.append([{ kind: 'person', id: kind }]);
  };

  // Hono owns API routing and JSON replies. Host/Origin checks, static assets and SSE stay
  // on the raw Node response below.
  const api = new Hono();
  const mcpRequests = new WeakSet<Request>();
  const mcpReads = new WeakMap<Request, McpFileReadOptions>();
  installMcpRoute(api, { root, enabled: options.mcp === true, publicHost, version: options.mcp ? z.object({ version: z.string() }).parse(
      JSON.parse(readFileSync(join(appRoot(import.meta.url), 'package.json'), 'utf8'))).version : '',
    readJson: request => body(request, mcpRequestBytes),
    forward: (request, fileRead) => {
      mcpRequests.add(request);
      if (fileRead) mcpReads.set(request, fileRead);
      return api.fetch(request);
    },
    identify: claim => identify(root, claim),
    authorizeUpload: (caller, task, path) => {
      readControl(db => authorizeFileWrite(db, caller, task, path));
    },
  });
  // JSON answers are compressed when the browser accepts it; the index is mostly repeated keys.
  api.use('/api/*', compress({ encoding: 'gzip' }));
  const commandRoutes = collectHttpRoutes(serverCommandTree.tree);
  const screenRoutes = collectHttpRoutes(screenTree);
  const routeActs = new Map<string, Action | null | undefined>();
  screenRoutes.forEach(route => routeActs.set(`${route.method} /api${route.path}`, entryActFor(route.handler)));
  /** Each request's claim and working directory, read before any route; its caller, once resolved (`callerOf`). */
  const scopes = new WeakMap<Request, ReturnType<typeof requestScope> & { caller?: Caller }>();
  const scopeOf = (request: Request) => scopes.get(request)!;
  /** Who calls (resolveCaller): resolved when first asked, and kept for the rest of the request. */
  const callerOf = (request: Request): Caller => {
    const scope = scopeOf(request);
    return scope.caller ??= identify(root, scope.claim);
  };
  /** Whether an operation ID already saved a command's or a file's write. */
  const operationRecorded = (id: string) => readControl(db => {
    const { receipt, file } = readOperationSlot(db, id);
    return !!receipt || file;
  });
  /** Operation IDs belong to the program attempt that supplied them. */
  const receiptIdOf = (caller: Caller, opId: string) => caller.kind === 'program'
    ? createHash('sha256').update(JSON.stringify([caller.attemptId, opId])).digest('hex') : opId;
  api.use('/api/*', clientContract(root));
  api.use('/api/*', async (c, next) => {
    const url = new URL(c.req.url);
    const cli = c.req.header('x-alpacawork-client') === 'cli';
    const command = serverCommands.get(`${c.req.method} ${url.pathname}`);
    scopes.set(c.req.raw, requestScope(c.req.raw.headers, cli, cli && command?.implementation.replayFromRun === true, mcpRequests.has(c.req.raw)));
    if (scopeOf(c.req.raw).claim.program &&
        !automationProgramCommands.some(id => id === command?.id))
      throw new Problem(PROBLEM_CODE.forbidden, 'This operation is outside the automation program grant');
    const isMigrationOpen = c.req.method === 'POST' && url.pathname === '/api/migration/open';
    const isRuntimeControl = url.pathname === '/api/runtime/quiesce' || url.pathname === '/api/runtime/reserve-update';
    const isReadOnlyMethod = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
    if (migrationVerifying && !isReadOnlyMethod && !isRuntimeControl && !isMigrationOpen) {
      throw new Problem(PROBLEM_CODE.conflict, 'Workspace is in migration verification mode; writes are disabled until opened', undefined,
        { reason: { kind: 'migration_verifying' } });
    }
    const mutation = !isReadOnlyMethod && !isRuntimeControl;
    if (mutation) {
      lifecycle.admit();
      // Resolve credentials without session-import side effects before the common restore gate.
      readControl(db=>identifyIn(root,db,scopeOf(c.req.raw).claim));
      const sentRestoreId = c.req.header(RESTORE_HEADER) ?? null;
      const operationId = c.req.header('X-Alpacawork-Op-Id') ?? null;
      if (command?.kind === 'run') {
        if (sentRestoreId === null) {
          const message = 'Restore ID is required to execute a command';
          throw new Problem(PROBLEM_CODE.invalidInput, message, undefined,
            { reason: { kind: 'validation_error' }, issues: [{ path: RESTORE_HEADER, code: 'required', message }] });
        }
        if (operationId !== null) {
          const message = 'An execution does not take an operation ID';
          throw new Problem(PROBLEM_CODE.invalidInput, message, undefined,
            { reason: { kind: 'validation_error' }, issues: [{ path: 'X-Alpacawork-Op-Id', code: 'invalid_value', message }] });
        }
      }
      assertRestoredMutation(root, sentRestoreId, operationId, operationRecorded);
    }
    if(!['/api/update/status','/api/update/review','/api/update/confirm','/api/update/cancel','/api/runtime/readiness','/api/runtime/preflight','/api/runtime/quiesce','/api/runtime/reserve-update','/api/runtime/recovery'].includes(url.pathname)&&releaseAdmission(root)==='maintenance')
      throw new Problem(PROBLEM_CODE.unavailable,'Release maintenance is incomplete',undefined,{reason:{kind:'release_maintenance_incomplete'}});
    // Resolve a CLI caller before the command runs. Identifying an outside conversation may import managed sessions.
    // Screen routes identify the caller when they need it.
    if (cli) {
      preflightEntryClaim(root, routeActs.get(`${c.req.method} ${c.req.path}`), scopeOf(c.req.raw).claim);
      callerOf(c.req.raw);
    }
    return next();
  });
  // Each CLI write counts once it is saved, by its caller's way; the screen's writes count on the screen.
  api.use('/api/*', countCliWrites(telemetry, { caller: callerOf, task: id => readControl(db => reportTaskFacts(db, id)),
    agentOf: placement => placementAgent(root, placement),
    recorded: operationRecorded }));
  // The listener answers only loopback names and the public one, so any other is this PC.
  const fromThisPc = ({ headers }: Request) => headers.get('host') !== publicHost && headers.get('sec-fetch-site') === 'same-origin';
  installDesktopRemovedRoutes(api, desktopRemoved, { fromThisPc, readJson: request => body(request, 1024),
    requirePerson: request => { authorizeRead(callerOf(request), SCREEN); } });
  installTelemetryRoutes(api, telemetry, request => { authorizeRead(callerOf(request), SCREEN); });
  installVoiceRoutes(api, root, request => { authorizeRead(callerOf(request), SCREEN); });
  installChangeHistoryRoutes(api, {
    root, read: readControl, caller: callerOf, mutate: orderedWrite,
    callerIn: (db, request) => identifyIn(root, db, scopeOf(request).claim),
    readJson: (request, limit = 64 * 1024) => body(request, limit),
    home: options.changeWatch?.home ?? platform.user.home(),
    opened: () => changeWatch?.opened(),
    restored: () => publishChanges(),
    readSome: () => tellChanges('read'),
    regrouped: () => {
      changeWatch?.regrouped();
      tellChanges('groups');
      publishChanges(true);
    },
  });
  api.get('/api/automations/:id/hook', c => {
    authorizeRead(callerOf(c.req.raw), { name: 'automation.hook.get' });
    const origin = publicHost === undefined ? commandOrigin(c.req.raw) : `https://${publicHost}`;
    const url = readControl(db => readHookUrl(db, c.req.param('id'), origin, restoreId(root)));
    return c.json({ url }, 200, { ...jsonHeaders, ...hookHeaders });
  });
  // Settings shows where the file is and why a line of it set nothing. The report holds nothing read from the file.
  const environmentFile = options.environmentFile ?? unreadEnvironmentFile(process.env);
  api.get('/api/environment-file', c => {
    authorizeRead(callerOf(c.req.raw), SCREEN);
    return c.json(environmentFile, 200, { 'Cache-Control': 'no-store' });
  });
  /** Observe the committed file bytes in the worker before publishing their file-list mark. */
  function attachmentChanged(task?: string) {
    return (task === undefined ? watcher.repair() : watcher.observeTask(task))
      .catch(error => console.error('Written Task files could not be observed', error));
  }
  function authorizeFileWrite(db: DatabaseSync, caller: Caller, task: string, path?: string) {
    const writer = authorize(db, caller, { name: 'file.write', path }, { task, quote: null,
      isInstalledAddon: name => firstRunSkills.isInstalledAddon(name) });
    if (path !== undefined && caller.kind === 'run' && caller.taskId !== task)
      new FileJournal(root).assertDirectTaskPath(task, path);
    return writer;
  }
  const fileOptions = {
    /** A file read is a read of its Task. */
    authorizeRead: (request: Request, task: string) => { authorizeRead(callerOf(request), { name: 'task.read' }, task); },
    /**
     * A write is file.write: refused here before its bytes are read, and asked again, for the caller identified again,
     * in the transaction FileJournal reserves it in (its grant), so that an upload outliving its Run writes nothing.
     */
    authorizeWrite: (request: Request, task: string, path?: string) => {
      const caller = callerOf(request);
      readControl(db => authorizeFileWrite(db, caller, task, path));
      const { claim } = scopeOf(request);
      return (db: DatabaseSync) => authorizeFileWrite(db, identifyIn(root, db, claim), task, path);
    },
    mcpRead: (request: Request, task: string, path: string) => {
      const read = mcpReads.get(request);
      return read ? readMcpFile(root, task, path, commandOrigin(request, publicHost), read) : undefined;
    },
    changed: attachmentChanged,
    links: (request: Request, value: unknown) => commandLinks(value, commandOrigin(request, publicHost)),
    mutate: <T>(work: () => T | Promise<T>) => lifecycle.run(work),
  };
  api.get('/api/deliverables/:id/versions/:version/parts/:label', c => {
    const { id, version, label } = c.req.param();
    return deliverableFileResponse(root, callerOf(c.req.raw), c.req.raw, id, version, label);
  });
  api.get('/api/deliverables/:id/versions/:version/git-diff/:label', async c => {
    const { id, version, label } = c.req.param();
    return c.json(await deliverableGitDiff(root, callerOf(c.req.raw), id, version, label), 200);
  });
  installTaskFileRoutes(api, root, fileOptions);
  installAttachmentFileRoutes(api, root, fileOptions);
  // The conversation lives in the control database: its writes take the ordered lane, so their commits reach the index
  // like any other (`readConversationRevision`) and quiesce waits for that publication.
  installCoordinatorRoutes(api, root, generation, coordinator, request => {
    authorizeRead(callerOf(request), { name: 'coordinator.screen' });
  }, orderedWrite);
  // A Run's steps are read as `run get` reads its result: a read of its Task; a coordinator's Run is the conversation's.
  installRunStepsRoutes(api, root, (request, id) => {
    const caller = callerOf(request);
    return readControl(db => {
      const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
      try {
        const run = store.runtimeGet(id);
        if (!run) throw new Problem(PROBLEM_CODE.notFound, 'Run does not exist', { run: id }, { reason: { kind: 'run_does_not_exist' } });
        authorize(db, caller, run.task ? { name: 'task.read' } : { name: 'coordinator.screen' }, { task: run.task ?? null, quote: null });
        return run;
      } finally { store.close(); }
    });
  });

  api.get('/api/runtime/recovery',c=>{
    // Identity is information, never a credential. Credential syntax/Run validity still uses the existing caller Owner.
    callerOf(c.req.raw);
    return c.json({protocol:RECOVERY_PROTOCOL,restoreId:restoreId(root)},200,jsonHeaders);
  });
  const readOperation = (opId: string, caller: Caller) => {
    const control = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
    try {
      // The operation ID alone names an operation. Its receipt follows the read access of the saved records.
      const found = control.read(db => {
        const read = (tasks: readonly string[]) => {
          for (const { action, task } of operationReadActions(tasks)) authorize(db, caller, action, { task, quote: null });
        };
        const { receipt: row } = readOperationSlot(db, opId);
        const file = db.prepare(`SELECT o.state,o.result_json,t.external_id AS task FROM file_operations o
          LEFT JOIN tasks t ON t.id = o.task_uuid WHERE o.op_id=?`).get(opId);
        const fileTasks = file?.task === null || file?.task === undefined ? [] : [String(file.task)];
        if (row) {
          let body: unknown = JSON.parse(String(row.response_json));
          const savedAutomation = automationReceipt.safeParse(body);
          if (String(row.operation).startsWith('deliverable.')) {
            const receipt = body as { id: number };
            read([deliverableOwner(db, receipt.id)]);
            body = publicReceipt(receipt);
          } else if (isModelWrite(String(row.operation))) {
            body = modelWriteReceipt(db, caller, body);
          } else if (savedAutomation.success) {
            const { readScope } = authorize(db, caller, { name: 'automation.get' }, { task: null, quote: null });
            if (readScope !== null && savedAutomation.data.automation.project !== null && readScope !== savedAutomation.data.automation.project)
              throw new Problem(PROBLEM_CODE.notFound, 'Automation does not exist', undefined,
                { reason: { kind: 'automation_does_not_exist' } });
            if (caller.kind !== 'human') {
              const { automation, saved, ...fields } = savedAutomation.data;
              body = { ...fields, automation: { ...automation, latest: { ...automation.latest, sourceRequest: null },
                live: automation.live && { ...automation.live, sourceRequest: null } },
                ...(saved && { saved: { ...saved, sourceRequest: null } }) };
            }
          } else read([...fileTasks, ...receiptTasks(root, db, body)]);
          if (stopDelivery.hasPendingOperation(opId, db)) return {
            state: 'committed_pending_delivery',
            message: 'Retry the original write with the same input, operation ID and restore ID.',
          };
          return { state: 'committed', status: Number(row.status), body };
        }
        if (!file) {
          const restored=restoreIdentity(root);
          if(!restored)return {state:'not_found'};
          const prior=priorRecoveryOperation(root,opId);
          if(prior) {
            read(prior.tasks);
            return beforeRestoreOperationSchema.parse({state:'before_restore',restoreId:restored.id,previous:prior,notFoundProvesUnexecuted:false});
          }
          // An absence following rollback never proves that the operation was not executed.
          read([]);
          return unknownAfterRestoreOperationSchema.parse({state:'unknown_after_restore',restoreId:restored.id,notFoundProvesUnexecuted:false});
        }
        read(fileTasks);
        if (file.state !== 'published')
          return { state: file.state === 'needs_review' ? 'needs_review' : 'pending' };
        const receipt = JSON.parse(String(file.result_json)) as { status: number; body: unknown };
        return { state: 'committed', status: receipt.status, body: receipt.body };
      });
      return found;
    } finally { control.close(); }
  };
  const automationIngress = new AutomationIngress();
  function register<Values extends RawValueMap, Input>(route: HttpRegistration<Values, Input, Context, unknown>,
    spec?: ReturnType<typeof serverCommands.get>) {
    const implementation = spec?.implementation;
    const writes = spec?.kind === 'write', runs = spec?.kind === 'run', act = spec ? null : entryActFor(route.handler);
    const lifecycleEntry = entryExecutionFor(route.handler) === 'lifecycle';
    if (act === undefined) throw new Error(`An HTTP entry that is no CLI command declares its act: ${route.method} /api${route.path}`);
    api.on(route.method, '/api' + route.path, async (c) => {
      const { claim, cwd } = scopeOf(c.req.raw);
      const links = (value: unknown) => spec && !spec.id.startsWith('automation/')
        ? commandLinks(value, commandOrigin(c.req.raw, publicHost)) : value;
      // An entry that is no command is authorized by the act it declares, before its request is read.
      preflightEntryClaim(root, act, claim);
      if (act) authorizeRead(callerOf(c.req.raw), act);
      const needsInputEvidence = writes || implementation?.inputEvidence;
      const pinned = needsInputEvidence ? callerOf(c.req.raw) : undefined;
      const multipart = implementation?.uploads && /^multipart\/form-data;/i.test(c.req.header('content-type') ?? '')
        ? await commandUpload(c.req.raw, attachmentLimit(root)) : undefined;
      const rawValues = multipart ? multipart.values : route.method === 'GET' ? undefined
        : route.path === '/presence/away' || route.path === '/presence/resume' ? {}
        : await body(c.req.raw, implementation?.limit ?? requestLimitFor(route.handler),
          implementation?.automationIngress ? assertRawSignalDataSize : undefined);
      // Bound trigger writes before they join the write queue, and guard the recursive JSON decoder.
      let checkedValues: Input | undefined;
      if (implementation?.uploads) {
        checkedValues = route.input.parse(rawValues!);
        if (implementation.uploads(checkedValues as Record<string, unknown>) !== (multipart?.uploads.length ?? 0))
          throw new Problem(PROBLEM_CODE.invalidInput, 'Supply exactly one multipart file per file part', undefined,
            { reason: { kind: 'request_parameters_invalid' } });
      }
      if (implementation?.automationIngress) {
        if (rawValues && typeof rawValues === 'object' && 'data' in rawValues) assertSignalDepth(rawValues.data);
        checkedValues = route.input.parse(rawValues!);
        const caller = pinned!;
        const input = checkedValues as Record<string, unknown>;
        readControl(db => {
          authorizeWriteCommand(db, caller, implementation, input, { root, db, caller, cwd });
        });
        automationIngress.take(implementation.automationIngress(input));
      }
      let prepared: Partial<Context> | undefined, preparationFault: { error: unknown } | undefined;
      if (implementation?.prepareWrite) {
        const opId = requireOperationId(c.req.header('x-alpacawork-op-id'));
        checkedValues ??= route.input.parse(rawValues!);
        const values = checkedValues as Record<string, unknown>, caller = pinned!;
        const { actor } = readControl(db => {
          screenRunning(db, caller);
          return authorizeWriteCommand(db, caller, implementation, values, { root, db, caller, cwd });
        });
        // Self-journaled commands compare their prepared input with their own receipt.
        if (implementation.journaled || !operationRecorded(receiptIdOf(caller, opId))) {
          try {
            prepared = await lifecycle.run(async () => {
              if (caller.kind === 'coordinator' && caller.source === 'screen' && typeof values.sourceRequest === 'string') {
                await refreshInputEvidence(caller.runId, { sourceRequest: values.sourceRequest });
                readControl(db => screenRunning(db, caller));
              }
              return implementation.prepareWrite!(root, values, { ...context, actor, cwd, uploads: multipart?.uploads, caller: () => caller,
                opId: receiptIdOf(caller, opId), cliTransport: c.req.header('x-alpacawork-client') === 'cli' });
            });
          } catch (error) { preparationFault = { error }; }
        }
      }
      // One admission owns the complete write or referenced-reply read, including imported evidence and refusal records.
      const execute = async () => {
        const refusing: { request?: string; task?: string } = {};
        try {
          if (pinned?.kind === 'coordinator' && pinned.source === 'screen') {
            const source = rawValues && typeof rawValues === 'object' ? (rawValues as Record<string, unknown>).sourceRequest : undefined;
            readControl(db => {
              refusing.request = messageForRun(db, pinned.runId);
              refusing.task = rawTarget(db, rawValues);
            });
            await refreshInputEvidence(pinned.runId, {
              ...(typeof source === 'string' ? { sourceRequest: source } : {}),
              ...implementation?.inputEvidence?.(key => c.req.query(key)),
            });
            readControl(db => {
              if (typeof source === 'string' && deliveredMessages(db, pinned.runId).includes(source)) refusing.request = source;
            });
          }
          const values = checkedValues ?? (route.method === 'GET' ? route.input.parseQuery(c.req.queries()) : route.input.parse(rawValues!));
          const requestContext = { ...context, ...prepared, uploads: multipart?.uploads, caller: () => callerOf(c.req.raw), cwd,
            desktopPushToken: c.req.header(DESKTOP_PUSH_HEADER),
            hookOrigin: publicHost === undefined ? commandOrigin(c.req.raw) : `https://${publicHost}`,
            cliTransport: c.req.header('x-alpacawork-client') === 'cli',
            readFrame: context.readFrame,
            readLive: async () => {
              await context.readFrame!();
              return new Response(projection.index(), { headers: jsonHeaders });
            },
            readOperation, opId: c.req.header('x-alpacawork-op-id'),
            local: fromThisPc(c.req.raw), signal: c.req.raw.signal,
            grantFileWrite: (task: string) => fileOptions.authorizeWrite(c.req.raw, task),
            fileChanged: attachmentChanged };
          if (runs) {
            const caller = callerOf(c.req.raw);
            const { actor } = readControl(db =>
              authorizeWriteCommand(db, caller, implementation!, values as Record<string, unknown>, { root, db, caller, cwd }));
            const output = await route.handler(values as never, { ...requestContext, actor } as never);
            return c.json(links(output), 200, jsonHeaders);
          }
          if (writes) {
            const opId = requireOperationId(c.req.header('x-alpacawork-op-id'));
            const operation = spec.id;
            // Identified once before the write begins, where a Run's session may still be imported (resolveCaller).
            const caller = callerOf(c.req.raw);
            if (implementation?.journaled) {
              // It keeps its own operation record, so it is authorized on a read of the control database.
              const { actor } = readControl(db => {
                screenRunning(db, caller);
                const message = operation === 'config/set' ? recordMessage(db, caller, undefined) : undefined;
                return authorizeWriteCommand(db, caller, implementation, values as Record<string, unknown>, { root, db, caller, cwd }, { message });
              });
              if (preparationFault) throw preparationFault.error;
              const saved = await route.handler(values as never, { ...requestContext, actor, opId } as never);
              return c.json(links(saved), 200, jsonHeaders);
            }
            const control = new ControlStore(root);
            try {
              const identity = { operation, input: values,
                ...(multipart?.uploads.length && { uploads: multipart.uploads.map(bytes => createHash('sha256').update(bytes).digest('hex')) }),
                runId: claim.run?.runId ?? null,
                ...(caller.kind === 'program' ? { programAttempt: caller.attemptId } : {}) };
              const fingerprint = createHash('sha256').update(implementation?.automationIngress
                ? canonicalTriggerJson(identity as AutomationSignalData) : JSON.stringify(identity)).digest('hex');
              const authorizeWrite = () => {
                const db = control.connection;
                const current = identifyIn(root, db, claim);
                screenRunning(db, current);
                const sourceRequest = values && typeof values === 'object' && 'sourceRequest' in values
                  ? values.sourceRequest as string | undefined : undefined;
                const message = recordMessage(db, current, sourceRequest);
                const decision = authorizeWriteCommand(db, current, implementation!, values as Record<string, unknown>,
                  { root, db, caller: current, cwd }, { withQuote: true, message });
                return { current, actor: decision.actor };
              };
              const receiptId = receiptIdOf(caller, opId);
              let authorized: ReturnType<typeof authorizeWrite> | undefined;
              const afterCommit: (() => void)[] = [];
              // Signal authority follows the current caller and task even when a request replays a saved receipt.
              const receipt = await control.writeOperationAsync({ opId: receiptId, operation, fingerprint }, async () => {
                const { current, actor } = authorized ?? authorizeWrite();
                // An in-flight retry must still replay a receipt committed while its preparation was running.
                if (preparationFault) throw preparationFault.error;
                try {
                  const message = actor?.kind === 'main' ? actor.message : undefined;
                  const recordSetting: Context['recordSetting'] = message ? change =>
                    recordSettingChange(control.connection, message, { kind: 'setting', ...change }) : undefined;
                  const body = await route.handler(values as never,
                    { ...requestContext, caller: () => current, actor, opId: receiptId, recordSetting,
                      afterCommit: (effect: () => void) => afterCommit.push(effect) } as never);
                  return { status: 200, body };
                } catch (error) {
                  if (error instanceof CommittedRefusal) {
                    return { status: failure(error).status, body: errorBody(error) };
                  }
                  throw error;
                }
              }, implementation?.automationIngress || caller.kind === 'program' || isModelWrite(operation) ? () => {
                authorized = authorizeWrite();
              } : undefined);
              // The Owner applies the same success contract to fresh and immutable replayed receipts.
              stopDelivery.completeOperation(opId);
              for (const effect of afterCommit) effect();
              // Not every change it records moves a task, which would tell the screens by itself.
              if (receipt.status < 400) publishChanges();
              const body = receipt.status < 400 && isModelWrite(operation)
                ? readControl(db => modelWriteReceipt(db, authorized!.current, receipt.body)) : receipt.body;
              return c.json(receipt.status >= 400 ? body : links(body), receipt.status as ContentfulStatusCode, jsonHeaders);
            } finally { control.close(); }
          }
          const result = await route.handler(values as never, requestContext as never);
          return result instanceof Response ? result : c.json(links(result), 200, jsonHeaders);
        } catch (error) {
          // The mutation transaction has rolled back. Preserve the actual failure, including unknown/check snapshots.
          if (refusing.request !== undefined && refusing.task !== undefined) {
            try {
              const audit = new ControlStore(root);
              try { audit.write(db => refuse(db, refusing.request!, refusing.task!, failure(error))); }
              finally { audit.close(); }
            } catch (cause) { console.warn('A refused coordinator write was not recorded for its Request', cause); }
          }
          throw error;
        }
      };
      try {
        if (runs || lifecycleEntry || implementation?.journaled && spec?.id.startsWith('automation/')) return await lifecycle.run(execute);
        return await (writes || !spec && route.method === 'POST' || implementation?.inputEvidence ? orderedWrite(execute) : execute());
      } finally { await prepared?.releasePassed?.(); }
    });
  }
  commandRoutes.forEach(route => {
    const spec = serverCommands.get(`${route.method} /api${route.path}`);
    if (!spec) throw new Error(`Missing command registration for ${route.method} ${route.path}`);
    register(route, spec);
  });
  screenRoutes.forEach(route => register(route));
  const RUNTIME: Action = { name: 'runtime' };
  api.post('/api/runtime/quiesce', async c => {
    authorizeRead(callerOf(c.req.raw), RUNTIME);
    return c.json(await lifecycle.quiesce(), 200, jsonHeaders);
  });
  api.post('/api/runtime/reserve-update', async c => {
    authorizeRead(callerOf(c.req.raw), RUNTIME);
    if (!updates || migrationVerifying || lifecycle.state !== 'accepting') return c.json({ kind: 'deferred' }, 200, jsonHeaders);
    const raw = await body(c.req.raw, 1024);
    const input = z.object({ opId: z.uuid() }).strict().safeParse(raw);
    if (!input.success) throw new Problem(PROBLEM_CODE.invalidInput, 'Expected an update operation ID', undefined,
      { reason: { kind: 'request_parameters_invalid' } });
    const result = await orderedWrite(() => {
      readPersonalSettings();
      const store = runStore();
      return updates!.reserve(input.data.opId, () => ({ ...inspectExecution(store), sequence: updateRunSequence(store.connection) }));
    });
    return c.json(result, 200, jsonHeaders);
  });
  context.checkForUpdates = async () => await updates?.check() !== 'unanswered';
  context.reconcileUpdates = () => updates?.reconcile();
  api.get('/api/runtime/preflight', c => {
    authorizeRead(callerOf(c.req.raw), RUNTIME);
    return c.json(inspectExecution(runStore()), 200, jsonHeaders);
  });
  api.post('/api/migration/open', async c => {
    readControl(db => authorize(db, callerOf(c.req.raw), SCREEN, { task: null, quote: null }));
    const opened = await orderedWrite(() => {
      const result = commitMigrationOpen(root);
      migrationVerifying = false;
      if (!closeServerWriter) closeServerWriter = openServerWriter(root);
      activateWritableServices();
      republish('migration-verify');
      return result;
    });
    return c.json(opened, 200, jsonHeaders);
  });
  api.get('/api/runtime/readiness', async c => {
    authorizeRead(callerOf(c.req.raw), RUNTIME);
    // Invalid settings must not commit a release switch. Keep serve available for diagnostics and repair.
    let configReadable = !(await readServerSettings(root)).error;
    try { readVoiceSettings(root); } catch { configReadable = false; }
    const execution = inspectExecution(runStore());
    return c.json({ state: lifecycle.state, configReadable, generation, webBuild: web.build, migrationVerify: migrationVerifying,
      newRunLaunches: !migrationVerifying && lifecycle.state === 'accepting' && releaseAdmission(root) === 'accepting' ? 'enabled' : 'paused',
      ...execution, pending: execution.contractUsers.length }, configReadable ? 200 : 503, jsonHeaders);
  });
  api.get('/api/runtime/diagnostics', c => {
    authorizeRead(callerOf(c.req.raw), RUNTIME);
    return c.json(runStore().connection.prepare('SELECT run_no,attempt_id,diagnostic FROM run_attempts WHERE diagnostic IS NOT NULL').all(), 200, jsonHeaders);
  });
  api.notFound((c) => {
    const problem = new Problem(PROBLEM_CODE.notFound, 'Unknown endpoint', undefined, { reason: { kind: 'unknown_endpoint' } });
    return c.json(errorBody(problem), problem.status as ContentfulStatusCode, jsonHeaders);
  });
  api.onError((error, c) =>
    c.json(errorBody(error), failure(error).status as ContentfulStatusCode, jsonHeaders),
  );
  const handleApi = getRequestListener(api.fetch, { overrideGlobalObjects: false });
  // Node enforces requestTimeout/headersTimeout only when it sweeps its connections, and
  // it sweeps every 30s by default -- so a stalled connection was held six times longer
  // than the 5s those timeouts declare. Sweeping every second bounds the overrun to one
  // sweep. The sweep only looks at connections whose request has not finished arriving,
  // so an /api/events subscriber is left alone however long it stays open.
  // The client/proxy owns idle connection expiry. Node's keep-alive deadline can race a proxy
  // reusing that connection and reset a POST before admission. Header/body deadlines below still
  // bound incomplete requests; server.close() closes idle connections when serve ends.
  const performanceReceiver = createPerformanceReceiver?.(root);
  const server = createServer({ connectionsCheckingInterval: 1000, keepAliveTimeout: 0 }, async (req, res) => {
    const floor = changes.log.latest;
    try {
      const address = server.address();
      // A closing serve has ended its streams and beats no more: a screen subscribing again on a connection it still
      // holds retries this until the next serve answers. Once it stops listening it has no address, which is no
      // other host either; other requests are served until then.
      if (closing && (!address || req.url?.split('?')[0] === '/api/events'))
        throw new Problem(PROBLEM_CODE.unavailable, 'Server is closing', undefined, { reason: { kind: 'server_closing' } });
      const boundPort = typeof address === 'object' && address ? address.port : 0;
      const host = req.headers.host;
      // Loopback names reach this listener directly over http; the public name only
      // through tailscale serve, which terminates TLS and passes Host through unchanged.
      const local = [boundPort, readThread?.port].some(bound => host === `127.0.0.1:${bound}` || host === `localhost:${bound}`);
      if (!local && !(publicHost !== undefined && host === publicHost))
        throw new Problem(PROBLEM_CODE.forbidden, 'Host is not this local service', undefined, { reason: { kind: 'host_not_local_service' } });
      const origin = `${local ? 'http' : 'https'}://${host}`;
      const url = new URL(req.url ?? '/', origin);
      // The installed app's share target (manifest.webmanifest) is answered by its Service Worker. A share that reaches
      // here (no worker in control yet) opens the screen instead of an error page; what was shared is not kept. The
      // share comes from another app, so it is let through before the origin check: it changes nothing.
      if (url.pathname === '/share' && req.method === 'POST') {
        req.resume();
        res.writeHead(303, { Location: '/' });
        res.end();
        return;
      }
      if (req.headers.origin !== undefined && req.headers.origin !== origin)
        throw new Problem(PROBLEM_CODE.forbidden, 'Cross-origin request rejected', undefined, { reason: { kind: 'cross_origin_request_rejected' } });
      if (isHookIngressPath(url.pathname)) {
        if (migrationVerifying) {
          throw new Problem(PROBLEM_CODE.conflict, 'Workspace is in migration verification mode; writes are disabled until opened', undefined,
            { reason: { kind: 'migration_verifying' } });
        }
        await handleHook(req, res, url.pathname, {
          root, read: readControl, ingress: automationIngress, generation: () => restoreId(root),
          admit: () => {
            lifecycle.admit();
            if (releaseAdmission(root) !== 'accepting')
              throw new Problem(PROBLEM_CODE.unavailable, 'Release maintenance is incomplete', undefined,
                { reason: { kind: 'release_maintenance_incomplete' } });
          },
          write: work => orderedWrite(() => {
            const control = new ControlStore(root);
            try { return control.write(work); }
            finally { control.close(); }
          }),
        });
        return;
      }
      if (performanceReceiver?.handle(req, res, origin)) return;
      if (url.pathname === '/api/identity' && req.method === 'GET') {
        send(res, 200, { generation, root });
        return;
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/welcome')) {
        // A new workspace opens on its setup until it is finished; every other opens on the page. The answer is the
        // person's own and changes when they finish, so the redirect is never kept by a cache.
        let pathname: string;
        try { const state = firstRun.get().state; pathname = state && !state.finishedAt ? '/welcome' : '/'; }
        catch (error) {
          // An unreadable record is said where it is read: on the setup, which says it and offers to read it again.
          if (!(error instanceof Problem && error.reason?.kind === 'cannot_read_repair_file_before_editing')) throw error;
          pathname = '/welcome';
        }
        if (url.pathname !== pathname) {
          res.writeHead(302, { Location: pathname + url.search, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        // Choose the first screen language on navigation, before the page reads the settings.
        const language = req.headers['accept-language'];
        if (!migrationVerifying && language && lifecycle.state === 'accepting' && releaseAdmission(root) === 'accepting') {
          try {
            const revision = await lifecycle.run(() => personSettings.initializeLanguage(language));
            if (revision) context.personChanged?.('settings', revision);
          } catch { /* An unreadable settings file is reported by the settings read. */ }
        }
        // Both addresses are the one packaged page; any other address has no page of its own.
        if (web.serve('/', req.headers, res)) return;
        throw new Problem(PROBLEM_CODE.unavailable, 'Build the browser application with pnpm build', undefined,
          { reason: { kind: 'build_browser_application_with_pnpm_build' } });
      }
      if (req.method === 'GET' && web.serve(url.pathname, req.headers, res)) return;
      if (url.pathname === '/api/events' && req.method === 'GET') {
        const cursor = req.headers['last-event-id'];
        if (cursor !== undefined && (typeof cursor !== 'string' || !/^[-\w]+:[0-9]+$/.test(cursor)))
          throw new Problem(PROBLEM_CODE.invalidInput, 'Invalid Last-Event-ID', undefined, { reason: { kind: 'invalid_last_event_id' } });
        authorizeRead(identify(root, claimOf(toHeaders(req.headers))), SCREEN);
        const subscriber = subscribe(res, /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')), web.build,
          req.headers[MODEL_LIST_UPDATES_HEADER] === '1');
        // The client may leave during the initial scan. Register cleanup before
        // awaiting it, or that response can enter streams after its close event.
        const token = desktopPushTokenSchema.safeParse(req.headers[DESKTOP_PUSH_HEADER.toLowerCase()]).data;
        const openedAt = z.coerce.number().int().positive().safeParse(req.headers[DESKTOP_PUSH_OPENED_AT_HEADER.toLowerCase()]).data;
        const connection: DesktopPushConnection | undefined = token && openedAt !== undefined ? {
          openedAt,
          send: payload => publish(subscriber, DESKTOP_PUSH_EVENT, JSON.stringify(payload)),
        } : undefined;
        res.once('close', () => {
          streams.delete(subscriber);
          if (token && connection) {
            const feeds = desktopStreams.get(token);
            feeds?.delete(connection);
            if (feeds?.size === 0) desktopStreams.delete(token);
          }
        });
        queuedReads++;
        try { await projection.read(floor, readAbort.signal); }
        finally { queuedReads--; }
        if (res.destroyed) return;
        subscriber.open();
        streams.add(subscriber);
        if (!publish(subscriber, 'index', projection.index(), `${projection.current!.generation}:${projection.rev}`)) return;
        if (subscriber.modelListUpdates && modelListsChanged && !publish(subscriber, MODEL_LISTS_CHANGED_EVENT, modelListProfiles())) return;
        if (token && connection) {
          // During a rejected switch the original window keeps receiving notices.
          const feeds = desktopStreams.get(token) ?? new Set();
          feeds.add(connection);
          desktopStreams.set(token, feeds);
        }
        return;
      }
      // Hono answers HEAD with the GET route; this service never registered HEAD, so keep it 404.
      if (req.method === 'HEAD') throw new Problem(PROBLEM_CODE.notFound, 'Unknown endpoint', undefined, { reason: { kind: 'unknown_endpoint' } });
      // Keep ordinary incomplete bodies at five seconds while uploads can use the longer server request deadline.
      const commandFiles = /^multipart\/form-data;/i.test(req.headers['content-type'] ?? '')
        && serverCommands.get(`${req.method} ${url.pathname}`)?.implementation.uploads;
      if (!commandFiles && url.pathname !== '/api/voice/transcriptions' && !url.pathname.match(/^\/api\/(?:tasks\/[^/]+|coordinator)\/attachments$/) && !(req.method === 'PUT' && url.pathname.match(/^\/api\/tasks\/[^/]+\/file$/)) && !req.complete) {
        const deadline = setTimeout(() => {
          if (!req.complete && !res.headersSent) {
            res.writeHead(408, { Connection: 'close' });
            res.end();
          }
        }, 5000);
        req.once('close', () => clearTimeout(deadline));
        res.once('close', () => clearTimeout(deadline));
      }
      const reading = req.method === 'GET' && ['/api/task/view', '/api/task/files', '/api/task/history', '/api/task/turn-index', '/api/task/turns', '/api/task/run-stats', '/api/task/checklist', '/api/task/checklist/timeline', '/api/commands/analysis/turns', '/api/task/search',
        '/api/task/finished', '/api/task/shelved', '/api/workspace/live'].includes(url.pathname);
      if (reading) {
        queuedReads++;
        let released = false;
        const release = () => { if (!released) { released = true; queuedReads--; } };
        res.once('finish', release); res.once('close', release);
      }
      await arrival.run({ floor }, () => handleApi(req, res));
    } catch (error) {
      if (!res.headersSent) send(res, failure(error).status, errorBody(error));
      else res.end();
    }
  });
  // The default 50 MiB attachment takes about 25 minutes at 0.3 Mbit/s on a slow tailnet link; keep the
  // short header deadline separately. limits.attachment_mib above the default needs a faster link.
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 5000;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closing: Promise<void> | undefined;
  let stopTelemetry:(()=>Promise<void>)|undefined;
  let stopDesktopRemoved: (() => void) | undefined;
  // The address everyone uses: its thread answers reads and passes everything else to `server`, on a port of its own.
  let readThread: ReadThread | undefined;
  let starting = true;
  let modelRefreshTimer: ReturnType<typeof setInterval> | undefined;
  function refreshModels() {
    void refreshConfiguredModelLists(root, context.agentInspection).catch(error => console.error('Cannot refresh agent model lists', error));
  }
  let startupRecoveryDone = false;
  let writableServicesStarted = false;
  let serverBaseUrl = '';
  function runStartupRecovery() {
    if (startupRecoveryDone) return;
    startupRecoveryDone = true;
    restoreControlWal(root);
    // Publish persisted stop intent before listening, routing or new launch.
    publishWorkspaceIdentity(runStore());
    if (startupRunsReadable) {
      importLocalStops(runStore());
      abortOrphanedAutomationRuns(runStore());
      stopDelivery.gate();
      new RunEventImporter(runStore()).pass();
    }
    bundleNowWrite(root, settleRecoveredFolderWrites);
  }
  function activateWritableServices() {
    if (writableServicesStarted) return;
    writableServicesStarted = true;
    runStartupRecovery();
    if (options.scheduleModelRefresh !== false) {
      refreshModels();
      modelRefreshTimer = setInterval(refreshModels, 86_400_000);
    }
    updates = monitorUpdates(root, {
      accepting: () => lifecycle.state === 'accepting',
      awayIn: () => presence.updateAwayIn(settingsReadable ? latestSettings : null),
      ordered: orderedWrite,
      report: error => console.error('Update needs attention', error),
    });
    stopTelemetry = monitorTelemetry(telemetry);
    stopDesktopRemoved = monitorDesktopRemoved(desktopRemoved);
    context.bundleRuntime = new BundleRuntime(root, serverBaseUrl, ordered, {
      prepareHttp: options.prepareAutomationHttp,
      timing: options.automationTiming,
      changed: attachmentChanged,
      saveSettings: choices => context.saveSettings!(choices, null),
      passWords: words => passRecordWords(root, passEngine, words),
    });
    const requestProblem = requestWordsProblem(root), recordProblem = recordWordsProblem(root);
    passEngine = new PassEngine(root, context.bundleRuntime, ordered, { sentBackEnough, landing: replyLanding(root),
      problem: (db, pass, value) => (pass.event.kind === 'reply' ? replyProblem
        : typeof value === 'string' ? requestProblem : recordProblem)(db, pass, value) });
    context.passEngine = passEngine;
    passEngine.start();
    context.bundleRuntime.start();
    automationEngine = new BundleEngine(root, work => orderedWrite(() => {
      lifecycle.admit();
      return work();
    }), () => context.bundleRuntime?.kick());
    automationEngine.start(changes.log);
    host.start();
    stopAnalysisTally = startTallyJob(root, tallySince, changes.log, (batch, written) => {
      analysis.updateTallies(batch.map(({ id, tally }) => [id, tally]));
      for (const id of written) newTallies.add(id);
      if (written.length) changes.log.append(written.map(id => ({ kind: 'tally', id })));
      if (lifecycle.state !== 'accepting') return;
      void retryBusy(() => orderedWrite(() => {
        const control = new ControlStore(root);
        try { control.write(db => saveRunSkills(db, batch, tallySince)); }
        finally { control.close(); }
        automationEngine?.tallied();
      }), settleAbort.signal).catch(error => {
        if (lifecycle.state === 'accepting') console.error('Run skill usage could not be saved', faultReason(error));
      });
    });
    stopRunGitHistory = startRunGitImport(root, runGitSince, changes.log, orderedWrite);
    if (options.changeWatch) changeWatch = startChangeWatch({ root, home: options.changeWatch.home, changes: changes.log,
      save: async batch => {
        await retryBusy(() => orderedWrite(() => {
          const control = new ControlStore(root);
          try { control.write(db => recordFileChanges(db, batch)); } finally { control.close(); }
        }), settleAbort.signal);
        publishChanges(true);
      } });
    stopAnalysisWarm = warmAnalysisWhenIdle(analysis, () => lifecycle.state === 'accepting' && !queuedWrites && !queuedReads);
  }
  function close(): Promise<void> {
    return (closing ??= (async () => {
      let drainFault: unknown;
      // It records what it finds until writes stop being taken.
      await changeWatch?.close();
      if (!starting) try { await lifecycle.quiesce(); } catch (error) { drainFault = error; }
      try {
      await stopTelemetry?.();
      stopAnalysisWarm?.();
      await stopAnalysisTally?.();
      await stopRunGitHistory?.();
      analysis.close();
      await firstRunSkills.close();
      await updates?.close();
      clearInterval(timer);
      clearInterval(modelRefreshTimer);
      stopDesktopRemoved?.();
      await Promise.all([releaseModelLists(root), releaseVercelPricing(root)]);
      await closeAutomations();
      recordLoopDelay(); loopDelay?.disable();
      releaseExecutionDemand();
      await readThread?.stop();
      await watcher.close();
      for (const subscriber of streams) subscriber.end();
      host.close();
      const deadline = setTimeout(() => settleAbort.abort(new Error('Server is closing')), 10_000);
      try {
        await performanceReceiver?.close();
        if (server.listening) await new Promise<void>((done) => server.close(() => done()));
        // Only now: a connection it passes on may still be carrying the answer to a write that committed.
        await readThread?.close();
        await settling;
      } finally { clearTimeout(deadline); }
      // A background read can fail while a caller is closing its fixture root.
      // Closing still owns every open handle and must finish cleanup.
      const released = await Promise.allSettled([projection.close(), routing.close(), push.close()]);
      runs?.close();
      const rejected = released.find(result => result.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;
      } finally {
        try { closeServerWriter?.(); } finally { closeServerWriter = undefined; }
        releaseRecords();
        releaseAutomationListReplay(); changes.close();
        releaseWriter();
      }
      if (drainFault) throw drainFault;
    })().catch(error => { closing = undefined; throw error; }));
  }
  try {
    startupCleanup.length = 0; // close() now owns every allocated serving resource.
    if (!migrationVerifying) runStartupRecovery();
    // The first index includes registration's repair demand. A failed attempt proceeds with the existing poll path.
    await watcher.initialized;
    await projection.start();
    await new Promise<void>((done, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        done();
      });
    });
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('No listener address');
    readThread = await startReadThread({ root, port, publicHost: publicHost ?? null, backendPort: address.port, answers: walRestored });
    const base = `http://127.0.0.1:${readThread.port}`;
    serverBaseUrl = base;
    const publicUrl = publicHost === undefined ? null : `https://${publicHost}/`;
    const connection = connectionFile(root, base, publicUrl, generation);
    if (!migrationVerifying) activateWritableServices();
    let lastPeriodicSettle = 0, lastHeartbeat = Date.now(), lastCheck = 0, lastAudit = Date.now();
    let auditing: Promise<void> | undefined;
    loopDelay?.enable();
    timer = setInterval(() => {
      const now = Date.now();
      if (lifecycle.state !== 'accepting') return;
      projection.checkCalendar(now);
      if (!migrationVerifying) {
      const settleDue = now - lastPeriodicSettle >= 30_000;
      const executionDue = executionPrompt || !settling && (new RunEventImporter(runStore()).hasPublishedTail() ||
        hasDueAutomationRun(runStore(), now) || hasDueResume(runStore(), now));
      if (!settling && (settleDue || executionDue)) {
        executionPrompt = false;
        settling = lifecycle.run(async () => {
          await ordered(async () => {
            const started = performance.now(), revision = runReviews.revision;
            const { skipped } = await settle(runStore(), operation => retryBusy(operation, settleAbort.signal), () => lifecycle.state === 'accepting', runReviews);
            const next = skipped.length ? `Skipped queued runs: ${skipped.map(item => `${item.run} (${item.reason})`).join(', ')}.` : undefined;
            if (next !== settleError || revision !== runReviews.revision) { settleError = next; republish(); }
            if (settleDue) {
              lastPeriodicSettle = Date.now();
              coordinator.sweepAttachments(lastPeriodicSettle);
              projection.pruneRecordChanges();
            }
            timing?.({ step: 'settle', settleMs: performance.now() - started });
          });
        }).catch(error => {
          if (!settleAbort.signal.aborted) { console.error('Run reconciliation failed', error); settleError = failure(error).message; republish(); }
        }).finally(() => { settling = undefined; });
      }
      void routing.pass().catch(error => console.error('Routing reader failed', error));
      queuePushObservation();
      if (!auditing && now - lastAudit >= projection.auditInterval) {
        lastAudit = now;
        auditing = lifecycle.run(() => projection.audit(16)).catch(error => console.error('Projection audit failed', error))
          .finally(() => {
            auditing = undefined;
            if (lifecycle.state === 'accepting') {
              void lifecycle.run(() => ordered(async () => { projection.pruneRecordChanges(); }))
                .catch(error => console.error('Record changes prune failed', error));
            }
          });
      }
      if (now - lastCheck >= 10_000) {
        lastCheck = now;
        recordLoopDelay();
      }
      const currentPresence = presence.status(latestSettings, now);
      const shown = projection.current;
      publishPresence(currentPresence);
      if (settingsReadable && shown && !shown.records.environment().errors.length)
        void lifecycle.run(async () => {
          const { state } = await noticeState.get();
          const language = uiLocaleOrDefault(latestSettings.language);
          if (automationPushDirty) {
            automationPushDirty = false;
            try { await push.observeAutomations(readControl(db => automationNotices(db, language)), now); }
            catch (error) { automationPushDirty = true; throw error; }
          }
          await push.tick(now, currentPresence, state, language);
          pushNoticesError = false;
        }).catch(error => {
          if (!pushNoticesError) console.error('Push notice state could not be read', error);
          pushNoticesError = true;
        });
      }
      const beat = now - lastHeartbeat >= INDEX_HEARTBEAT_MS;
      if (beat) lastHeartbeat = now;
      for (const subscriber of streams) {
        if (subscriber.destroyed()) streams.delete(subscriber);
        else if (beat) subscriber.write(': collector heartbeat (not agent liveness)\n\n');
      }
    }, POLL_INTERVAL_MS);
    starting = false;
    return {
      server,
      context,
      /** The screen's index (every active project); undefined until its first read. */
      feed: () => projection.current ? projection : undefined,
      url: base + '/',
      publicUrl: publicUrl ?? undefined,
      connection,
      generation,
      /** A trusted in-process file writer uses the same publication path as the file routes. */
      filesChanged: attachmentChanged,
      /** A trusted in-process writer committed records it does not name: every reader of the changes reads all again. */
      recordsChanged: () => { changes.log.appendUnknown(); },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
  } catch (error) {
    await Promise.allSettled(startupCleanup.reverse().map(async release => { await release(); }));
    releaseRecords(); releaseAutomationListReplay(); changes.close(); releaseWriter(); throw error;
  }
}
