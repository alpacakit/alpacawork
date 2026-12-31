import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  automationRunsBefore, automationEventReferenceSchema, automationEventRow, automationEvents, automationEventTaskId, automationProgramRunCursorSchema, automationProgramRunSchema, automationRunSummarySchema, isAutomationAiCallOperation, type AutomationListEntry, type AutomationRunSummary, type AutomationEventKind, type AutomationProgramRun, type ProgramAutomationEvent, type AutomationConfig, type AutomationProgramView, type AutomationOperationRecordCode,
} from '@alpacawork/contract/automation-program';
import { problemSchema, runNumber, type RunId } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE, redactRecord, redactSecrets } from '@alpacawork/core';
import { effectiveTaskState, type TaskBaseState } from '@alpacawork/raw';
import { addAutomationStats, touch } from '@alpacawork/db';
import { systemChangeReason } from '../control/change-history-record.js';
import { readFilePublication } from '../control/file-journal.js';
import { taskTreeIds } from '../control/task-store.js';
import { automationFolderProjects, folderSnapshotSchema, isFolderWrite, type FolderSnapshot, type FolderWrite, type FolderWriteOperation } from './bundle-folder.js';
import { operationErrorCode } from './bundle-ipc.js';
import {
  AUTOMATION_SYSTEM_REASONS, automationLocalDay, bundleEditApplication,
  bundleLifecycle, bundleMissingDestinations, bundleNeedsBeforeEnable, bundleVersion, bundleVersionView,
  listedBundleVersions, resolveAutomationEditApproval, runnableConfig, type BundleAutomation, type RunnableConfig,
} from './bundle-store.js';
import {
  AUTOMATION_AI_CALL_OPERATIONS_SQL, AUTOMATION_AI_UNAVAILABLE_OPERATIONS_SQL,
  AUTOMATION_DESTINATION_OPERATIONS_SQL, AUTOMATION_TASK_CREATE_OPERATIONS_SQL,
  AUTOMATION_TASK_WRITE_OPERATIONS_SQL, bundleRunScope, bundleTaskProject, type RunScope,
  isDestinationOperation, isTaskCreateOperation,
} from './bundle-run-scope.js';
import {
  automationRunHasActiveTaskSql,
  automationRunListTasks,
  automationRunRequestedTaskIds,
  automationRunsOnTasks,
  runListTaskState,
} from './automation-task-records.js';
import { recentMarks } from './recent-marks.js';
import { automationResults, runDelivery } from './results.js';

const WEEK_MS = 7 * 86_400_000;
const THIRTY_DAYS_MS = 30 * 86_400_000;
const STORAGE_BYTES = 200 * 1024 * 1024;
export type DbRow = Record<string, SQLOutputValue>;
export type BundleMode = 'live' | 'trial';
export type RunKey = { uuid: string; number: number };
export type BundleRefusal = { kind: string; reason: string };
const text = (value: SQLOutputValue | undefined) => typeof value === 'string' ? value : null;
const json = <T>(value: SQLOutputValue | undefined, fallback: T): T => typeof value === 'string' ? JSON.parse(value) : fallback;

function dailyRunStarts(
  db: DatabaseSync,
  uuid: string,
  timezone: string,
  now: Date,
  read: RunScope = bundleRunScope(null),
): number {
  const day = automationLocalDay(timezone, now);
  const rows = db.prepare(`SELECT r.run_started_at FROM automation_runs r
    WHERE r.automation_id=$uuid AND r.mode='live' AND r.run_started_at IS NOT NULL
      AND r.run_started_at>=$since AND ${read.owned('r')}`)
    .iterate({ ...read.params, uuid, since: new Date(now.getTime() - 25 * 60 * 60_000).toISOString() });
  let starts = 0;
  for (const row of rows) if (automationLocalDay(timezone, new Date(String(row.run_started_at))) === day) starts++;
  return starts;
}

export function bundleDailyLimitReached(db: DatabaseSync, uuid: string, config: { timezone: string; limits: Pick<AutomationConfig['limits'], 'perDay'> }, now: Date): boolean {
  return dailyRunStarts(db, uuid, config.timezone, now) >= config.limits.perDay;
}

export function bundleDailyUsage(
  db: DatabaseSync,
  uuid: string | null,
  project: string | null,
  timezone: string,
  now: Date,
  readScope: string | null = null,
) {
  const day = automationLocalDay(timezone, now);
  const read = bundleRunScope(readScope);
  const { tasksCreated, aiCalls } = db.prepare(`SELECT
    count(*) FILTER(WHERE o.name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL}) AND o.outcome='done' AND o.project_task_id IS $project) AS tasksCreated,
    count(o.call_id) FILTER(WHERE o.name IN (${AUTOMATION_AI_CALL_OPERATIONS_SQL})) AS aiCalls
    FROM automation_operations o
    WHERE o.automation_id=$uuid AND o.local_day=$day AND o.preview_id IS NULL AND o.trial=0 AND ${read.evidence('o')}`)
    .get({ ...read.params, project, uuid, day })!;
  return {
    runs: uuid === null ? 0 : dailyRunStarts(db, uuid, timezone, now, read),
    tasksCreated: Number(tasksCreated),
    aiCalls: Number(aiCalls),
  };
}

export function bundleLimit(db: DatabaseSync, automation: BundleAutomation, config: RunnableConfig, now: Date): BundleRefusal | null {
  const { limits, timezone } = config;
  const day = automationLocalDay(timezone, now);
  if (limits.until && day > limits.until) return { kind: 'automation_expired', reason: 'The last day for this automation has passed' };
  if (bundleDailyLimitReached(db, automation.uuid, config, now))
    return { kind: 'daily_limit', reason: 'The daily run limit has been reached' };
  // A value never waits its turn: every one of them goes through.
  if (automationRunsBefore(config.on) || !limits.cooldownMinutes && limits.waitForPrevious === false) return null;
  const previous = db.prepare(`SELECT number,run_started_at FROM automation_runs WHERE automation_id=? AND mode='live'
    AND run_started_at IS NOT NULL ORDER BY run_started_at DESC,number DESC LIMIT 1`).get(automation.uuid);
  if (!previous) return null;
  if (now.getTime() - Date.parse(String(previous.run_started_at)) < (limits.cooldownMinutes ?? 0) * 60_000)
    return { kind: 'cooldown', reason: 'The minimum time between runs has not elapsed' };
  if (limits.waitForPrevious === false) return null;
  const requested = [...automationRunRequestedTaskIds(db, automation.id, Number(previous.number))];
  if (!requested.length) return null;
  const placeholders = requested.map(() => '?').join(',');
  const unfinished = db.prepare(`SELECT base_state AS state FROM tasks
    WHERE external_id IN (${placeholders})
      AND lifecycle='active' AND (hold=1 OR base_state IN ('todo','doing','error'))
    ORDER BY (base_state='error') DESC LIMIT 1`).get(...requested);
  return unfinished ? unfinished.state === 'error' ? { kind: 'previous_task_failed', reason: 'A task from the previous run is still failed' }
    : { kind: 'previous_task_active', reason: 'A task from the previous run is still in progress' } : null;
}

export function touchBundleRun(db: DatabaseSync, automation: Pick<BundleAutomation, 'id'>, number: number): void {
  touch(db, { kind: 'automation', id: automation.id });
  touch(db, { kind: 'automation_run', id: JSON.stringify([automation.id, number]) });
}

/** Revoke the current attempt once, recording when the stop took effect for outcome ordering. */
export function requestBundleStop(db: DatabaseSync, automation: BundleAutomation, now: Date, number?: number): void {
  const rows = db.prepare(`UPDATE automation_runs SET phase='stopping',version=version+1,reason_kind='cancelled',
    attempt=json_set(attempt,'$.cancelledAt',?)
    WHERE automation_id=? AND phase<>'stopping' AND attempt IS NOT NULL
      AND json_type(attempt,'$.settlement') IS NULL AND (? IS NULL OR number=?) RETURNING number`).all(now.getTime(), automation.uuid, number ?? null, number ?? null);
  for (const row of rows) touchBundleRun(db, automation, Number(row.number));
}

function nextRunNumber(db: DatabaseSync, automation: BundleAutomation): number {
  return Number(db.prepare('UPDATE automations SET next_run_number=next_run_number+1 WHERE id=? RETURNING next_run_number')
    .get(automation.uuid)!.next_run_number) - 1;
}

/** Resolves a folded run number to the run that holds its history. */
export function resolveBundleRunNumber(db: DatabaseSync, automationId: string, number: number): number {
  let current = number;
  const seen = new Set<number>();
  while (!seen.has(current)) {
    seen.add(current);
    const fold = db.prepare('SELECT into_number FROM automation_run_folds WHERE automation_id=? AND number=?')
      .get(automationId, current);
    if (!fold) return current;
    current = Number(fold.into_number);
  }
  throw new Error(`Automation run fold cycle for ${automationId}`);
}

