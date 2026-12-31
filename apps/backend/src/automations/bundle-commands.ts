import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { validateChangeReason } from '../control/change-history-record.js';
import type { DatabaseSync } from 'node:sqlite';
import type { CommandInput } from '@alpacawork/contract/commands';
import type { Action, Caller } from '@alpacawork/contract/command-access';
import { runNumber } from '@alpacawork/contract/run';
import { automationDeclarations, automationExamples } from '@alpacawork/contract/automation-program-assets';
import { AUTOMATION_AI_CALL_OPERATIONS, automationEventSchema, automationOnEvent, automationRunsBefore, automationTrialExpiredDetailSchema, automationTriggers,
  type AutomationConfig } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ControlStore, controlChanges, touch, type ChangeLog } from '@alpacawork/db';
import { authorize } from '../control/authorize.js';
import { sourceMessage } from '../coordinator/messages.js';
import type { Context, ServerCommand, WriteReading } from '../entries.js';
import { restoreId } from '../release/journal.js';
import { assertFolderSnapshot, folderSnapshotSchema } from './bundle-folder.js';
import { AlpacaworkError } from './bundle-ipc.js';
import { bundleCalendar } from './bundle-calendar.js';
import { bundleLatestResults, bundleRunResults, describeWork } from './bundle-run-results.js';
import { bundleEventCandidates, bundleEventChoice, bundleTrialCandidateDetail, bundleTrialCandidates } from './bundle-events.js';
import {
  AUTOMATION_AI_CALL_OPERATIONS_SQL, AUTOMATION_DESTINATION_OPERATIONS, AUTOMATION_DESTINATION_OPERATIONS_SQL,
  bundleRunScope, sqlOperationList,
} from './bundle-run-scope.js';
import {
  bundleAdmissionView, bundleAutomationView, bundleDailyLimitReached, bundleListEntries, bundleLimit, enqueueBundleRun, runProject, bundleRunsPage, bundleRunNeighbours, bundleRunTasks, readBundleEvent, readBundleRun, type RunStarter,
} from './bundle-runs.js';
import { reachedAiLimit } from './bundle-operation-ledger.js';
import { bundleNowRead, bundleNowWrite, stopBundleRun } from './bundle-runtime.js';
import {
  automationLocalDay, bundleHookChange, bundleLifecycle, bundleMissingDestinations, bundleProject, bundleRunnableVersion,
  bundleTrialSettings, bundleVersion, bundleVersionSummaries, bundleVersionView, createBundleAutomation,
  editableBundleAutomation, latestAwaitsPerson, listBundleAutomations, prepareAutomationVersion, readBundleAutomation,
  resolveAutomationEditApproval, runnableConfig, saveBundleAutomation, scheduleTimezone,
  setBundleEditApproval, type BundleAutomation,
} from './bundle-store.js';
import { savedTimeZone } from '../receiver/person-state.js';
import { readHookUrl } from './hooks.js';
import { parseDestination, safeSigningKey } from './http-config.js';
import { verifyHttpDestination } from './http-transport.js';
import { passById } from './passes.js';
import { chooseAutomationResults, readAutomationResults } from './results.js';
import { automationTarget, receiveSignal, recordTriggerReceipt } from './signals.js';

const bodyLimit = 4 * 1024 * 1024;
type AutomationCommands = Extract<import('@alpacawork/contract/commands').CommandName, `automation/${string}`>;
function caller(context: Context): Caller {
  if (!context.caller) throw new Error('Automation command must identify its caller');
  return context.caller();
}
function actor(context: Context) {
  if (!context.actor) throw new Error('Automation command must authorize its actor');
  return context.actor;
}
function starter(context: Context): RunStarter {
  const by = caller(context);
  switch (by.kind) {
    case 'human': return { kind: 'user' };
    case 'coordinator': return { kind: 'coordinator', ...by.source === 'screen' && { runId: by.runId } };
    case 'run': return { kind: 'ai', runId: by.runId };
    default: throw new Error('An automation cannot start another automation');
  }
}
function runtime(context: Context) {
  if (!context.bundleRuntime) throw new Problem(PROBLEM_CODE.unavailable, 'Automation runtime is not available', undefined,
    { reason: { kind: 'automation_runtime_unavailable' } });
  return context.bundleRuntime;
}
/** Decides an act on one automation by its project ({@link automationTarget}). */
const onAutomation = <Name extends Action['name']>(name: Name) => (input: { automation: string }, { db, caller }: WriteReading) =>
  ({ action: { name }, task: automationTarget(db, readBundleAutomation(db, input.automation).project, caller, name) });
