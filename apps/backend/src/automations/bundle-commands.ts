import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { CommandInput } from '@alpacawork/contract/commands';
import type { Caller } from '@alpacawork/contract/command-access';
import { splitAutomationInputNote } from '@alpacawork/contract/automation';
import { automationDeclarations, automationExamples } from '@alpacawork/contract/automation-program-assets';
import { AUTOMATION_AI_CALL_OPERATIONS, automationEventSchema, automationEvents, automationTrialExpiredDetailSchema, type AutomationProgramView } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ControlStore, controlChanges, touch, type ChangeLog } from '@alpacawork/db';
import { taskOrigin } from '@alpacawork/raw/task-log-schema';
import { authorize } from '../control/authorize.js';
import { readTask } from '../control/task-store.js';
import { sourceMessage } from '../coordinator/messages.js';
import type { Context, ServerCommand } from '../entries.js';
import { restoreId } from '../release/journal.js';
import { assertFolderSnapshot, folderSnapshotSchema } from './bundle-folder.js';
import { AlpacaworkError } from './bundle-ipc.js';
import { bundleCalendar } from './bundle-calendar.js';
import { bundleEventCandidates, bundleEventChoice, bundleTrialCandidateDetail, bundleTrialCandidates } from './bundle-events.js';
import { AUTOMATION_AI_CALL_OPERATIONS_SQL, bundleRunScope, sqlOperationList } from './bundle-run-scope.js';
import {
  bundleAdmissionView, bundleAutomationView, bundleDailyLimitReached, bundleListEntries, bundleLimit, bundleRunRow, enqueueBundleRun, runProject, bundleRunsPage, readBundleEvent, readBundleRun,
} from './bundle-runs.js';
import { bundleNowRead, bundleNowWrite, stopBundleRun } from './bundle-runtime.js';
import {
  bundleDestinationReadiness, bundleHookChange, bundleLifecycle, bundleProject, bundleRunnableVersion, bundleTrialSettings,
  bundleVersion, bundleVersionSummaries, bundleVersionView, createBundleAutomation,
  editableBundleAutomation, listBundleAutomations, prepareAutomationVersion, readBundleAutomation, saveBundleAutomation,
  type BundleAutomation,
} from './bundle-store.js';
import { readHookUrl } from './hooks.js';
import { parseDestination, safeSigningKey } from './http-config.js';
import { verifyHttpDestination } from './http-transport.js';
import { receiveSignal, recordTriggerReceipt, signalTarget } from './signals.js';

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
function runtime(context: Context) {
  if (!context.bundleRuntime) throw new Problem(PROBLEM_CODE.unavailable, 'Automation runtime is not available');
  return context.bundleRuntime;
}
function reviewed(context: Context) {
  if (!context.bundleReviews) throw new Problem(PROBLEM_CODE.unavailable, 'Automation reviews are not available');
  return context.bundleReviews;
}
const includeSource = (context: Context) => caller(context).kind === 'human';
const view = (db: DatabaseSync, root: string, a: BundleAutomation, context: Context, scope: string | null = null) =>
  ({ automation: bundleAutomationView(db, root, a, new Date(), includeSource(context), scope) });