/** Who starts a run by hand. A coordinator in an outside conversation has no Run. */
export type RunStarter = { kind: 'user'; runId?: undefined } | { kind: 'coordinator'; runId?: RunId } | { kind: 'ai'; runId: RunId };

/** The starter of the run `r` as JSON: the task and role are the ones of the Run that started it. */
const runStarterSQL = `CASE r.started_by WHEN 'ai' THEN (SELECT json_object('kind','ai','runId','R'||s.id,'taskId',s.task_id,
    'role',CASE s.record ->> '$.role' WHEN 'owner' THEN 'owner' ELSE 'member' END) FROM runs s WHERE s.id=r.started_by_run_id)
  WHEN 'coordinator' THEN json_object('kind','coordinator','runId','R'||r.started_by_run_id)
  WHEN 'user' THEN json_object('kind','user') END`;

/** Whether a run carries a value on its way: what the value goes through names it. */
export const carriesValueSql = (run: string) =>
  `EXISTS(SELECT 1 FROM automation_pass_steps s WHERE s.automation_id=${run}.automation_id AND s.run_number=${run}.number)`;

/** What became of the value the run `r` was given on its way, from the record of that value. */
const runPassedSQL = `(SELECT step.outcome FROM automation_pass_steps step
    WHERE step.automation_id=r.automation_id AND step.run_number=r.number)`;
/** Everything `runFields` reads of the run `r`. */
const RUN_COLUMNS = `r.*,${runStarterSQL} AS starter,${runPassedSQL} AS passed`;

export function bundleRunRow(db: DatabaseSync, key: RunKey) {
  const number = resolveBundleRunNumber(db, key.uuid, key.number);
  return db.prepare(`SELECT ${RUN_COLUMNS},${carriesValueSql('r')} AS carries_value FROM automation_runs r WHERE r.automation_id=? AND r.number=?`).get(key.uuid, number);
}

export function readBundleEvent(db: DatabaseSync, key: RunKey): ProgramAutomationEvent | null {
  const number = resolveBundleRunNumber(db, key.uuid, key.number);
  const row = db.prepare(`SELECT r.trigger_kind,r.trigger_ref,r.at,r.last_at,r.count,d.event
    FROM automation_runs r LEFT JOIN automation_run_data d ON d.automation_id=r.automation_id AND d.run_number=r.number
    WHERE r.automation_id=? AND r.number=?`).get(key.uuid, number);
  if (!row) return null;
  const event = json<ProgramAutomationEvent | null>(row.event, null);
  if (event) {
    const { folderSnapshot: _snapshot, ...publicEvent } = event as ProgramAutomationEvent & { folderSnapshot?: FolderSnapshot };
    return publicEvent;
  }
  const coalesced = Object.values(automationEvents).find(event => event.kind === row.trigger_kind && event.coalesce);
  if (!coalesced) return null;
  const items = db.prepare('SELECT item FROM automation_signal_items WHERE automation_id=? AND run_number=? ORDER BY sequence DESC')
    .all(key.uuid, number).map(row => JSON.parse(String(row.item)));
  return items.length ? coalesced.event.parse({
    kind: coalesced.kind, ref: String(row.trigger_ref), at: String(row.last_at), manual: false, count: Number(row.count),
    firstAt: String(row.at), lastAt: String(row.last_at), items,
  }) : null;
}

export function readTrialFolderSnapshot(db: DatabaseSync, key: RunKey): FolderSnapshot | null {
  const number = resolveBundleRunNumber(db, key.uuid, key.number);
  const row = db.prepare("SELECT json_extract(event,'$.folderSnapshot') AS snapshot FROM automation_run_data WHERE automation_id=? AND run_number=?")
    .get(key.uuid, number);
  const raw = json<unknown>(row?.snapshot, null);
  return raw === null ? null : folderSnapshotSchema.parse(raw);
}

function persistEvent(db: DatabaseSync, key: RunKey, event: ProgramAutomationEvent, at: string, folderSnapshot: FolderSnapshot | null): void {
  // Signal members are stored individually. Keeping both would double the size of the reference data.
  if (automationEventRow(event).coalesce && !event.manual && !folderSnapshot) return;
  db.prepare(`INSERT INTO automation_run_data(automation_id,run_number,event,saved_at) VALUES (?,?,?,?)
    ON CONFLICT(automation_id,run_number) DO UPDATE SET event=excluded.event,saved_at=excluded.saved_at`)
    .run(key.uuid, key.number, JSON.stringify(folderSnapshot ? { ...event, folderSnapshot } : event), at);
}

export function eventProject(db: DatabaseSync, event: ProgramAutomationEvent) {
  const task = automationEventTaskId(event);
  return task === null ? null : bundleTaskProject(db, task);
}

export function runProject(db: DatabaseSync, automation: BundleAutomation, event: ProgramAutomationEvent) {
  return automation.projectUuid ?? (eventProject(db, event)?.uuid ?? null);
}

export function enqueueBundleRun(db: DatabaseSync, root: string, automation: BundleAutomation, digest: string, event: ProgramAutomationEvent,
  mode: BundleMode, now: Date, refusal?: BundleRefusal | null, folderSnapshot: FolderSnapshot | null = null, starter: RunStarter | null = null) {
  if (event.manual !== (starter !== null)) throw new Error('A run started by hand must name who started it');
  const number = nextRunNumber(db, automation), at = now.toISOString();
  const row = db.prepare(`INSERT INTO automation_runs(automation_id,number,digest,activation_revision,activation_epoch,mode,trigger_kind,trigger_action,trigger_ref,task_id,started_by,started_by_run_id,state,phase,at,last_at,project_task_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'running','condition',?,?,?) RETURNING version`).get(automation.uuid, number, digest, automation.activationRevision, automation.activationEpoch,
    mode, event.kind, eventReference(event).action, event.ref, automationEventTaskId(event),
    starter?.kind ?? null, starter?.runId ? runNumber(starter.runId) : null, at, at, runProject(db, automation, event))!;
  persistEvent(db, { uuid: automation.uuid, number }, event, at, folderSnapshot);
  if (refusal) {
    const settled = settleBundleRun(db, root, automation, number, now, { state: 'skipped', ...refusal });
    return { ...settled, folded: settled.number !== number };
  }
  touchBundleRun(db, automation, number);
  return { number, version: Number(row.version), folded: false };
}

export function appendBundleSignal(db: DatabaseSync, root: string, automation: BundleAutomation, kind: AutomationEventKind, id: string, item:
  Extract<ProgramAutomationEvent, { kind: 'signal' }>['items'][number], now: Date) {
  const at = now.toISOString();
  let row = db.prepare("SELECT number,count,trigger_ref,expires_at FROM automation_runs WHERE automation_id=? AND state='waiting'")
    .get(automation.uuid);
  if (row && String(row.expires_at) <= at) {
    settleBundleRun(db, root, automation, Number(row.number), now, { state: 'skipped', kind: 'signal_expired', reason: 'The pending signal expired' });
    row = undefined;
  }
  const number = row ? Number(row.number) : nextRunNumber(db, automation);
  const count = row ? Number(row.count) + 1 : 1;
  if (row) db.prepare('UPDATE automation_runs SET last_at=?,count=?,version=version+1 WHERE automation_id=? AND number=?')
    .run(at, count, automation.uuid, number);
  else db.prepare(`INSERT INTO automation_runs(automation_id,number,digest,activation_revision,activation_epoch,mode,trigger_kind,trigger_ref,state,at,last_at,expires_at,project_task_id)
    VALUES (?,?,?,?,?,'live',?,?,'waiting',?,?,?,?)`)
    .run(automation.uuid, number, automation.live!, automation.activationRevision, automation.activationEpoch, kind, id, at, at,
      new Date(now.getTime() + WEEK_MS).toISOString(), automation.projectUuid);
  db.prepare('INSERT INTO automation_signal_items(automation_id,run_number,sequence,item) VALUES (?,?,?,?)')
    .run(automation.uuid, number, count, JSON.stringify(item));
  db.prepare('DELETE FROM automation_signal_items WHERE automation_id=? AND run_number=? AND sequence<=?')
    .run(automation.uuid, number, count - 20);
  touchBundleRun(db, automation, number);
  return { number, status: row ? 'coalesced' as const : 'accepted' as const };
}

/** Runs whose result is recorded while work their program did not await goes on. They hold no execution slot. */
export const BACKGROUND_PARALLEL = 8;
export const backgroundRuns = (db: DatabaseSync): number =>
  Number(db.prepare("SELECT count(*) AS n FROM automation_runs WHERE attempt IS NOT NULL AND phase='background'").get()!.n);