const includeSource = (context: Context) => caller(context).kind === 'human';
const view = (db: DatabaseSync, root: string, a: BundleAutomation, context: Context, scope: string | null = null) =>
  ({ automation: bundleAutomationView(db, root, a, new Date(), includeSource(context), scope) });

function trialAutomation(db: DatabaseSync, context: Context, id: string, version: string) {
  const { readScope } = authorize(db, caller(context), { name: 'automation.preview' }, { task: null, quote: null });
  const automation = readBundleAutomation(db, id, readScope);
  if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation project does not exist', undefined,
    { reason: { kind: 'automation_does_not_exist' } });
  if (automation.latest !== version) throw new Problem(PROBLEM_CODE.conflict, 'Automation version changed', undefined,
    { reason: { kind: 'automation_changed' } });
  const project = automation.project ?? readScope;
  if (project !== null) bundleProject(db, project);
  return { automation, project, canReadCount: bundleRunScope(readScope).workspaceTotals(automation.project) };
}

function bundleTriggerWrite<T>(root: string, id: string, context: Context,
  run: (db: DatabaseSync, automation: BundleAutomation, now: Date, opId: string) => T): T {
  const opId = context.opId;
  if (!opId) throw new Error('Automation trigger must have an operation ID');
  return bundleNowWrite(root, db => {
    const automation = readBundleAutomation(db, id);
    recordTriggerReceipt(db, automation, opId);
    return run(db, automation, new Date(), opId);
  });
}

function messageFor(db: DatabaseSync, context: Context, request: string | undefined) {
  const source = caller(context);
  if (source.kind !== 'coordinator' || source.source !== 'screen') {
    if (request !== undefined) throw new Problem(PROBLEM_CODE.invalidInput, 'Only the screen coordinator can use a source Request');
    return undefined;
  }
  return sourceMessage(db, source.runId, request);
}

/** The chat belongs to no project, so a project's automation that only takes its words would never run. */
function assertChatIsWorkspaceWide(config: AutomationConfig, project: string | null): void {
  const only = (names: unknown) => names !== undefined && [names].flat().every(name => name === 'coordinator');
  if (project !== null && automationTriggers(config.on).some(({ where }) => where && ('to' in where && only(where.to) || 'role' in where && only(where.role))))
    throw new Problem(PROBLEM_CODE.invalidInput, "The coordinator's chat belongs to no project; create this automation without a project",
      undefined, { reason: { kind: 'automation_chat_needs_workspace' } });
}

function saved(root: string, input: CommandInput<'automation/new'> | CommandInput<'automation/save'>, context: Context) {
  const opId = context.opId;
  if (!opId) throw new Error('Automation save must have an operation ID');
  const by = actor(context);
  const isNew = 'name' in input;
  const operation = isNew ? 'automation/new' : 'automation/save';
  const fingerprint = createHash('sha256').update(JSON.stringify([input, by])).digest('hex');
  const control = new ControlStore(root);
  try {
    return control.writeOperation({ opId, operation, fingerprint }, db => {
      const now = new Date(), at = now.toISOString();
      const reason = validateChangeReason(caller(context), input.reason);
      const bundle = prepareAutomationVersion(root, input.files, now);
      assertChatIsWorkspaceWide(bundle.config, isNew ? input.under ?? null : readBundleAutomation(db, input.automation).project);
      const message = messageFor(db, context, input.sourceRequest);
      const source = message ? { message, scheduleTimezone: scheduleTimezone(root, bundle.config) } : undefined;
      const { automation } = isNew
        ? createBundleAutomation(db, input.under ?? null, input.name, bundle, by, at, reason, source)
        : saveBundleAutomation(db, root, editableBundleAutomation(db, input.automation, input.expectedHash), bundle, by, now,
          reason, source);
      const include = includeSource(context);
      return { status: 200, body: { automation: bundleAutomationView(db, root, automation, now, include),
        saved: bundleVersionView(db, root, automation, bundle.digest, now, include) } };
    }).body;
  } finally { control.close(); }
}

function destinationList(db: DatabaseSync, root: string, project: string) {
  const p = bundleProject(db, project);
  const views = db.prepare(`SELECT d.name,d.host,d.version,s.version AS secret_version,s.restore_id FROM automation_destinations d
    LEFT JOIN automation_destination_secrets s USING(project_task_id,name) WHERE d.project_task_id=? ORDER BY d.name`).all(p);
  const uses = db.prepare(`SELECT DISTINCT a.external_id AS id,a.name FROM automations a
    JOIN automation_versions v ON v.automation_id=a.id AND v.digest IN (a.latest_digest,a.live_digest)
    WHERE a.project_task_id=? AND a.deleted=0 AND EXISTS(SELECT 1 FROM json_each(v.config,'$.uses.destinations') WHERE value=?)
    ORDER BY a.number`);
  const generation = restoreId(root);
  return { destinations: views.map(row => ({ name: String(row.name), host: String(row.host),
    ready: row.version === row.secret_version && row.restore_id === generation,
    usedBy: uses.all(p, String(row.name)).map(item => ({ id: String(item.id), name: String(item.name) })) })) };
}