function trialAutomation(db: DatabaseSync, context: Context, id: string, version: string) {
  const { readScope } = authorize(db, caller(context), { name: 'automation.preview' }, { task: null, quote: null });
  const automation = readBundleAutomation(db, id, readScope);
  if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation project does not exist');
  if (automation.latest !== version) throw new Problem(PROBLEM_CODE.conflict, 'Automation version changed');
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

function messageFor(db: DatabaseSync, context: Context, request: string | undefined, expected: string) {
  const source = caller(context);
  if (source.kind !== 'coordinator' || source.source !== 'screen') {
    if (request !== undefined) throw new Problem(PROBLEM_CODE.invalidInput, 'Only the screen coordinator can use a source Request');
    return undefined;
  }
  const id = sourceMessage(db, source.runId, request);
  if (!id) return undefined;
  const record = db.prepare(`SELECT json_extract(record,'$.message.automation') AS badge FROM runs
    WHERE request_id=? AND attempt=0 AND task_id IS NULL`).get(id);
  const badge = record?.badge;
  return { id, badge: typeof badge !== 'string' ? 'no_badge' as const : badge === expected ? 'match' as const : 'mismatch' as const };
}

async function saved(root: string, input: CommandInput<'automation/new'> | CommandInput<'automation/save'>, context: Context) {
  const opId = context.opId;
  if (!opId) throw new Error('Automation save must have an operation ID');
  const by = actor(context);
  const isNew = 'name' in input;
  const operation = isNew ? 'automation/new' : 'automation/save';
  const fingerprint = createHash('sha256').update(JSON.stringify([input, by])).digest('hex');
  const request = bundleNowWrite(root, db => {
    const previous = db.prepare(`SELECT r.*,a.external_id FROM automation_save_requests r JOIN automations a
      ON a.id=r.automation_id WHERE r.op_id=?`).get(opId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Operation ID belongs to a different save');
      return { automation: readBundleAutomation(db, String(previous.external_id)), digest: String(previous.digest) };
    }
    if (db.prepare('SELECT 1 FROM cli_operations WHERE op_id=? UNION ALL SELECT 1 FROM file_operations WHERE op_id=?').get(opId, opId))
      throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Operation ID belongs to a different save');
    const bundle = prepareAutomationVersion(root, input.files), at = new Date().toISOString();
    const result = isNew
      ? createBundleAutomation(db, input.under ?? null, input.name, bundle, by, at, messageFor(db, context, input.sourceRequest, 'new'))
      : saveBundleAutomation(db, editableBundleAutomation(db, input.automation, input.expectedHash), bundle, by, at,
        messageFor(db, context, input.sourceRequest, input.automation));
    db.prepare('INSERT INTO automation_save_requests VALUES (?,?,?,?)').run(opId, fingerprint, result.automation.uuid, bundle.digest);
    return { ...result, digest: bundle.digest };
  });
  await reviewed(context).ensure(request.automation, request.digest);
  const control = new ControlStore(root);
  try {
    return control.writeOperation({ opId, operation, fingerprint }, db => {
      const automation = readBundleAutomation(db, request.automation.id), now = new Date();
      const include = includeSource(context);
      return { status: 200, body: { automation: bundleAutomationView(db, root, automation, now, include),
        saved: bundleVersionView(db, root, automation, request.digest, now, include) } };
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
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use an authentication header such as Authorization: value');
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
  });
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
    act: () => ({ action: { name: 'automation.new' }, task: null }), journaled: true, limit: bodyLimit, run: saved,
  },
  'automation/save': {
    act: () => ({ action: { name: 'automation.save' }, task: null }), journaled: true, limit: bodyLimit, run: saved,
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
      const entries = bundleListEntries(db, automations, now, readScope);
      if (checkpoint && ids !== undefined) {
        const found = new Set(entries.map(entry => entry.id));
        return { automations: entries, cursor: checkpoint.cursor, removed: ids.filter(id => !found.has(id)) };
      }
      const read = bundleRunScope(readScope);
      const day = new Intl.DateTimeFormat('en-CA').format(now);
      const today = fits ? db.prepare(`SELECT count(*) FILTER(WHERE o.name IN (${AUTOMATION_AI_CALL_OPERATIONS_SQL}) AND o.call_id IS NOT NULL AND o.trial=0) AS ai,
        count(*) FILTER(WHERE o.name IN ('destinations.get','destinations.send') AND o.preview_id IS NULL AND o.trial=0 AND o.outcome='done') AS outside
        FROM automation_operations o
        WHERE o.workspace_day=? AND o.name IN (${sqlOperationList([...AUTOMATION_AI_CALL_OPERATIONS, 'destinations.get', 'destinations.send'])})
        ${readScope !== null ? 'AND ' + read.operation('o')
          : project !== null ? 'AND (o.project_task_id=(SELECT id FROM tasks WHERE external_id=?) OR o.project_task_id IS NULL)' : ''}`)
        .get(read.params, day, ...(readScope === null && project !== null ? [project] : [])) : undefined;
      const counts = {
        enabled: entries.filter(v => v.enabled).length,
        draft: entries.filter(v => !v.everEnabled && !v.disabledReason).length,
        stopped: entries.filter(v => !v.enabled && (v.everEnabled || v.disabledReason)).length,
      };
      return { automations: entries, counts, today: { aiCalls: Number(today?.ai ?? 0), outside: Number(today?.outside ?? 0) },
        ...(checkpoint && { cursor: checkpoint.cursor }) };
    }),
  },
  'automation/calendar': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.calendar' }, { task: null, quote: null });
      return bundleCalendar(db, input, readScope, new Date());
    }),
  },
  'automation/review': {
    act: () => ({ action: { name: 'automation.review' }, task: null }), journaled: true,
    run: async (root, input, context) => {
      const a = bundleNowRead(root, db => readBundleAutomation(db, input.automation));
      if (a.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation was deleted');
      return { review: await reviewed(context).ensure(a, input.version, true) };
    },
  },
  'automation/run/list': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.run.list' }, { task: null, quote: null });
      const automation = input.automation === undefined ? undefined : readBundleAutomation(db, input.automation, readScope);
      return bundleRunsPage(db, { automation, task: input.task, scope: readScope, limit: input.limit ?? 50, before: input.before, cursor: input.cursor,
        under: input.under, ids: input.ids?.split(',') });
    }),
  },
  'automation/run/get': {
    run: (root, input, context) => automationRead(root, context, 'automation.run.get', input.automation, (db, a, scope) =>
      ({ run: readBundleRun(db, a, input.number, scope), event: readBundleEvent(db, { uuid: a.uuid, number: input.number }) })),
  },
  'automation/trial-candidates': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { automation, project, canReadCount } = trialAutomation(db, context, input.automation, input.version);
      const { config, directEffects } = bundleTrialSettings(db, automation.uuid, automation.latest);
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
          const version = bundleRunnableVersion(db, automation.uuid, automation.latest);
          const { config, directEffects } = bundleTrialSettings(db, automation.uuid, automation.latest);
          const now = new Date(), scheduled = automationEvents[config.on.event].candidates === 'next';
          const trial = { directEffects, ...(scheduled && canReadCount && { dailyLimit: bundleDailyLimitReached(db, automation.uuid, config, now) }) };
          if (directEffects) return { automation, project, trial, choice: null };
          const event = bundleEventChoice(db, root, config, project, automation, input, now);
          if (!event) throw new Problem(PROBLEM_CODE.invalidInput, 'Choose an event or supply an event file');
          return { automation, project, trial, choice: { event, version } };
        });
        if (!choice) return { trial, preview: null };
        const preview = await runtime(context).preview(project, automation, choice.version, choice.event, actor(context), 'trial', caller(context));
        bundleNowRead(root, db => {
          if (!db.prepare('SELECT 1 FROM automations WHERE id=? AND latest_digest=? AND deleted=0').get(automation.uuid, choice.version.digest))
            throw new Problem(PROBLEM_CODE.conflict, 'Automation version changed');
        });
        return { trial, preview };
      }
      const prepared = input.files && prepareAutomationVersion(root, input.files);
      const { automation, project, version, event, events } = bundleNowRead(root, db => {
        const { readScope } = authorize(db, caller(context), { name: 'automation.preview' }, { task: null, quote: null });
        const automation = input.automation ? readBundleAutomation(db, input.automation, readScope) : null;
        const project = (automation ? automation.project : input.under) ?? readScope;
        if (readScope !== null && project !== null && readScope !== project || automation?.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation project does not exist');
        if (project !== null) bundleProject(db, project);
        const version = prepared || bundleRunnableVersion(db, automation!.uuid, automation!.latest);
        const now = new Date();
        const byClock = automationEvents[version.config.on.event].candidates === 'next';
        const events = bundleEventCandidates(db, root, version.config, project, automation, now);
        const event = input.event === undefined && input.syntheticEvent === undefined && byClock && events.length
          ? events[0]! : bundleEventChoice(db, root, version.config, project, automation, input, now);
        return { automation, project, version, event, events };
      });
      const preview = event ? await runtime(context).preview(project, automation, version, event, actor(context), input.run ? 'run' : 'trigger', caller(context)) : null;
      return { events, preview };
    },
  },
  'automation/try': {
    act: () => ({ action: { name: 'automation.try' }, task: null }), limit: bodyLimit,
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now) => {
      if (automation.deleted) throw new Problem(PROBLEM_CODE.notFound, 'Automation was deleted');
      const version = bundleRunnableVersion(db, automation.uuid, automation.latest);
      const destinations = version.config.uses?.destinations ?? [];
      const missingDestinations = automation.projectUuid === null ? destinations
        : bundleDestinationReadiness(db, root, automation.projectUuid, destinations).missingDestinations;
      if (missingDestinations.length)
        throw new Problem(PROBLEM_CODE.invalidInput, 'The destination is not configured', undefined, { reason: { kind: 'automation_destination_missing', names: missingDestinations } });
      const selected = db.prepare(`SELECT event,json_extract(result,'$.outcome.state') AS state,json_extract(result,'$.trigger.run') AS should_run,
        json_extract(result,'$.folderSnapshot') AS folder_snapshot
        FROM automation_previews WHERE automation_id=? AND digest=? AND at>=?
        AND json_extract(result,'$.hash')=?`).get(automation.uuid, automation.latest, new Date(now.getTime() - 7 * 86_400_000).toISOString(), input.previewHash);
      if (!selected) throw new Problem(PROBLEM_CODE.conflict, 'Preview changed; run the preview again',
        automationTrialExpiredDetailSchema.parse({ kind: 'automation_preview_expired' }));
      if (selected.state !== 'done' || selected.should_run === 0) throw new Problem(PROBLEM_CODE.conflict, 'Choose an event that passed its preview');
      const stored = automationEventSchema.parse(JSON.parse(String(selected.event)));
      const event = input.event !== undefined || input.syntheticEvent !== undefined
        ? bundleEventChoice(db, root, version.config, automation.project, automation, input, now) : stored;
      if (!event || !isDeepStrictEqual(event, stored)) throw new Problem(PROBLEM_CODE.conflict, 'Event changed; run the preview again');
      if (db.prepare("SELECT 1 FROM automation_runs WHERE automation_id=? AND mode='trial' AND state IN ('waiting','running')").get(automation.uuid))
        throw new Problem(PROBLEM_CODE.conflict, 'An automation trial is already running');
      const snapshot = selected.folder_snapshot === null ? null : folderSnapshotSchema.parse(JSON.parse(String(selected.folder_snapshot)));
      if (snapshot) {
        const projectUuid = runProject(db, automation, event);
        const project = projectUuid === null ? null : db.prepare('SELECT external_id FROM tasks WHERE id=?').get(projectUuid);
        try { assertFolderSnapshot(db, root, automation.id, project ? String(project.external_id) : null, automation.project, snapshot); }
        catch (error) {
          if (!(error instanceof Problem) || error.code !== PROBLEM_CODE.conflict) throw error;
          throw new Problem(PROBLEM_CODE.conflict, error.message, automationTrialExpiredDetailSchema.parse({ kind: 'automation_preview_expired' }));
        }
      }
      const admitted = enqueueBundleRun(db, automation, automation.latest, event, 'trial', now, null, snapshot);
      return input.receipt === 'start' ? { number: admitted.number }
        : { automation: { id: automation.id, project: automation.project }, run: bundleAdmissionView(db, automation, admitted) };
    }),
  },
  'automation/run/now': {
    act: () => ({ action: { name: 'automation.run.now' }, task: null }), limit: bodyLimit,
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now) => {
      if (!automation.live || automation.deleted) throw new Problem(PROBLEM_CODE.conflict, 'Enable the automation before running it');
      const version = bundleRunnableVersion(db, automation.uuid, automation.live);
      const event = bundleEventChoice(db, root, version.config, automation.project, automation, input, now);
      if (!event) throw new Problem(PROBLEM_CODE.invalidInput, 'Choose an event or supply an event file');
      const admitted = enqueueBundleRun(db, automation, version.digest, event, 'live', now, bundleLimit(db, automation, version.config, now));
      return { automation: { id: automation.id, project: automation.project }, run: bundleAdmissionView(db, automation, admitted) };
    }),
  },
  'automation/run/stop': {
    act: () => ({ action: { name: 'automation.run.stop' }, task: null }),
    run: (root, input) => bundleNowWrite(root, db => {
      const automation = readBundleAutomation(db, input.automation);
      const settled = stopBundleRun(db, automation, input.number, input.expectedRunVersion, new Date());
      const run = readBundleRun(db, automation, settled?.number ?? input.number);
      return { automation: { id: automation.id, project: automation.project }, run };
    }),
  },
  'automation/enable': {
    act: () => ({ action: { name: 'automation.enable' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'enabled', acknowledge: !!input.acknowledgeReview }, actor(context), new Date()), context)),
  },
  'automation/disable': {
    act: input => ({ action: { name: 'automation.disable', automation: input.automation }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      readBundleAutomation(db, input.automation), { kind: 'disabled' }, actor(context), new Date()), context)),
  },
  'automation/restore': {
    act: () => ({ action: { name: 'automation.restore' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'restored', digest: input.version }, actor(context), new Date()), context)),
  },
  'automation/rename': {
    act: () => ({ action: { name: 'automation.rename' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'renamed', name: input.name }, actor(context), new Date()), context)),
  },
  'automation/delete': {
    act: () => ({ action: { name: 'automation.delete' }, task: null }),
    run: (root, input, context) => bundleNowWrite(root, db => view(db, root, bundleLifecycle(db, root,
      editableBundleAutomation(db, input.automation, input.expectedHash), { kind: 'deleted' }, actor(context), new Date()), context)),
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
    act: (input, context) => ({ action: { name: 'automation.signal' }, task: signalTarget(context.db, input.automation, context.caller) }),
    run: (root, input, context) => bundleTriggerWrite(root, input.automation, context, (db, automation, now, opId) =>
      receiveSignal(db, automation, input, caller(context), opId, now)),
    limit: bodyLimit,
  },
  'automation/input': {
    run: (root, input, context) => bundleNowRead(root, db => {
      const { readScope } = authorize(db, caller(context), { name: 'automation.input' }, { task: input.task, quote: null });
      const origin = taskOrigin(readTask(db, input.task, 'none').meta.log);
      const row = input.request !== undefined
        ? db.prepare(`SELECT i.data, json_extract(r.author, '$.automationId') AS automation_id,
            json_extract(r.author, '$.runNumber') AS run_number FROM automation_task_inputs i
            JOIN requests r ON r.id=i.request_id
            WHERE i.task_id=? AND i.request_id=?`).get(input.task, input.request)
        : db.prepare(`SELECT i.data, json_extract(r.author, '$.automationId') AS automation_id,
            json_extract(r.author, '$.runNumber') AS run_number FROM automation_task_inputs i
            JOIN requests r ON r.id=i.request_id
            WHERE i.task_id=? ORDER BY i.saved_at DESC, i.rowid DESC LIMIT 1`).get(input.task);
      if (row) {
        const data = JSON.parse(String(row.data));
        if (typeof row.automation_id === 'string') {
          const a = readBundleAutomation(db, row.automation_id, readScope);
          const runNumber = row.run_number !== null && row.run_number !== undefined ? Number(row.run_number) : origin?.runNumber ?? null;
          return { automation: a.id, run: runNumber, data };
        }
        return { automation: null, run: null, data };
      }
      // After the 1-month purge removes automation_task_inputs, a request that carried reference data still
      // carries its own automationInputNote pointing at (taskId, requestId); return data: null instead of not_found.
      const purgedRequest: Record<string, unknown>[] = input.request !== undefined
        ? (() => {
          const single = db.prepare(`SELECT id, body, json_extract(author, '$.automationId') AS automation_id,
              json_extract(author, '$.runNumber') AS run_number FROM requests WHERE task_id=? AND id=?`)
            .get(input.task, input.request) as Record<string, unknown> | undefined;
          return single ? [single] : [];
        })()
        : db.prepare(`SELECT id, body, json_extract(author, '$.automationId') AS automation_id,
            json_extract(author, '$.runNumber') AS run_number FROM requests
            WHERE task_id=? AND body LIKE '%alpacawork automation input --task %'
            ORDER BY submitted_at DESC, rowid DESC`).all(input.task) as Record<string, unknown>[];
      const matched = purgedRequest.find(candidate => {
        const parsed = splitAutomationInputNote(String(candidate.body));
        return parsed.task === input.task && parsed.request === String(candidate.id);
      });
      if (matched) {
        if (typeof matched.automation_id === 'string') {
          const a = readBundleAutomation(db, matched.automation_id, readScope);
          const runNumber = matched.run_number !== null && matched.run_number !== undefined
            ? Number(matched.run_number) : origin?.runNumber ?? null;
          return { automation: a.id, run: runNumber, data: null };
        }
        return { automation: null, run: null, data: null };
      }
      if (!origin) throw new Problem(PROBLEM_CODE.notFound, 'This task has no automation input');
      const a = readBundleAutomation(db, origin.automationId, readScope);
      return { automation: a.id, run: origin.runNumber, data: null };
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