export type BundleSettlement = {
  state: 'done' | 'skipped' | 'failed' | 'stopped';
  kind?: string; reason?: string; condition?: AutomationProgramRun['condition']; summary?: string; report?: string; notify?: boolean;
  /** The value on.before handed back, or why it was refused, kept as it is like the event it came from. */
  returned?: { value: unknown } | { rejected: string };
  error?: AutomationProgramRun['error']; output?: AutomationProgramRun['output']; failedPhase?: 'condition' | 'run'; resolveCondition?: boolean;
};

export function safeBundleSettlement(outcome: BundleSettlement): BundleSettlement {
  return {
    ...outcome,
    reason: outcome.reason && redactSecrets(outcome.reason),
    condition: outcome.condition && { ...outcome.condition, reason: redactSecrets(outcome.condition.reason) },
    error: outcome.error && { ...outcome.error,
      message: outcome.error.message === null ? null : redactSecrets(outcome.error.message).slice(0, 1024) },
    summary: outcome.summary && redactSecrets(outcome.summary),
    report: outcome.report && redactSecrets(outcome.report),
    // Only the run's own record: the value goes on as it was returned, since nothing but an automation changes words on their way.
    returned: outcome.returned && redactRecord(outcome.returned) as BundleSettlement['returned'],
    output: outcome.output?.map(row => ({ ...row, text: redactSecrets(row.text) })),
  };
}

/** The recorded result stays as it is; the run only learns how its background work ended. */
function endBackground(db: DatabaseSync, automation: BundleAutomation, key: RunKey, at: string, outcome: BundleSettlement) {
  failRunningOperations(db, key);
  const { version } = db.prepare(`UPDATE automation_runs SET version=version+1,phase=NULL,attempt=NULL,reason_kind=?,reason=?,error=?
    WHERE automation_id=? AND number=? RETURNING version`).get(outcome.kind ?? null, outcome.reason || null,
    outcome.error ? JSON.stringify(outcome.error) : null, key.uuid, key.number)!;
  if (outcome.output?.length) db.prepare(`INSERT INTO automation_run_data(automation_id,run_number,output,saved_at) VALUES (?,?,?,?)
    ON CONFLICT(automation_id,run_number) DO UPDATE SET output=excluded.output`).run(key.uuid, key.number, JSON.stringify(outcome.output), at);
  touchBundleRun(db, automation, key.number);
  return { number: key.number, version: Number(version) };
}

/** With `goesOn`, the result is final while work the program did not await keeps the attempt. A second call ends that work. */
export function settleBundleRun(db: DatabaseSync, root: string, automation: BundleAutomation, requestedNumber: number, now: Date,
  result: BundleSettlement, goesOn = false) {
  let number = requestedNumber;
  let row = bundleRunRow(db, { uuid: automation.uuid, number });
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation run does not exist', undefined,
    { reason: { kind: 'automation_run_does_not_exist' } });
  number = Number(row.number);
  const key = { uuid: automation.uuid, number };
  const at = now.toISOString(), live = row.mode === 'live';
  const outcome = safeBundleSettlement(result);
  if (row.finished_at !== null)
    return row.phase === null ? { number, version: Number(row.version) } : endBackground(db, automation, key, at, outcome);
  const reason = outcome.reason || null, condition = outcome.condition ?? null, error = outcome.error ?? null;
  if (!goesOn) failRunningOperations(db, key);
  const wroteFolder = db.prepare("SELECT name FROM automation_operations WHERE automation_id=? AND run_number=? AND outcome IN ('running','done')")
    .all(key.uuid, key.number).some(row => isFolderWrite(String(row.name)));
  // A run started by hand keeps its own row, so whoever asked can read it by its number.
  const day = outcome.state === 'skipped' && live && !wroteFolder && row.started_by === null
    ? automationLocalDay(runnableConfig(root, bundleVersion(db, automation.uuid, String(row.digest)).config).timezone, now) : null;
  if (live && automation.activationEpoch === row.activation_epoch) {
    for (const phase of [...(outcome.resolveCondition ? ['condition'] : []), ...(outcome.state === 'done' ? ['run'] : [])]) {
      const resolved = db.prepare(`UPDATE automation_runs SET resolved_at=?,version=version+1 WHERE automation_id=? AND activation_epoch=?
        AND failed_phase=? AND resolved_at IS NULL AND project_task_id IS ? RETURNING number`)
        .all(at, automation.uuid, automation.activationEpoch, phase, row.project_task_id!);
      for (const item of resolved) touchBundleRun(db, automation, Number(item.number));
    }
  }
  const grouped = day === null ? undefined : db.prepare(`SELECT number FROM automation_runs
    WHERE automation_id=? AND coalesce(project_task_id,'')=? AND skip_day=? AND reason_kind=?`)
    .get(automation.uuid, row.project_task_id ?? '', day, outcome.kind ?? 'skipped');
  const savedNumber = grouped ? Number(grouped.number) : number;
  let version: number;
  if (grouped) {
    // Minute buckets retain calendar-day boundaries even when a later version uses another timezone.
    const matchedMinute = '$."' + String(row.at).slice(0, 16) + ':00.000Z"';
    version = Number(db.prepare(`UPDATE automation_runs SET version=version+1,count=count+?,last_at=?,finished_at=?,reason=?,condition_result=?,
      folded_matches=json_set(folded_matches,?,coalesce(json_extract(folded_matches,?),0)+1)
      WHERE automation_id=? AND number=? RETURNING version`).get(Number(row.count), String(row.last_at), at, reason, condition && JSON.stringify(condition),
      matchedMinute, matchedMinute, automation.uuid, savedNumber)!.version);
    db.prepare('UPDATE automation_run_folds SET into_number=? WHERE automation_id=? AND into_number=?')
      .run(savedNumber, automation.uuid, number);
    db.prepare(`INSERT INTO automation_run_folds(automation_id,number,into_number) VALUES (?,?,?)
      ON CONFLICT(automation_id,number) DO UPDATE SET into_number=excluded.into_number`)
      .run(automation.uuid, number, savedNumber);
    db.prepare('DELETE FROM automation_runs WHERE automation_id=? AND number=?').run(automation.uuid, number);
    touchBundleRun(db, automation, number);
  } else {
    version = Number(db.prepare(`UPDATE automation_runs SET version=version+1,state=?,phase=?,finished_at=?,reason_kind=?,reason=?,condition_result=?,
      summary=?,notify=?,delivery=?,error=?,failed_phase=?,skip_day=?,expires_at=NULL,attempt=CASE WHEN ? THEN attempt END WHERE automation_id=? AND number=? RETURNING version`)
      .get(outcome.state, goesOn ? 'background' : null, at, outcome.kind ?? (outcome.state === 'skipped' ? 'skipped' : null), reason, condition && JSON.stringify(condition),
        outcome.summary || null, +(live && !!outcome.notify),
        runDelivery(db, key, { live, state: outcome.state, report: outcome.report, notify: outcome.notify }), error && JSON.stringify(error),
        outcome.failedPhase ?? null, day, +goesOn, automation.uuid, number)!.version);
    if (outcome.report !== undefined || outcome.returned || outcome.output?.length) {
      db.prepare(`INSERT INTO automation_run_data(automation_id,run_number,report,returned,output,saved_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(automation_id,run_number) DO UPDATE SET report=excluded.report,returned=excluded.returned,output=excluded.output,saved_at=excluded.saved_at`)
        .run(automation.uuid, number, outcome.report || null, outcome.returned ? JSON.stringify(outcome.returned) : null,
          outcome.output ? JSON.stringify(outcome.output) : null, at);
    }
  }
  if (live) {
    const startedAt = typeof row.started_at === 'string' ? Date.parse(row.started_at) : NaN;
    const durationMs = Number.isFinite(startedAt) ? Math.max(0, Math.round(now.getTime() - startedAt)) : 0;
    addAutomationStats(db, { uuid: automation.uuid }, { calls: Number(row.count), durationMs });
  }
  settleBundleSignalReceipts(db, key, at);
  touchBundleRun(db, automation, savedNumber);
  if (live && outcome.state === 'failed' && automation.activationEpoch === row.activation_epoch && automation.enabled) {
    const recent = db.prepare(`SELECT state,resolved_at FROM automation_runs WHERE automation_id=? AND activation_epoch=?
      AND mode='live' AND state IN ('failed','done') ORDER BY finished_at DESC,number DESC LIMIT 3`)
      .all(automation.uuid, automation.activationEpoch);
    if (recent.length === 3 && recent.every(result => result.state === 'failed' && result.resolved_at === null))
      bundleLifecycle(db, root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.consecutiveFailures },
        systemChangeReason(AUTOMATION_SYSTEM_REASONS.consecutiveFailures), { kind: 'system' }, now);
  }
  return { number: savedNumber, version };
}