function destinationUrl(db: DatabaseSync, input: CommandInput<'automation/destination/set'>, context: Context) {
  if (input.url !== undefined) return parseDestination(input.url);
  const source = caller(context);
  if (source.kind !== 'coordinator' || source.source !== 'screen') throw new Error('Destination source must be authorized');
  const id = sourceMessage(db, source.runId, input.sourceRequest!);
  const body = db.prepare('SELECT body FROM requests WHERE id=?').get(id!)?.body;
  const addresses = String(body ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => /^https:\/\/\S+$/i.test(line));
  if (addresses.length !== 1 || addresses[0]!.length > 8192)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use a message with one HTTPS destination on its own line');
  return parseDestination(addresses[0]!);
}

function destinationHeader(input: string | undefined) {
  if (input === undefined) return null;
  const colon = input.indexOf(':');
  const name = input.slice(0, colon).trim(), value = input.slice(colon + 1).trim();
  try {
    if (colon < 1 || !value || /^(?:host|content-length|transfer-encoding|connection|upgrade|te|trailer|content-type|expect|proxy-.*|webhook-.*)$/i.test(name))
      throw new Error('Use an authentication header');
    validateHeaderName(name); validateHeaderValue(name, value);
  } catch {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use an authentication header such as Authorization: value', undefined,
      { reason: { kind: 'automation_auth_header_invalid' } });
  }
  return { name, value };
}

function automationRead(root: string, context: Context, act: 'automation.get' | 'automation.run.get' | 'automation.pull' | 'automation.versions',
  id: string, work: (db: DatabaseSync, a: BundleAutomation, scope: string | null) => unknown) {
  return bundleNowRead(root, db => {
    const { readScope } = authorize(db, caller(context), { name: act }, { task: null, quote: null });
    return work(db, readBundleAutomation(db, id, readScope), readScope);
  });
}

// Cursors cannot cross a journal restart. Refresh time-based counters at least once a minute on an active list.
const listGenerations = new WeakMap<ChangeLog, string>();
const LIST_SNAPSHOT_MS = 60_000;

function listCheckpoint(log: ChangeLog, cursor: string | undefined, now: Date) {
  let generation = listGenerations.get(log);
  if (!generation) {
    generation = randomUUID();
    listGenerations.set(log, generation);
  }
  const [previous, sequence, full] = cursor?.split(':') ?? [];
  const timestamp = Number(full), at = now.getTime();
  const range = previous === generation && timestamp <= at && at - timestamp < LIST_SNAPSHOT_MS
    ? log.readSince(Number(sequence)) : null;
  const ids = range?.kind === 'changes'
    ? [...new Set(range.batches.flatMap(batch => batch.keys.filter(key => key.kind === 'automation').map(key => key.id)))]
    : undefined;
  return { ids, cursor: `${generation}:${log.latest}:${ids === undefined ? at : timestamp}` };
}

export function operateProblem(error: unknown): never {
  if (!(error instanceof AlpacaworkError)) throw error;
  const code = error.code === 'invalid' ? PROBLEM_CODE.invalidInput
    : error.code === 'not_found' ? PROBLEM_CODE.notFound
    : error.code === 'forbidden' ? PROBLEM_CODE.forbidden
    : error.code === 'conflict' ? PROBLEM_CODE.conflict
    : error.code === 'limit' ? PROBLEM_CODE.automaticLimit
    : error.code === 'unknown_result' ? PROBLEM_CODE.unavailable
    : PROBLEM_CODE.runsUnavailable;
  throw new Problem(code, error.message, {
    code: error.code,
    operation: error.operation,
    ...(error.detail !== null ? { detail: error.detail } : {}),
  }, { reason: { kind: 'automation_preview_outdated' } });
}