export function settleBundleSignalReceipts(db: DatabaseSync, key: RunKey, at: string): void {
  db.prepare('UPDATE automation_signal_receipts SET settled_at=? WHERE automation_id=? AND run_number=? AND settled_at IS NULL')
    .run(at, key.uuid, key.number);
}

export function failRunningOperations(db: DatabaseSync, key?: RunKey | { previewId: string }): void {
  const [condition, values] = !key ? ['', []] : 'previewId' in key
    ? [' AND preview_id=?', [key.previewId]] : [' AND automation_id=? AND run_number=?', [key.uuid, key.number]];
  for (const operation of db.prepare(`SELECT id,name FROM automation_operations WHERE outcome='running'${condition}`).all(...values)) {
    const name = String(operation.name);
    if (isFolderWrite(name)) settleFolderWrite(db, String(operation.id), name);
    else db.prepare("UPDATE automation_operations SET outcome='failed',code=? WHERE id=?")
      .run(operation.name === 'destinations.send' ? 'unknown_result' : 'temporary', operation.id!);
  }
}

/** Invocation errors, run settlement and recovery all follow the journal's publication state. */
export function settleFolderWrite(db: DatabaseSync, id: string, name: FolderWriteOperation,
  failure?: AutomationOperationRecordCode): FolderWrite | null {
  const publication = readFilePublication(db, id);
  const callerCode = failure === 'temporary' ? null : failure ?? null;
  if (publication?.state === 'pending') {
    // A later recovery can settle the write after the caller's error has been returned.
    if (callerCode) db.prepare("UPDATE automation_operations SET code=? WHERE id=? AND outcome='running'").run(callerCode, id);
    return null;
  }
  const saved = publication?.state === 'committed' && publication.status < 400 ? publication.body as FolderWrite : null;
  const receiptError = publication?.state === 'committed' && publication.status >= 400 ? problemSchema.safeParse(publication.body) : null;
  const receiptCode = receiptError?.success ? operationErrorCode(name, receiptError.data.error.code) : null;
  db.prepare(`UPDATE automation_operations SET outcome=?,code=CASE WHEN ? THEN NULL ELSE coalesce(?,code,?,'temporary') END,
    duration_ms=coalesce(duration_ms,max(0,CAST(round((julianday('now')-julianday(at))*86400000) AS INTEGER)))
    WHERE id=? AND outcome='running'`)
    .run(saved ? 'done' : 'failed', +!!saved, callerCode, receiptCode, id);
  if (saved) db.prepare("UPDATE automation_operation_data SET data=json_set(data,'$.result',json(?)) WHERE operation_id=?")
    .run(JSON.stringify({ ...saved, path: redactSecrets(saved.path) }), id);
  return saved;
}

export function settleRecoveredFolderWrites(db: DatabaseSync): void {
  const rows = db.prepare(`SELECT o.id,o.name FROM automation_operations o JOIN file_operations f ON f.op_id=o.id
    WHERE o.outcome='running'`).all();
  for (const row of rows) {
    const name = String(row.name);
    if (isFolderWrite(name)) settleFolderWrite(db, String(row.id), name);
  }
}

export function closeRehearsalBundleRuns(db: DatabaseSync, at: Date): void {
  const finishedAt = at.toISOString();
  const ids = new Map<string, string>(), externalId = db.prepare('SELECT external_id FROM automations WHERE id=?');
  const idOf = (uuid: string) => {
    const id = ids.get(uuid) ?? String(externalId.get(uuid)!.external_id);
    ids.set(uuid, id);
    return id;
  };
  for (const row of db.prepare(`UPDATE automation_runs SET phase=NULL,attempt=NULL,version=version+1,reason_kind='background_interrupted'
    WHERE finished_at IS NOT NULL AND phase IS NOT NULL RETURNING automation_id,number`).all())
    touchBundleRun(db, { id: idOf(String(row.automation_id)) }, Number(row.number));
  const rows = db.prepare(`UPDATE automation_runs SET state=CASE WHEN run_started_at IS NULL THEN 'skipped' ELSE 'stopped' END,
    phase=NULL,attempt=NULL,finished_at=?,version=version+1,reason_kind='off',reason='Preserved from the stopped workspace'
    WHERE state='running' RETURNING automation_id,number,mode,count,started_at`).all(finishedAt);
  for (const row of rows) {
    const uuid = String(row.automation_id);
    const number = Number(row.number);
    if (row.mode === 'live') {
      const startedAt = typeof row.started_at === 'string' ? Date.parse(row.started_at) : NaN;
      const durationMs = Number.isFinite(startedAt) ? Math.max(0, Math.round(at.getTime() - startedAt)) : 0;
      addAutomationStats(db, { uuid }, { calls: Number(row.count), durationMs });
    }
    settleBundleSignalReceipts(db, { uuid, number }, finishedAt);
    touchBundleRun(db, { id: idOf(uuid) }, number);
  }
  db.prepare('UPDATE automation_previews SET attempt=NULL WHERE attempt IS NOT NULL').run();
  failRunningOperations(db);
}

export function operationViews(db: DatabaseSync, key: RunKey | { previewId: string }) {
  const condition = 'previewId' in key ? 'preview_id=?' : 'automation_id=? AND run_number=?';
  const values = 'previewId' in key ? [key.previewId] : [key.uuid, key.number] as const;
  return db.prepare(`SELECT o.*,d.data,t.base_state AS task_state,t.hold AS task_hold
    FROM automation_operations o LEFT JOIN automation_operation_data d ON d.operation_id=o.id
    LEFT JOIN tasks t ON o.name IN (${AUTOMATION_TASK_WRITE_OPERATIONS_SQL})
      AND t.external_id=coalesce(o.requested_task_id, json_extract(o.target,'$.task')) AND t.lifecycle<>'deleted'
    WHERE ${condition} ORDER BY o.ordinal,o.id`).all(...values).map(row => {
    const data = json<{ input?: unknown; result?: unknown; replaced?: boolean }>(row.data, {});
    return { name: String(row.name), ordinal: Number(row.ordinal), at: String(row.at), target: json(row.target, null),
      input: data.input ?? null, result: data.result ?? null, replaced: !!data.replaced, code: text(row.code), outcome: row.outcome,
      usage: isAutomationAiCallOperation(String(row.name)) ? { model: text(row.model), costUsd: row.cost_usd as number | null,
        inputTokens: row.input_tokens as number | null, outputTokens: row.output_tokens as number | null } : null,
      durationMs: row.duration_ms as number | null,
      taskState: row.task_state === null ? null
        : effectiveTaskState({ baseState: row.task_state as TaskBaseState, hold: Boolean(row.task_hold) }) };
  });
}

export function readBundleRun(db: DatabaseSync, automation: BundleAutomation, number: number, readProject: string | null = null): AutomationProgramRun {
  const resolved = resolveBundleRunNumber(db, automation.uuid, number);
  const key = { uuid: automation.uuid, number: resolved }, scope = bundleRunScope(readProject);
  const row = db.prepare(`SELECT ${RUN_COLUMNS} FROM automation_runs r WHERE r.automation_id=? AND r.number=? AND ${scope.owned('r')}`)
    .get(scope.params, key.uuid, key.number);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation run does not exist', undefined,
    { reason: { kind: 'automation_run_does_not_exist' } });
  return bundleRunView(db, key, row);
}

/** The tasks a run handed work to, as the lists of runs name them. */
export function bundleRunTasks(db: DatabaseSync, automation: BundleAutomation, number: number, readProject: string | null = null): AutomationRunSummary['tasks'] {
  const key = [automation.uuid, resolveBundleRunNumber(db, automation.uuid, number)] as const;
  return automationRunSummarySchema.shape.tasks.parse(runListDetails(db, [key], 'history', bundleRunScope(readProject)).get(runKey(...key))?.tasks ?? []);
}

/** The runs on either side of one, among those its reader can see. */
export function bundleRunNeighbours(db: DatabaseSync, automation: BundleAutomation, number: number, readProject: string | null = null) {
  const scope = bundleRunScope(readProject), key = { $uuid: automation.uuid, $number: resolveBundleRunNumber(db, automation.uuid, number) };
  const nearest = (of: 'min' | 'max', side: '<' | '>') => {
    const found = db.prepare(`SELECT ${of}(r.number) AS number FROM automation_runs r WHERE r.automation_id=$uuid AND r.number${side}$number AND ${scope.owned('r')}`)
      .get({ ...scope.params, ...key })!.number;
    return found === null ? null : Number(found);
  };
  return { newer: nearest('min', '>'), older: nearest('max', '<') };
}

/** Fresh admissions have no operation or output records. A folded skip refers to an older run. */
export function bundleAdmissionView(db: DatabaseSync, automation: BundleAutomation, admitted: { number: number; folded: boolean }): AutomationProgramRun {
  if (admitted.folded) return readBundleRun(db, automation, admitted.number);
  const row = bundleRunRow(db, { uuid: automation.uuid, number: admitted.number });
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation run does not exist', undefined,
    { reason: { kind: 'automation_run_does_not_exist' } });
  return automationProgramRunSchema.parse({ ...runFields(row), report: null, operations: [], output: [] });
}

/** What a run, a preview and a list say started it. Only the events of tasks carry an action. */
export const eventReference = (event: ProgramAutomationEvent) => ({
  kind: event.kind, action: 'action' in event ? event.action : null, ref: event.ref, manual: event.manual });
const storedReference = (row: DbRow) => automationEventReferenceSchema.parse({
  kind: row.trigger_kind, action: row.trigger_action, ref: row.trigger_ref, manual: row.started_by !== null });

function runFields(row: DbRow) {
  return {
    number: row.number, digest: row.digest, version: row.version, activationRevision: row.activation_revision, mode: row.mode,
    event: storedReference(row), startedBy: row.started_by === null ? null : JSON.parse(String(row.starter)),
    state: row.state, phase: row.phase, at: row.at, lastAt: row.last_at, count: row.count,
    startedAt: row.started_at, phaseStartedAt: row.phase_started_at, runStartedAt: row.run_started_at, finishedAt: row.finished_at,
    reasonKind: row.reason_kind, reason: row.reason, condition: json(row.condition_result, null), summary: row.summary,
    passed: row.passed, notify: Boolean(row.notify), delivery: row.delivery, error: json(row.error, null),
    triggerTask: row.task_id, recoveredAt: row.resolved_at,
  };
}

/** What a run view and a preview show of the value handed back: the value itself, or { rejected }. */
export const returnedView = (returned: BundleSettlement['returned']) =>
  returned === undefined ? {} : { returned: 'value' in returned ? returned.value : returned };

function bundleRunView(db: DatabaseSync, key: RunKey, row: DbRow): AutomationProgramRun {
  const data = db.prepare('SELECT report,returned,output FROM automation_run_data WHERE automation_id=? AND run_number=?').get(key.uuid, key.number);
  return automationProgramRunSchema.parse({ ...runFields(row), report: text(data?.report), ...returnedView(json(data?.returned, undefined)),
    operations: operationViews(db, key), output: json(data?.output, []) });
}

type RunListDetails = Pick<AutomationRunSummary, 'tasks' | 'httpStatus'> & {
  destinationFailed: boolean;
  aiAlias: string | null;
};

/** Read only the evidence used by list rows, for the whole page. */
function runListDetails(db: DatabaseSync, page: ReadonlyArray<readonly [SQLOutputValue, SQLOutputValue]>, forView: 'history' | 'list' | 'overview', scope: RunScope): Map<string, RunListDetails> {
  const details = new Map<string, RunListDetails>();
  if (!page.length) return details;
  const rows = db.prepare(`WITH page(automation_id,number) AS (
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)
    )
    SELECT o.automation_id,o.run_number,o.name,o.code,o.requested_task_id AS task_id,
      CASE WHEN o.name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL}) THEN json_extract(d.data,'$.input.title') END AS fallback_title,
      CASE WHEN o.name IN (${AUTOMATION_DESTINATION_OPERATIONS_SQL}) THEN json_extract(d.data,'$.result.status') END AS status
      ${forView === 'overview' ? ",CASE WHEN o.code='ai_unavailable' THEN d.data -> '$.input.ai' END AS ai_alias" : ''}
    FROM page JOIN automation_operations o ON o.automation_id=page.automation_id AND o.run_number=page.number
    LEFT JOIN automation_operation_data d ON d.operation_id=o.id
    WHERE (o.name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL}) AND o.requested_task_id IS NOT NULL AND d.operation_id IS NOT NULL) OR
      (o.outcome='failed' AND (o.name IN (${AUTOMATION_DESTINATION_OPERATIONS_SQL})
        ${forView === 'overview' ? `OR (o.name IN (${AUTOMATION_AI_UNAVAILABLE_OPERATIONS_SQL}) AND o.code='ai_unavailable')` : ''}))
    ORDER BY o.automation_id,o.run_number,o.ordinal,o.id`).all(JSON.stringify(page));
  const fallbackTitles = new Map<string, string>();
  for (const row of rows) {
    const key = runKey(row.automation_id, row.run_number);
    const item = details.get(key) ?? { tasks: [], httpStatus: null, destinationFailed: false, aiAlias: null };
    const opName = String(row.name);
    if (isTaskCreateOperation(opName) && row.task_id !== null) {
      const title = text(row.fallback_title);
      if (title) fallbackTitles.set(`${key}\0${String(row.task_id)}`, title);
    } else if (isDestinationOperation(opName)) {
      item.destinationFailed = true;
      item.httpStatus = typeof row.status === 'number' ? row.status : null;
    }
    if (forView === 'overview' && row.code === 'ai_unavailable') {
      const parsed = json<string | string[] | null>(row.ai_alias, null);
      item.aiAlias = Array.isArray(parsed) ? parsed.join(', ') : typeof parsed === 'string' ? parsed : null;
    }
    details.set(key, item);
  }
  for (const row of automationRunListTasks(db, page, forView === 'history', scope)) {
    const key = runKey(row.automation_id, row.run_number);
    const item = details.get(key) ?? { tasks: [], httpStatus: null, destinationFailed: false, aiAlias: null };
    item.tasks.push({
      id: row.task_id,
      title: text(row.title) ?? fallbackTitles.get(`${key}\0${row.task_id}`) ?? '',
      state: runListTaskState(row),
    });
    details.set(key, item);
  }
  return details;
}

const runKey = (id: SQLOutputValue | undefined, number: SQLOutputValue | undefined) => JSON.stringify([id, number]);

/** Which runs a list is of. */
export type RunsOf = { automation?: BundleAutomation; task?: string; taskTree?: string; scope: string | null; under?: string; /** Only of these automations. */ ids?: string[] };
type RunsPage = RunsOf & { limit: number; before?: number; cursor?: string };
type Filter = [sql: string, ...values: (string | number)[]];