export const bundleCommands = {
  'automation/operate': {
    act: () => ({ action: { name: 'automation.operate' }, task: null }), journaled: true, limit: 512 * 1024,
    run: async (_root, input, context) => {
      const source = caller(context);
      if (source.kind !== 'program') throw new Problem(PROBLEM_CODE.forbidden, 'This operation requires an automation credential');
      try {
        return await runtime(context).operate(source, context.opId!, input.operation, input.input, input.timeoutMs);
      } catch (error) {
        operateProblem(error);
      }
    },
  },
  'automation/types': {
    run: () => ({ declarations: automationDeclarations, examples: automationExamples }),
  },
  'automation/new': {
    act: (input, { db, caller }) => ({ action: { name: 'automation.new' }, task: automationTarget(db, input.under ?? null, caller, 'automation.new') }), journaled: true, limit: bodyLimit, run: saved,
  },
  'automation/save': {
    act: onAutomation('automation.save'), journaled: true, limit: bodyLimit, run: saved,
  },
  'automation/get': {
    run: (root, input, context) => automationRead(root, context, 'automation.get', input.automation, (db, a, scope) => view(db, root, a, context, scope)),
  },
  'automation/pull': {
    run: (root, input, context) => automationRead(root, context, 'automation.pull', input.automation, (db, a) => {
      const version = bundleVersion(db, a.uuid, input.version ?? a.latest);
      return { digest: version.digest, files: version.files, declarations: automationDeclarations };
    }),
  },
  'automation/versions': {
    run: (root, input, context) => automationRead(root, context, 'automation.versions', input.automation,
      (db, a) => ({ versions: bundleVersionSummaries(db, a.uuid) })),
  },
  'automation/list': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.list' }, { task: null, quote: null });
      const project = readScope ?? input.under ?? null;
      const fits = !readScope || !input.under || readScope === input.under;
      const now = new Date();
      const log = project === null ? controlChanges(root) : undefined;
      const checkpoint = log && listCheckpoint(log, input.cursor, now);
      const ids = checkpoint?.ids;
      const automations = fits && ids?.length !== 0 ? listBundleAutomations(db, project, ids) : [];
      const entries = bundleListEntries(db, root, automations, now, readScope);
      const timezone = savedTimeZone(root);
      const aiLimit = reachedAiLimit(db, now, timezone);
      if (checkpoint && ids !== undefined) {
        const found = new Set(entries.map(entry => entry.id));
        return { automations: entries, aiLimit, cursor: checkpoint.cursor, removed: ids.filter(id => !found.has(id)) };
      }
      const read = bundleRunScope(readScope);
      const today = fits ? db.prepare(`SELECT count(*) FILTER(WHERE o.name IN (${AUTOMATION_AI_CALL_OPERATIONS_SQL}) AND o.call_id IS NOT NULL AND o.trial=0) AS ai,
        count(*) FILTER(WHERE o.name IN (${AUTOMATION_DESTINATION_OPERATIONS_SQL}) AND o.preview_id IS NULL AND o.trial=0 AND o.outcome='done') AS outside
        FROM automation_operations o
        WHERE o.workspace_day=? AND o.name IN (${sqlOperationList([...AUTOMATION_AI_CALL_OPERATIONS, ...AUTOMATION_DESTINATION_OPERATIONS])})
        ${readScope !== null ? 'AND ' + read.operation('o')
          : project !== null ? 'AND (o.project_task_id=(SELECT id FROM tasks WHERE external_id=?) OR o.project_task_id IS NULL)' : ''}`)
        .get(read.params, automationLocalDay(timezone, now), ...(readScope === null && project !== null ? [project] : [])) : undefined;
      const counts = {
        enabled: entries.filter(v => v.enabled).length,
        draft: entries.filter(v => !v.everEnabled && !v.disabledReason).length,
        stopped: entries.filter(v => !v.enabled && (v.everEnabled || v.disabledReason)).length,
      };
      return { automations: entries, aiLimit, counts, today: { aiCalls: Number(today?.ai ?? 0), outside: Number(today?.outside ?? 0) },
        ...(checkpoint && { cursor: checkpoint.cursor }) };
    }),
  },
  'automation/calendar': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.calendar' }, { task: null, quote: null });
      const automation = input.automation === undefined ? undefined : readBundleAutomation(db, input.automation, readScope);
      return bundleCalendar(db, root, { ...input, automation, timezone: input.timezone ?? savedTimeZone(root), scope: readScope, now: new Date() });
    }),
  },
  'automation/run/list': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.run.list' }, { task: null, quote: null });
      const automation = input.automation === undefined ? undefined : readBundleAutomation(db, input.automation, readScope);
      return bundleRunsPage(db, { automation, task: input.task, scope: readScope, limit: input.limit ?? 50, before: input.before, cursor: input.cursor,
        under: input.under, taskTree: input.taskTree });
    }),
  },
  'automation/run/latest': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.run.list' }, { task: null, quote: null });
      return { results: bundleLatestResults(db, { ...input, scope: readScope }) };
    }),
  },
  'automation/run/results': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.run.list' }, { task: null, quote: null });
      const { automation, ids, timezone = savedTimeZone(root), show = 'all', days = 7, ...of } = input;
      return bundleRunResults(db, { ...of, automation: automation === undefined ? undefined : readBundleAutomation(db, automation, readScope),
        ids: ids?.split(','), scope: readScope, timezone, now: new Date(), show, days });
    }),
  },
  'automation/run/get': {
    run: (root, input, context) => automationRead(root, context, 'automation.run.get', input.automation, (db, a, scope) =>
      ({ run: readBundleRun(db, a, input.number, scope), tasks: bundleRunTasks(db, a, input.number, scope),
        ...bundleRunNeighbours(db, a, input.number, scope), event: readBundleEvent(db, { uuid: a.uuid, number: input.number }) })),
  },
  'automation/run/work': {
    run: (root, input, context) => automationRead(root, context, 'automation.run.get', input.automation, (db, a, scope) =>
      ({ tasks: describeWork(db, bundleRunTasks(db, a, input.number, scope).map(task => task.id)) })),
  },
  'automation/trial-candidates': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { automation, project, canReadCount } = trialAutomation(db, context, input.automation, input.version);
      const { config, directEffects } = bundleTrialSettings(db, root, automation.uuid, automation.latest);
      const now = new Date();
      return { ...bundleTrialCandidates(db, root, config, project, automation, now), trial: {
        directEffects, ...(canReadCount && { dailyLimit: bundleDailyLimitReached(db, automation.uuid, config, now) }),
      } };
    }),
  },
  'automation/trial-candidate-detail': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { automation, project } = trialAutomation(db, context, input.automation, input.version);
      return bundleTrialCandidateDetail(db, automation, project, new Date(), input.event);
    }),
  },
  'automation/preview': {
    act: () => ({ action: { name: 'automation.preview' }, task: null }), journaled: true, limit: bodyLimit,
    run: async (root, input, context) => {
      if (input.trial) {
        const { automation, project, choice, trial } = bundleNowRead(root, db => {
          const { automation, project, canReadCount } = trialAutomation(db, context, input.automation!, input.version!);
          const version = bundleRunnableVersion(db, root, automation.uuid, automation.latest);
          const { config, directEffects } = bundleTrialSettings(db, root, automation.uuid, automation.latest);
          const now = new Date(), scheduled = automationOnEvent(config.on).candidates === 'next';
          const trial = { directEffects, ...(scheduled && canReadCount && { dailyLimit: bundleDailyLimitReached(db, automation.uuid, config, now) }) };
          if (directEffects) return { automation, project, trial, choice: null };
          const event = bundleEventChoice(db, root, config, project, automation, input, now);
          if (!event) throw new Problem(PROBLEM_CODE.invalidInput, 'Choose an event or supply an event file', undefined,
            { reason: { kind: 'automation_event_required' } });
          return { automation, project, trial, choice: { event, version } };
        });
        if (!choice) return { trial, preview: null };
        const preview = await runtime(context).preview(project, automation, choice.version, choice.event, actor(context), 'trial', caller(context));
        bundleNowRead(root, db => {
          if (!db.prepare('SELECT 1 FROM automations WHERE id=? AND latest_digest=? AND deleted=0').get(automation.uuid, choice.version.digest))
            throw new Problem(PROBLEM_CODE.conflict, 'Automation version changed', undefined,
              { reason: { kind: 'automation_changed' } });
        });
        return { trial, preview };
      }
      const draft = input.files && prepareAutomationVersion(root, input.files);
      const prepared = draft && { ...draft, config: runnableConfig(root, draft.config) };
      const { automation, project, version, event, events } = bundleNowRead(root, db => {
        const { readScope } = authorize(db, caller(context), { name: 'automation.preview' }, { task: null, quote: null });
        const automation = input.automation ? readBundleAutomation(db, input.automation, readScope) : null;
        const project = (automation ? automation.project : input.under) ?? readScope;
        if (readScope !== null && project !== null && readScope !== project || automation?.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation project does not exist', undefined,
          { reason: { kind: 'automation_does_not_exist' } });
        if (project !== null) bundleProject(db, project);
        const version = prepared || bundleRunnableVersion(db, root, automation!.uuid, automation!.latest);
        const now = new Date();
        const byClock = automationOnEvent(version.config.on).candidates === 'next';
        const events = bundleEventCandidates(db, root, version.config, project, automation, now);
        const event = input.event === undefined && input.syntheticEvent === undefined && byClock && events.length
          ? events[0]! : bundleEventChoice(db, root, version.config, project, automation, input, now);
        return { automation, project, version, event, events };
      });
      const preview = event ? await runtime(context).preview(project, automation, version, event, actor(context), input.run ? 'run' : 'condition', caller(context)) : null;
      return { events, preview };
    },
  },
  'automation/try': {
    act: onAutomation('automation.try'), limit: bodyLimit,
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now) => {
      if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation was deleted', undefined,
        { reason: { kind: 'automation_does_not_exist' } });
      const version = bundleRunnableVersion(db, root, automation.uuid, automation.latest);
      // Its report would hand the person's conversation to the caller before a person approved the version.
      if (version.config.uses?.coordinator && caller(context).kind !== 'human' && latestAwaitsPerson(db, automation))
        throw new Problem(PROBLEM_CODE.forbidden, "Only a person tests a new version that reads the coordinator's conversation: its edit approval is manual");
      const missingDestinations = bundleMissingDestinations(db, root, automation.projectUuid, version.config.uses?.destinations ?? []);
      if (missingDestinations.length)
        throw new Problem(PROBLEM_CODE.invalidInput, 'The destination is not configured', undefined, { reason: { kind: 'automation_destination_missing', names: missingDestinations } });
      const selected = db.prepare(`SELECT event,json_extract(result,'$.outcome.state') AS state,json_extract(result,'$.condition.run') AS should_run,
        json_extract(result,'$.folderSnapshot') AS folder_snapshot
        FROM automation_previews WHERE automation_id=? AND digest=? AND at>=?
        AND json_extract(result,'$.hash')=?`).get(automation.uuid, automation.latest, new Date(now.getTime() - 7 * 86_400_000).toISOString(), input.previewHash);
      if (!selected) throw new Problem(PROBLEM_CODE.conflict, 'Preview changed; run the preview again',
        automationTrialExpiredDetailSchema.parse({ kind: 'automation_preview_expired' }),
        { reason: { kind: 'automation_preview_outdated' } });
      if (selected.state !== 'done' || selected.should_run === 0) throw new Problem(PROBLEM_CODE.conflict, 'Choose an event that passed its preview', undefined,
        { reason: { kind: 'automation_event_required' } });
      const stored = automationEventSchema.parse(JSON.parse(String(selected.event)));
      const event = input.event !== undefined || input.syntheticEvent !== undefined
        ? bundleEventChoice(db, root, version.config, automation.project, automation, input, now) : stored;
      if (!event || !isDeepStrictEqual(event, stored)) throw new Problem(PROBLEM_CODE.conflict, 'Event changed; run the preview again', undefined,
        { reason: { kind: 'automation_preview_outdated' } });
      if (db.prepare("SELECT 1 FROM automation_runs WHERE automation_id=? AND mode='trial' AND state IN ('waiting','running')").get(automation.uuid))
        throw new Problem(PROBLEM_CODE.conflict, 'An automation trial is already running', undefined,
          { reason: { kind: 'automation_trial_running' } });
      const snapshot = selected.folder_snapshot === null ? null : folderSnapshotSchema.parse(JSON.parse(String(selected.folder_snapshot)));
      if (snapshot) {
        const projectUuid = runProject(db, automation, event);
        const project = projectUuid === null ? null : db.prepare('SELECT external_id FROM tasks WHERE id=?').get(projectUuid);
        try { assertFolderSnapshot(db, root, automation.id, project ? String(project.external_id) : null, automation.project, snapshot); }
        catch (error) {
          if (!(error instanceof Problem) || error.code !== PROBLEM_CODE.conflict) throw error;
          throw new Problem(PROBLEM_CODE.conflict, error.message, automationTrialExpiredDetailSchema.parse({ kind: 'automation_preview_expired' }),
            { reason: { kind: 'automation_preview_outdated' } });
        }
      }
      const admitted = enqueueBundleRun(db, root, automation, automation.latest, event, 'trial', now, null, snapshot, starter(context));
      return input.receipt === 'start' ? { number: admitted.number }
        : { automation: { id: automation.id, project: automation.project }, run: bundleAdmissionView(db, automation, admitted) };
    }),
  },
  'automation/run/now': {
    act: onAutomation('automation.run.now'), limit: bodyLimit,
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now) => {
      if (!automation.live || automation.deleted) throw new Problem(PROBLEM_CODE.conflict, 'Enable the automation before running it', undefined,
        { reason: { kind: 'automation_not_enabled' } });
      const version = bundleRunnableVersion(db, root, automation.uuid, automation.live);
      if (automationRunsBefore(version.config.on)) throw new Problem(PROBLEM_CODE.invalidInput, 'This automation runs when a value passes; test it with a preview instead',
        undefined, { reason: { kind: 'automation_runs_on_values' } });
      const event = bundleEventChoice(db, root, version.config, automation.project, automation, input, now);
      if (!event) throw new Problem(PROBLEM_CODE.invalidInput, 'Choose an event or supply an event file', undefined,
        { reason: { kind: 'automation_event_required' } });
      const admitted = enqueueBundleRun(db, root, automation, version.digest, event, 'live', now, bundleLimit(db, automation, version.config, now), null, starter(context));
      return { automation: { id: automation.id, project: automation.project }, run: bundleAdmissionView(db, automation, admitted) };
    }),
  },
  'automation/run/stop': {
    act: () => ({ action: { name: 'automation.run.stop' }, task: null }),
    run: (root, input) => bundleNowWrite(root, db => {
      const automation = readBundleAutomation(db, input.automation);
      const settled = stopBundleRun(db, root, automation, input.number, input.expectedRunVersion, new Date());
      const run = readBundleRun(db, automation, settled?.number ?? input.number);
      return { automation: { id: automation.id, project: automation.project }, run };
    }),
  },
  'automation/enable': {
    act: onAutomation('automation.enable'),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'enabled' },
      validateChangeReason(caller(context), input.reason), actor(context), new Date()), context)),
  },
  'automation/approval/set': {
    act: () => ({ action: { name: 'automation.approval.set' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => {
      const now = new Date(), at = now.toISOString();
      const reason = validateChangeReason(caller(context), input.reason);
      const updated = setBundleEditApproval(db, editableBundleAutomation(db, input.automation, input.expectedHash),
        input.approval === 'inherit' ? null : input.approval, reason, actor(context), at);
      return {
        project: updated.project,
        editApproval: resolveAutomationEditApproval(db, updated),
        automation: bundleAutomationView(db, root, updated, now, includeSource(context)),
      };
    }),
  },
  'automation/result/set': {
    act: () => ({ action: { name: 'automation.result.set' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => {
      const automation = readBundleAutomation(db, input.automation);
      chooseAutomationResults(db, automation, input.choice);
      return view(db, root, automation, context);
    }),
  },
  'automation/pass/get': {
    run: (root, input, context) => bundleNowRead(root, db => {
      authorize(db, caller(context), { name: 'automation.pass' }, { task: null, quote: null });
      const pass = passById(db, input.pass);
      if (!pass) throw new Problem(PROBLEM_CODE.notFound, 'These words are no longer kept', undefined, { reason: { kind: 'automation_pass_expired' } });
      return { written: pass.event.value, arrived: pass.value };
    }),
  },
  'automation/pass/as-written': {
    act: () => ({ action: { name: 'automation.pass' }, task: null }),
    run: (_root, input, context) => ({ asWritten: context.passEngine?.passAsWritten(input.pass) ?? false }),
  },
  'automation/result/read': {
    act: () => ({ action: { name: 'automation.result.read' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => {
      const automation = readBundleAutomation(db, input.automation);
      readAutomationResults(db, automation, input.number);
      return view(db, root, automation, context);
    }),
  },
  'automation/disable': {
    act: onAutomation('automation.disable'),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      readBundleAutomation(db, input.automation), { kind: 'disabled' }, validateChangeReason(caller(context), input.reason), actor(context), new Date()), context)),
  },
  'automation/restore': {
    act: () => ({ action: { name: 'automation.restore' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'restored', digest: input.version },
      validateChangeReason(caller(context), input.reason), actor(context), new Date()), context)),
  },
  'automation/rename': {
    act: () => ({ action: { name: 'automation.rename' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'renamed', name: input.name },
      validateChangeReason(caller(context), input.reason), actor(context), new Date()), context)),
  },
  'automation/delete': {
    act: () => ({ action: { name: 'automation.delete' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => {
      const { id } = bundleLifecycle(db, root, editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'deleted' },
        validateChangeReason(caller(context), input.reason), actor(context), new Date());
      return { automation: { id } };
    }),
  },
  'automation/hook/get': {
    run: (root, input, context) => bundleNowRead(root, db => {
      authorize(db, caller(context), { name: 'automation.hook.get' }, { task: null, quote: null });
      if (!context.hookOrigin) throw new Error('HTTP hook requires an origin');
      return { url: readHookUrl(db, input.automation, context.hookOrigin, restoreId(root)) };
    }),
  },
  'automation/hook/new': hook('create'),
  'automation/hook/rotate': hook('rotate'),
  'automation/hook/delete': hook('delete'),
  'automation/destination/set': {
    act: input => ({ action: { name: input.sourceRequest !== undefined ? 'automation.destination.set.from_request' : 'automation.destination.set' }, task: null }),
    prepareWrite: async (root, input, context) => {
      const url = bundleNowRead(root, db => destinationUrl(db, input, context));
      const header = destinationHeader(input.header);
      const signingKey = safeSigningKey(input.signingKey);
      const failure = await (context.verifyAutomationHttp ?? verifyHttpDestination)(url);
      if (failure) throw new Problem(PROBLEM_CODE.invalidInput, 'Could not verify the HTTPS destination', undefined, { reason: { kind: failure } });
      return { bundleDestination: { url, signingKey, header } };
    },
    run: (root, input, context) => bundleNowWrite(root, db => {
      const destination = context.bundleDestination;
      if (!destination) throw new Error('Verify the destination first');
      const project = bundleProject(db, input.under);
      const version = Number(db.prepare(`INSERT INTO automation_destinations(project_task_id,name,host,version) VALUES (?,?,?,1)
        ON CONFLICT(project_task_id,name) DO UPDATE SET host=excluded.host,version=version+1 RETURNING version`)
        .get(project, input.name, destination.url.hostname)!.version);
      db.prepare(`INSERT INTO automation_destination_secrets(project_task_id,name,version,restore_id,url,header,signing_key)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_task_id,name) DO UPDATE SET version=excluded.version,restore_id=excluded.restore_id,
        url=excluded.url,header=excluded.header,signing_key=excluded.signing_key`)
        .run(project, input.name, version, restoreId(root), destination.url.href, destination.header ? JSON.stringify(destination.header) : null, destination.signingKey);
      for (const a of listBundleAutomations(db, input.under)) touch(db, { kind: 'automation', id: a.id });
      return destinationList(db, root, input.under);
    }),
  },
  'automation/destination/list': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.destination.list' }, { task: input.under, quote: null });
      if (readScope && readScope !== input.under) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist');
      return destinationList(db, root, input.under);
    }),
  },
  'automation/signal': {
    automationIngress: ({ automation }) => automation,
    act: onAutomation('automation.signal'),
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now, opId) =>
      receiveSignal(db, root, automation, input, caller(context), opId, now)),
    limit: bodyLimit,
  },
  'automation/input': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const source = caller(context);
      const { readScope } = authorize(db, source, { name: 'automation.input' }, { task: input.task, quote: null });
      const select = `SELECT i.data, json_extract(r.author, '$.automationId') AS automation_id,
          json_extract(r.author, '$.runNumber') AS run_number
        FROM automation_task_inputs i JOIN requests r ON r.id=i.request_id
        WHERE i.task_id=?`;
      const ownRequest = input.request === undefined && source.kind === 'run' && source.taskId === input.task
        ? db.prepare('SELECT request_id FROM runs WHERE id=? AND task_id=?').get(runNumber(source.runId), input.task)?.request_id
        : undefined;
      const request = input.request ?? ownRequest;
      let row = request == null ? undefined : db.prepare(`${select} AND i.request_id=?`).get(input.task, request);
      if (!row && input.request === undefined) {
        const matches = db.prepare(`${select} LIMIT 2`).all(input.task);
        if (matches.length > 1)
          throw new Problem(PROBLEM_CODE.invalidInput, 'This task has more than one automation input. Specify --request.', undefined,
            { reason: { kind: 'automation_input_ambiguous' } });
        row = matches[0];
      }
      if (!row) throw new Problem(PROBLEM_CODE.notFound, 'No automation input found', undefined,
        { reason: { kind: 'automation_input_does_not_exist' } });
      const automation = typeof row.automation_id === 'string' ? readBundleAutomation(db, row.automation_id, readScope).id : null;
      return {
        automation,
        run: automation !== null && row.run_number !== null ? Number(row.run_number) : null,
        data: row.data === null ? null : JSON.parse(String(row.data)),
      };
    }),
  },
} satisfies { [N in AutomationCommands]: ServerCommand<CommandInput<N>> };

const HOOK_ACTION = {
  create: 'automation.hook.new',
  rotate: 'automation.hook.rotate',
  delete: 'automation.hook.delete',
} as const;

function hook(operation: 'create' | 'rotate' | 'delete'): ServerCommand<CommandInput<'automation/hook/new'>> {
  return {
    act: () => ({ action: { name: HOOK_ACTION[operation] }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleHookChange(db,
      editableBundleAutomation(db, input.automation, input.expectedHash), operation, randomBytes(32).toString('base64url'),
      actor(context), new Date().toISOString()), context)),
  };
}