/** The conditions on the automations (`a`) and on the runs (`r`) of a list, or null when its reader can see none of them. */
export function runFilters(db: DatabaseSync, { automation, task, taskTree, scope, under, ids }: RunsOf): { owners: [string, ...string[]][]; runs: Filter[] } | null {
  if (scope !== null && under !== undefined && scope !== under) return null;
  const owners: [string, ...string[]][] = [];
  if (scope !== null) owners.push(['(a.project_task_id=(SELECT id FROM tasks WHERE external_id=?) OR a.project_task_id IS NULL)', scope]);
  if (scope === null && under !== undefined) owners.push([`(a.project_task_id IS NULL OR a.project_task_id IN (
    WITH RECURSIVE branch(id) AS (
      SELECT id FROM tasks WHERE external_id=?
      UNION SELECT t.id FROM tasks t JOIN branch ON t.parent_id=branch.id WHERE t.kind='project'
    ) SELECT id FROM branch
  ))`, under]);
  if (ids) owners.push(['a.external_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)]);
  const runs: Filter[] = [];
  if (automation) runs.push(['r.automation_id=?', automation.uuid]);
  if (task) runs.push(["r.mode='live' AND r.task_id=?", task]);
  if (taskTree) runs.push(automationRunsOnTasks('r', taskTreeIds(db, [taskTree])));
  return { owners, runs };
}

/** What a list row reads of a run `r` of the automation `a`. */
export const RUN_SUMMARY_COLUMNS = `r.automation_id,r.number,r.digest,r.version,r.activation_revision,r.mode,r.trigger_kind,r.trigger_action,r.trigger_ref,r.started_by,${runStarterSQL} AS starter,${runPassedSQL} AS passed,
    r.state,r.phase,r.at,r.last_at,r.count,r.started_at,r.phase_started_at,r.run_started_at,r.finished_at,r.reason_kind,r.reason,
    r.condition_result,r.summary,r.notify,r.delivery,r.error,r.task_id,r.resolved_at,a.external_id AS automation_external_id,a.number AS automation_number`;

/** The rows' runs as a list shows them, in the same order. */
export function runSummaries(db: DatabaseSync, rows: readonly DbRow[], read: RunScope): (AutomationRunSummary & { automationId: string })[] {
  const details = runListDetails(db, rows.map(row => [row.automation_id!, row.number!]), 'history', read);
  return rows.map(row => {
    const evidence = details.get(runKey(row.automation_id, row.number));
    return { ...automationRunSummarySchema.parse({ ...runFields(row), tasks: evidence?.tasks ?? [],
      httpStatus: evidence?.httpStatus ?? null }), automationId: String(row.automation_external_id) };
  });
}

function decodeRunCursor(cursor: string | undefined) {
  if (cursor === undefined) return null;
  try {
    return automationProgramRunCursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use a cursor from an automation runs page', undefined,
      { reason: { kind: 'invalid_page_cursor' } });
  }
}

export function bundleRunsPage(db: DatabaseSync, { limit, before, cursor, ...of }: RunsPage) {
  const { automation, task, taskTree, scope } = of;
  const after = decodeRunCursor(cursor);
  const found = runFilters(db, of);
  if (!found) return { runs: [], nextCursor: null };
  const { owners, runs: filters } = found;
  const ownerConditions = owners.map(([sql]) => sql);
  const ownerArgs = owners.flatMap(([, ...values]) => values);
  if (before !== undefined) filters.push(['r.number<?', before]);
  if (after) {
    const [at, automationNumber, runNumber] = after;
    // Seek on time first; the tuple disambiguates equal timestamps.
    filters.push(['r.at<=? AND (r.at,a.number,r.number)<(?,?,?)', at, at, automationNumber, runNumber]);
  }
  const read = bundleRunScope(scope);
  const runConditions = [read.owned('r'), ...filters.map(([sql]) => sql)];
  const runArgs = filters.flatMap(([, ...values]) => values);
  const order = automation ? 'r.at DESC,r.number DESC' : 'r.at DESC,a.number DESC,r.number DESC';
  let prefix = '';
  let from = 'automation_runs r JOIN automations a ON a.id=r.automation_id';
  let conditions = [...ownerConditions, ...runConditions];
  let args = [...ownerArgs, ...runArgs, limit + 1];
  if (!automation && !task && !taskTree && owners.length) {
    // Take at most a page from each matching owner, using its time index, before merging the candidates.
    prefix = `WITH selected AS MATERIALIZED (SELECT a.id,a.number,a.external_id,
        (SELECT json_group_array(number) FROM (
          SELECT r.number FROM automation_runs r WHERE ${['r.automation_id=a.id', ...runConditions].join(' AND ')}
          ORDER BY r.at DESC,r.number DESC LIMIT ?
        )) AS run_numbers
      FROM automations a ${ownerConditions.length ? 'WHERE ' + ownerConditions.join(' AND ') : ''})`;
    from = `selected a CROSS JOIN json_each(a.run_numbers) i
      CROSS JOIN automation_runs r ON r.automation_id=a.id AND r.number=i.value`;
    conditions = [];
    args = [...runArgs, limit + 1, ...ownerArgs, limit + 1];
  }
  const rows = db.prepare(`${prefix} SELECT ${RUN_SUMMARY_COLUMNS}
    FROM ${from} ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`).all(read.params, ...args);
  const shown = rows.slice(0, limit), last = shown.at(-1);
  return {
    runs: runSummaries(db, shown, read),
    nextCursor: rows.length > shown.length && last
      ? Buffer.from(JSON.stringify([last.at, last.automation_number, last.number])).toString('base64url') : null,
  };
}

function weekRange(now: Date) {
  return { since: new Date(now.getTime() - WEEK_MS - 86_400_000).toISOString(), end: now.toISOString() };
}

function weekDay(timezone: string, now: Date) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = day.format(now);
  const first = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
  const end = now.toISOString();
  return (value: SQLOutputValue | undefined) => {
    if (typeof value !== 'string' || value > end) return null;
    const local = day.format(new Date(value));
    return local >= first && local <= today ? local : null;
  };
}

/** A recent action is present when its newest occurrence falls within the automation's calendar week. */
function recentBundleActions(db: DatabaseSync, uuids: string, now: Date, read: RunScope) {
  const { since, end } = weekRange(now);
  const actions = new Map<string, DbRow>();
  const rows = db.prepare(`SELECT i.value AS uuid,
    (SELECT o.at FROM automation_operations o WHERE o.automation_id=i.value AND o.name='tasks.comment'
      AND o.preview_id IS NULL AND o.trial=0 AND o.outcome='done' AND o.at BETWEEN ? AND ?
      AND ${read.evidence('o')} ORDER BY o.at DESC LIMIT 1) AS comment_at,
    (SELECT r.finished_at FROM automation_runs r INDEXED BY automation_run_delivery
      WHERE r.automation_id=i.value AND r.delivery IN ('list','urgent') AND ${read.owned('r')} ORDER BY r.number DESC LIMIT 1) AS report_at
    FROM json_each(?) i`).all(read.params, since, end, uuids);
  for (const row of rows) actions.set(String(row.uuid), row);
  return actions;
}

function weekOperations(row: DbRow | undefined, inWeek: ReturnType<typeof weekDay>): AutomationProgramView['week']['operations'] {
  return [...(inWeek(row?.report_at) ? ['report' as const] : []), ...(inWeek(row?.comment_at) ? ['tasks.comment' as const] : [])];
}

function recentBundleWeek(db: DatabaseSync, automation: BundleAutomation, timezone: string, now: Date, read: RunScope): AutomationProgramView['week'] {
  const { since } = weekRange(now);
  const inWeek = weekDay(timezone, now);
  const rows = db.prepare(`SELECT at,run_started_at,finished_at,state,reason_kind,folded_matches FROM (
    SELECT number,at,run_started_at,finished_at,state,reason_kind,folded_matches FROM automation_runs r
      WHERE automation_id=$id AND mode='live' AND last_at>=$since AND ${read.owned('r')}
    UNION
    SELECT number,at,run_started_at,finished_at,state,reason_kind,folded_matches FROM automation_runs r
      WHERE automation_id=$id AND mode='live' AND run_started_at>=$since AND ${read.owned('r')}
    UNION
    SELECT number,at,run_started_at,finished_at,state,reason_kind,folded_matches FROM automation_runs r
      WHERE automation_id=$id AND mode='live' AND finished_at>=$since AND ${read.owned('r')}
  )`).iterate({ ...read.params, id: automation.uuid, since });
  let matched = 0, started = 0, done = 0, skipped = 0, failed = 0, stopped = 0, busiestDay = 0;
  const startsByDay = new Map<string, number>(), skippedBy = new Map<string, number>();
  const operations = weekOperations(recentBundleActions(db, JSON.stringify([automation.uuid]), now, read).get(automation.uuid), inWeek);
  for (const row of rows) {
    const startedDay = inWeek(row.run_started_at);
    if (startedDay) {
      const total = (startsByDay.get(startedDay) ?? 0) + 1;
      startsByDay.set(startedDay, total);
      busiestDay = Math.max(busiestDay, total);
    }
    const ownMatch = inWeek(row.at) !== null;
    let matches = Number(ownMatch);
    for (const [minute, count] of Object.entries(json<Record<string, number>>(row.folded_matches, {}))) {
      if (inWeek(minute)) matches += count;
    }
    matched += matches;
    if (ownMatch && startedDay) started++;
    const finishedDay = inWeek(row.finished_at);
    if (ownMatch && finishedDay) {
      if (row.state === 'done') done++;
      if (row.state === 'failed') failed++;
      if (row.state === 'stopped') stopped++;
    }
    if (matches && row.state === 'skipped' && finishedDay) {
      skipped += matches;
      const reason = text(row.reason_kind) ?? 'skipped';
      skippedBy.set(reason, (skippedBy.get(reason) ?? 0) + matches);
    }
  }
  return { matched, started, done, skipped, failed, stopped, busiestDay, operations,
    skippedBy: [...skippedBy].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)) };
}

function recentBundleDays(db: DatabaseSync, uuids: string, now: Date, read: RunScope) {
  const since = new Date(now.getTime() - 86_400_000).toISOString(), end = now.toISOString();
  const rows = db.prepare(`WITH selected AS (SELECT value AS id FROM json_each($ids)), counts AS (
    SELECT r.automation_id,
      count(*) FILTER (WHERE r.state='done' AND r.at BETWEEN $since AND $end) AS done,
      count(*) FILTER (WHERE r.state='failed' AND r.at BETWEEN $since AND $end) AS failed,
      sum(CASE WHEN r.state='skipped' THEN (r.at BETWEEN $since AND $end) +
        coalesce((SELECT sum(value) FROM json_each(r.folded_matches) WHERE key BETWEEN $since AND $end),0) ELSE 0 END) AS skipped
    FROM selected JOIN automation_runs r ON r.automation_id=selected.id
    WHERE r.mode='live' AND r.finished_at BETWEEN $since AND $end AND ${read.owned('r')} GROUP BY r.automation_id
  )
  SELECT selected.id,counts.done,counts.failed,counts.skipped,
    (SELECT count(*) FROM automation_signal_receipts s WHERE s.automation_id=selected.id AND s.at BETWEEN $since AND $end
      AND ${read.evidence('s')}) AS arrivals,
    (SELECT count(*) FROM automation_operations o WHERE o.automation_id=selected.id AND o.name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL})
      AND o.preview_id IS NULL AND o.trial=0 AND o.outcome='done' AND o.at BETWEEN $since AND $end AND ${read.evidence('o')}) AS tasks
    FROM selected LEFT JOIN counts ON counts.automation_id=selected.id`).all({ ...read.params, since, end, ids: uuids });
  return new Map(rows.map(row => [String(row.id), {
    arrivals: Number(row.arrivals), done: Number(row.done ?? 0), failed: Number(row.failed ?? 0),
    skipped: Number(row.skipped ?? 0), tasks: Number(row.tasks),
  }]));
}

function bundleReadStates(db: DatabaseSync, uuids: string, read: RunScope) {
  const rows = db.prepare(`SELECT a.id, a.total_calls, a.total_duration_ms, a.total_tokens,
    (SELECT json_object('count',r.count,'firstAt',r.at,'lastAt',r.last_at)
      FROM automation_runs r WHERE r.automation_id=a.id AND r.state='waiting' AND ${read.owned('r')}) AS waiting,
    (SELECT json_object('kind','failed','at',r.finished_at,'run',r.number,'reason',r.reason,'reasonKind',r.reason_kind)
      FROM automation_runs r WHERE r.automation_id=a.id AND r.mode='live' AND r.state='failed' AND r.resolved_at IS NULL
      AND (r.activation_epoch=a.activation_epoch OR a.disabled_reason='consecutive_failures') AND ${read.owned('r')}
      ORDER BY r.finished_at DESC,r.number DESC LIMIT 1) AS failure,
    EXISTS(SELECT 1 FROM automation_changes c WHERE c.automation_id=a.id AND c.kind='enabled') AS ever_enabled,
    EXISTS(SELECT 1 FROM automation_changes c WHERE c.automation_id=a.id AND c.kind='enabled' AND c.digest=a.latest_digest) AS latest_ever_enabled,
    (SELECT c.digest FROM automation_changes c WHERE c.automation_id=a.id AND c.kind='enabled' ORDER BY c.revision DESC LIMIT 1) AS last_enabled_digest,
    (SELECT r.at FROM automation_runs r WHERE r.automation_id=a.id AND r.phase='stopping'
      AND json_extract(r.attempt,'$.stopUnconfirmed') AND ${read.owned('r')} ORDER BY r.at LIMIT 1) AS stopped,
    (SELECT c.at FROM automation_changes c WHERE c.automation_id=a.id AND c.revision=a.revision) AS changed,
    EXISTS(SELECT 1 FROM automation_secrets s WHERE s.automation_id=a.id) AS hook_exists,
    (SELECT r.number FROM automation_runs r WHERE r.automation_id=a.id AND r.mode='live' AND ${read.owned('r')}
      ORDER BY r.at DESC,r.number DESC LIMIT 1) AS last_run_number
    FROM json_each(?) i JOIN automations a ON a.id=i.value`).all(read.params, uuids);
  return new Map(rows.map(row => [String(row.id), row]));
}

type Failure = Extract<AutomationProgramView['attention'][number], { kind: 'failed' }>;

function bundleBaseView(a: BundleAutomation, row: DbRow, savedAt: string, read: RunScope) {
  const attention: AutomationProgramView['attention'] = [];
  const failure = json<Failure | null>(row.failure, null);
  if (failure) attention.push(failure);
  const disabledReason = !read.workspaceTotals(a.project) && a.disabledReason === 'consecutive_failures' ? null : a.disabledReason;
  if ((disabledReason === 'consecutive_failures' || disabledReason === 'program_contract_changed') && row.changed)
    attention.push({ kind: 'disabled', at: String(row.changed) });
  const awaitingEnable = a.enabled ? a.latest !== a.live : Boolean(row.ever_enabled) && !Boolean(row.latest_ever_enabled);
  if (a.enabled && awaitingEnable) attention.push({ kind: 'awaiting_enable', at: savedAt });
  if (row.stopped) attention.push({ kind: 'stopping', at: String(row.stopped) });
  return {
    id: a.id, project: a.project, name: a.name, hash: a.hash,
    enabled: a.enabled, disabledReason,
    awaitingEnable, everEnabled: Boolean(row.ever_enabled), nextAt: a.enabled ? a.nextAt : null,
    hook: { exists: Boolean(row.hook_exists) }, pendingSignal: json<AutomationProgramView['pendingSignal']>(row.waiting, null), attention,
    stats: read.workspaceTotals(a.project) ? rowStats(row) : null,
  };
}

const rowStats = (row: DbRow) => ({
  calls: Number(row.total_calls ?? 0),
  durationMs: Number(row.total_duration_ms ?? 0),
  tokens: Number(row.total_tokens ?? 0),
});

function lastRunSummary(run: DbRow, details: Map<string, RunListDetails>): NonNullable<AutomationListEntry['lastRun']> {
  const evidence = details.get(runKey(run.automation_id, run.number));
  return { number: Number(run.number), state: run.state as AutomationRunSummary['state'], at: String(run.at), lastAt: String(run.last_at),
    tasks: evidence?.tasks.map(({ id, title }) => ({ id, title })) ?? [], httpStatus: evidence?.httpStatus ?? null };
}

export function bundleAutomationView(db: DatabaseSync, root: string, a: BundleAutomation, now: Date,
  includeSource = false, readScope: string | null = null): AutomationProgramView {
  const latest = bundleVersionView(db, root, a, a.latest, now, includeSource, readScope);
  const live = a.live ? a.latest === a.live ? latest : bundleVersionView(db, root, a, a.live, now, includeSource, readScope) : null;
  const { when, limits } = (live ?? latest).facts;
  const read = bundleRunScope(readScope);
  const ids = JSON.stringify([a.uuid]), state = bundleReadStates(db, ids, read).get(a.uuid)!;
  const day = recentBundleDays(db, ids, now, read).get(a.uuid)!;
  const base = bundleBaseView(a, state, latest.savedAt, read);
  const failedNumber = base.attention.find(item => item.kind === 'failed')?.run ?? null;
  const rows = db.prepare(`SELECT automation_id,number,state,at,last_at,trigger_kind,trigger_action,trigger_ref,started_by,digest,error
    FROM automation_runs WHERE automation_id=? AND number IN (?,?)`).all(a.uuid, state.last_run_number ?? null, failedNumber);
  const details = runListDetails(db, rows.map(row => [a.uuid, row.number!]), 'overview', read);
  const run = rows.find(row => row.number === state.last_run_number);
  const failedRun = rows.find(row => row.number === failedNumber);
  const failure = details.get(runKey(a.uuid, failedNumber));
  const lastEnabledDigest = typeof state.last_enabled_digest === 'string' ? state.last_enabled_digest : null;
  const lastEnabled = lastEnabledDigest === null ? null
    : [latest, live].find(version => version?.digest === lastEnabledDigest) ?? bundleVersion(db, a.uuid, lastEnabledDigest);
  const editApproval = resolveAutomationEditApproval(db, a);
  return {
    ...base, results: automationResults(db, ids, read).get(a.uuid)!, editApproval, latest, live,
    lastEnabled: lastEnabled && { digest: lastEnabled.digest, docs: lastEnabled.docs },
    editStatus: bundleEditApplication(db, a, editApproval, lastEnabledDigest),
    needsBeforeEnable: bundleNeedsBeforeEnable({
      latestEverEnabled: Boolean(state.latest_ever_enabled) || a.live === a.latest,
      missingDestinations: latest.missingDestinations,
    }),
    day: { ...day, arrivals: when.on[0]!.event === 'signal' ? day.arrivals : 0 },
    lastRun: run ? { ...lastRunSummary(run, details), event: storedReference(run) } : null,
    failureDetails: failedRun ? { digest: String(failedRun.digest), error: json(failedRun.error, null),
      httpStatus: failure?.httpStatus ?? null, destinationFailed: failure?.destinationFailed ?? false, aiAlias: failure?.aiAlias ?? null } : null,
    week: recentBundleWeek(db, a, limits.timezone, now, read),
    folderProjects: automationFolderProjects(db, root, a.id, readScope),
  };
}

export function bundleListEntries(db: DatabaseSync, root: string, automations: BundleAutomation[], now: Date, readScope: string | null = null): AutomationListEntry[] {
  if (!automations.length) return [];
  const ids = JSON.stringify(automations.map(a => a.uuid));
  const read = bundleRunScope(readScope);
  const versions = listedBundleVersions(db, root, ids), states = bundleReadStates(db, ids, read);
  const days = recentBundleDays(db, ids, now, read), actions = recentBundleActions(db, ids, now, read);
  const keys = [...states.values()].filter(row => row.last_run_number !== null).map(row => [row.id!, row.last_run_number!] as const);
  const lastRuns = db.prepare(`SELECT r.automation_id,r.number,r.state,r.at,r.last_at
    FROM json_each(?) i JOIN automation_runs r ON r.automation_id=json_extract(i.value,'$[0]') AND r.number=json_extract(i.value,'$[1]')`).all(JSON.stringify(keys));
  const details = runListDetails(db, keys, 'list', read);
  const results = automationResults(db, ids, read);
  const recentOf = recentMarks(db, read);
  const byOwner = new Map(lastRuns.map(row => [row.automation_id, row]));
  return automations.map(a => {
    const saved = versions.get(a.uuid)!;
    const latest = saved.get(a.latest)!, live = a.live ? saved.get(a.live)!.view : null;
    const { when, timezone } = live ?? latest.view;
    const day = days.get(a.uuid)!;
    const state = states.get(a.uuid)!;
    const run = byOwner.get(a.uuid);
    const missingDestinations = bundleMissingDestinations(db, root, a.projectUuid, latest.destinations);
    return { ...bundleBaseView(a, state, latest.savedAt, read), results: results.get(a.uuid)!, latest: latest.view, live,
      needsBeforeEnable: bundleNeedsBeforeEnable({
        latestEverEnabled: Boolean(state.latest_ever_enabled) || a.live === a.latest,
        missingDestinations,
      }),
      day: { ...day, arrivals: when.on[0]!.event === 'signal' ? day.arrivals : 0 },
      week: { operations: weekOperations(actions.get(a.uuid), weekDay(timezone, now)) },
      lastRun: run ? lastRunSummary(run, details) : null,
      recent: recentOf(a, timezone),
    };
  });
}

export function pruneBundleHistory(db: DatabaseSync, now: Date) {
  const week = new Date(now.getTime() - WEEK_MS).toISOString();
  const month = new Date(now.getTime() - THIRTY_DAYS_MS).toISOString();
  const quarter = new Date(now.getTime() - 3 * THIRTY_DAYS_MS).toISOString();
  const ids = new Map(db.prepare('SELECT id,external_id FROM automations').all().map(row => [row.id, String(row.external_id)]));
  const mark = (rows: DbRow[], kind: 'run' | 'preview' | 'task') => {
    for (const row of rows) {
      if (kind === 'task') { touch(db, { kind: 'task', id: String(row.task_id) }); continue; }
      const id = ids.get(row.automation_id!);
      if (!id) continue;
      touch(db, { kind: 'automation', id });
      if (kind === 'run') touch(db, { kind: 'automation_run', id: JSON.stringify([id, row.number ?? row.run_number]) });
    }
  };
  mark(db.prepare('DELETE FROM automation_previews WHERE at<? AND attempt IS NULL RETURNING automation_id').all(week), 'preview');
  db.prepare('DELETE FROM automation_signal_receipts WHERE settled_at<?').run(week);
  db.prepare(`DELETE FROM cli_operations WHERE op_id IN (
    SELECT r.op_id FROM automation_trigger_receipts r CROSS JOIN cli_operations c
    WHERE c.op_id=r.op_id AND c.committed_at<?
  )`).run(week);
  // What became of a value outlives the runs it went through, so the words it held can still be compared.
  for (const { id } of db.prepare('DELETE FROM automation_passes WHERE finished_at<? RETURNING id').all(quarter))
    touch(db, { kind: 'automation_pass', id: String(id) });
  mark(db.prepare(`DELETE FROM automation_runs AS r WHERE r.finished_at IS NOT NULL AND r.phase IS NULL AND (r.state<>'failed' OR r.resolved_at IS NOT NULL)
    AND ((r.state='skipped' AND r.finished_at<?) OR (r.finished_at<? AND NOT ${automationRunHasActiveTaskSql('r.automation_id', 'r.number')}))
    RETURNING automation_id,number`).all(month, quarter), 'run');
  mark(db.prepare(`DELETE FROM automation_runs WHERE (automation_id,number) IN (SELECT automation_id,number FROM (
    SELECT automation_id,number,row_number() OVER (PARTITION BY automation_id ORDER BY finished_at DESC,number DESC) AS ordinal
    FROM automation_runs WHERE state='skipped') WHERE ordinal>1000) RETURNING automation_id,number`).all(), 'run');
  db.prepare(`DELETE FROM automation_operations AS o WHERE o.at<? AND
    NOT EXISTS(SELECT 1 FROM automation_runs r WHERE r.automation_id=o.automation_id AND r.number=o.run_number)
    AND NOT EXISTS(SELECT 1 FROM automation_previews p WHERE p.id=o.preview_id)`).run(week);
  const oldOperations = db.prepare(`SELECT d.rowid,o.automation_id,o.run_number FROM automation_operation_data d
    JOIN automation_operations o ON o.id=d.operation_id WHERE o.at<? AND o.outcome<>'running'`).all(month);
  db.prepare(`DELETE FROM automation_operation_data WHERE operation_id IN (
    SELECT id FROM automation_operations WHERE at<? AND outcome<>'running')`).run(month);
  mark(oldOperations.filter(row => row.run_number !== null), 'run');
  mark(db.prepare(`DELETE FROM automation_run_data AS d WHERE d.saved_at<? AND EXISTS(
    SELECT 1 FROM automation_runs r WHERE r.automation_id=d.automation_id AND r.number=d.run_number AND r.finished_at IS NOT NULL)
    RETURNING automation_id,run_number`).all(month), 'run');
  mark(db.prepare(`DELETE FROM automation_signal_items AS i WHERE EXISTS(
    SELECT 1 FROM automation_runs r WHERE r.automation_id=i.automation_id AND r.number=i.run_number AND r.finished_at<?)
    RETURNING automation_id,run_number`).all(month), 'run');
  mark(db.prepare('UPDATE automation_task_inputs SET data = NULL WHERE saved_at<? AND data IS NOT NULL RETURNING task_id').all(month), 'task');
  const largeRows = db.prepare(`WITH payloads(kind,row_id,saved,bytes,finished) AS (
    SELECT 'run',d.rowid,d.saved_at,
      coalesce(length(CAST(d.event AS BLOB)),0)+coalesce(length(CAST(d.report AS BLOB)),0)+coalesce(length(CAST(d.returned AS BLOB)),0)+coalesce(length(CAST(d.output AS BLOB)),0),
      r.finished_at IS NOT NULL FROM automation_run_data d JOIN automation_runs r
      ON d.automation_id=r.automation_id AND d.run_number=r.number
    UNION ALL
    SELECT 'signal',i.rowid,r.last_at,length(CAST(i.item AS BLOB)),r.finished_at IS NOT NULL
      FROM automation_signal_items i JOIN automation_runs r ON i.automation_id=r.automation_id AND i.run_number=r.number
    UNION ALL
    SELECT 'operation',d.rowid,o.at,length(CAST(d.data AS BLOB)),o.outcome<>'running'
      FROM automation_operation_data d JOIN automation_operations o ON o.id=d.operation_id
    UNION ALL
    SELECT 'preview',rowid,at,length(CAST(event AS BLOB))+coalesce(length(CAST(result AS BLOB)),0),attempt IS NULL
      FROM automation_previews
    UNION ALL
    SELECT 'task',rowid,saved_at,length(CAST(data AS BLOB)),1 FROM automation_task_inputs WHERE data IS NOT NULL
  ), ranked AS (
    SELECT kind,row_id,bytes,finished,sum(bytes) OVER () AS total,
      coalesce(sum(CASE WHEN finished THEN bytes ELSE 0 END)
        OVER (ORDER BY saved,kind,row_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS released FROM payloads
  ) SELECT kind,row_id FROM ranked WHERE finished AND bytes>0 AND total-released>?`).all(STORAGE_BYTES);
  const rowsFor = (kind: string) => JSON.stringify(largeRows.filter(row => row.kind === kind).map(row => row.row_id));
  if (largeRows.length) {
    mark(db.prepare('DELETE FROM automation_run_data WHERE rowid IN (SELECT value FROM json_each(?)) RETURNING automation_id,run_number')
      .all(rowsFor('run')), 'run');
    mark(db.prepare('DELETE FROM automation_signal_items WHERE rowid IN (SELECT value FROM json_each(?)) RETURNING automation_id,run_number')
      .all(rowsFor('signal')), 'run');
    const operations = db.prepare(`SELECT o.automation_id,o.run_number FROM automation_operation_data d JOIN automation_operations o ON o.id=d.operation_id
      WHERE d.rowid IN (SELECT value FROM json_each(?)) AND o.run_number IS NOT NULL`).all(rowsFor('operation'));
    db.prepare('DELETE FROM automation_operation_data WHERE rowid IN (SELECT value FROM json_each(?))').run(rowsFor('operation'));
    mark(operations, 'run');
    mark(db.prepare('DELETE FROM automation_previews WHERE rowid IN (SELECT value FROM json_each(?)) RETURNING automation_id')
      .all(rowsFor('preview')), 'preview');
    mark(db.prepare('UPDATE automation_task_inputs SET data = NULL WHERE rowid IN (SELECT value FROM json_each(?)) AND data IS NOT NULL RETURNING task_id')
      .all(rowsFor('task')), 'task');
  }
}
