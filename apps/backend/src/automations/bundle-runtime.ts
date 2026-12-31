import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ProgramCaller } from './program-credentials.js';
import { setTimeout as pause } from 'node:timers/promises';
import { AUTOMATION_VALUE_SECONDS, automationOperations, automationProgramPreviewSchema, automationReturnedValue, automationTrialPreviewSchema,
  automationValueRejectable, isBeforeEvent, type AutomationProgramPreview, type AutomationTrialPreview, type ProgramAutomationEvent,
  type ProgramBeforeEvent, type ProgramValue } from '@alpacawork/contract/automation-program';
import { hasCode, Problem, PROBLEM_CODE, redactRecord, redactSecrets } from '@alpacawork/core';
import { ControlStore, touch } from '@alpacawork/db';
import { savedTimeZone } from '../receiver/person-state.js';
import { restoreId } from '../release/journal.js';
import type { Caller } from '../control/authorize.js';
import type { TaskActor } from '@alpacawork/raw';
import { BundleFolder, type FolderSnapshot } from './bundle-folder.js';
import {
  bundleProject, bundleVersion, CONTRACT_CHANGED_MESSAGE, isCurrentAutomationContract, readBundleAutomation, runnableConfig,
  type BundleAutomation, type RunnableAutomationVersion, type RunnableConfig,
} from './bundle-store.js';
import {
  BACKGROUND_PARALLEL, backgroundRuns, bundleLimit, bundleRunRow, carriesValueSql, enqueueBundleRun, eventProject, eventReference, operationViews, readBundleEvent, readTrialFolderSnapshot, requestBundleStop, returnedView, safeBundleSettlement, settleBundleRun, touchBundleRun,
  type BundleSettlement, type DbRow, type RunKey,
  failRunningOperations,
} from './bundle-runs.js';
import { recoverAutomationBundle, runAutomationBundle, type BundleCallbacks, type BundleCompletion, type BundleIdentity, type ObservedBundleResult } from './bundle-process.js';
import { BUNDLE_CONDITION_MS, PhaseClock, bundleError, type BundleError, type BundleOutcome, type BundlePhase, type OperationCallOptions } from './bundle-ipc.js';
import { createBundleOperator, type BundleOperationContext, type OperatorDependencies } from './bundle-operations.js';
import { replacePreviewTaskIds } from './bundle-preview.js';
import { AUTOMATION_TASK_CREATE_OPERATIONS_SQL, isTaskCreateOperation } from './bundle-run-scope.js';
import { takes } from './passes.js';
import { Slots } from './slots.js';

const START_MS = 60_000, VALUE_PARALLEL = 4;
const SERVER_SHUTDOWN = Symbol('server shutdown');
type RunIdentity = { id: string; tokenDigest: string; generation: string; identity?: BundleIdentity; settlement?: BundleSettlement; cancelledAt?: number;
  /** A stop was tried and the process could not be confirmed gone. Only such a Run asks for attention. */
  stopUnconfirmed?: true };
type ClaimedRun = { key: RunKey; automation: BundleAutomation; version: RunnableAutomationVersion; workspaceTimezone: string;
  event: ProgramAutomationEvent; identity: RunIdentity; token: string; revision: number; trial: boolean;
  project: BundleOperationContext['project']; folderSnapshot: FolderSnapshot | null };

/** Why a value stopped waiting for an automation: its own limit, the limit for all of them together, or the user. */
export type ValueCut = 'value_timeout' | 'value_total_timeout' | 'passed_as_written';
/** What one automation did with a value. Without a new value, the value goes on as this automation received it. */
export type ValueOutcome = { state: 'returned'; value: ProgramValue } | { state: 'rejected'; reason: string }
  | { state: 'declined' } | { state: 'failed' | 'skipped'; kind: string };
export type ValueRequest = {
  automation: string; event: ProgramBeforeEvent;
  /** When all the automations together must be done with the value. */
  until: number;
  /** Aborted when the value must go on as it was written. */
  asWritten: AbortSignal;
  /** What the place the value goes to says against it, in the same words it refuses anything else with. */
  problem(db: DatabaseSync, value: ProgramValue): string | null;
  /** Called in the write that creates the run. */
  admitted(db: DatabaseSync, run: number): void;
};
/** The first outcome counts: what a program returns after its value was given up changes nothing. */
type ValueWait = Pick<ValueRequest, 'problem'> & { cut: ValueCut | null; decided: boolean; decide(outcome: ValueOutcome): void };

type Grant = { operate: BundleCallbacks['operate']; control: AbortController; stop: AbortSignal;
  receipts: Map<string, { fingerprint: string; result: Promise<unknown> }> };
type OrderedWrite = <T>(work: () => T | Promise<T>) => Promise<T>;

export function bundleNowWrite<T>(root: string, work: (db: DatabaseSync) => T): T {
  const control = new ControlStore(root);
  try { return control.write(work); } finally { control.close(); }
}
export function bundleNowRead<T>(root: string, work: (db: DatabaseSync) => T): T {
  const control = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try { return control.read(work); } finally { control.close(); }
}
const parseAttempt = (value: unknown): RunIdentity | null => typeof value === 'string' ? JSON.parse(value) : null;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const projectScope = (id: string | null, uuid: string | null) => id !== null && uuid !== null ? { id, uuid } : null;

function writeRunAttempt(db: DatabaseSync, key: RunKey, attempt: RunIdentity) {
  db.prepare('UPDATE automation_runs SET attempt=? WHERE automation_id=? AND number=?')
    .run(JSON.stringify(attempt), key.uuid, key.number);
}

function failedRun(error: BundleError, started: boolean, resolveCondition = started): BundleSettlement {
  return { state: 'failed', kind: error.code ?? 'program_failed', reason: error.message ?? undefined,
    failedPhase: started ? 'run' : 'condition', resolveCondition, error };
}

/** The value a program handed back, or why it cannot go on. */
export function passedValue(event: ProgramBeforeEvent, returned: NonNullable<BundleOutcome['returned']>,
  problem: (value: ProgramValue) => string | null = () => null): { value: ProgramValue } | { rejected: string } | { problem: string } {
  if ('rejected' in returned) return automationValueRejectable(event) ? returned
    : { problem: 'aw.reject() only works on a report, a question or a comment an AI writes. Return event.value to pass this on as it is' };
  const passed = automationReturnedValue(event, returned.value);
  const refused = 'value' in passed ? problem(passed.value) : null;
  return refused === null ? passed : { problem: refused };
}

const doneRun = (event: ProgramAutomationEvent, outcome: BundleOutcome, problem?: (value: ProgramValue) => string | null): BundleSettlement => {
  if (!outcome.returned || !isBeforeEvent(event)) return { state: 'done', resolveCondition: true, ...outcome.result };
  const passed = passedValue(event, outcome.returned, problem);
  return 'problem' in passed
    ? { ...failedRun({ code: null, message: passed.problem, file: null, line: null }, true), kind: 'value_invalid' }
    : { state: 'done', resolveCondition: true, returned: passed };
};

const cutValueRun = (cut: ValueCut): BundleSettlement => cut === 'value_timeout'
  ? { ...failedRun(bundleError('timeout'), true, false), kind: cut } : { state: 'skipped', kind: cut };

const valueOutcome = ({ state, kind, returned }: BundleSettlement): ValueOutcome =>
  returned ? 'rejected' in returned ? { state: 'rejected', reason: redactSecrets(returned.rejected) } : { state: 'returned', value: returned.value as ProgramValue }
    : kind === 'condition_rejected' ? { state: 'declined' } : { state: state === 'failed' ? state : 'skipped', kind: kind ?? state };

/** How a run ends when it is cut short. One whose result is already recorded keeps it, and only its background work was lost. */
function cutShortRun(row: DbRow, cause: 'interrupted' | 'cancelled' | 'timeout'): BundleSettlement {
  if (row.finished_at !== null) return { state: 'done', kind: `background_${cause}` };
  // Its value has gone on without it, and that alpacawork restarted says nothing against the automation.
  if (row.carries_value === 1 && cause === 'interrupted') return { state: 'skipped', kind: 'restarted' };
  const started = row.run_started_at !== null;
  if (cause === 'cancelled') return { state: started ? 'stopped' : 'skipped', kind: cause, reason: 'The automation was stopped' };
  return failedRun(bundleError(cause), started, cause === 'timeout' && started);
}

type PreviewSummaryOperation = Pick<ReturnType<typeof operationViews>[number], 'name' | 'replaced' | 'outcome' | 'result' | 'input'>;

function previewSummary(summary: string | undefined, operations: readonly PreviewSummaryOperation[]): string | null {
  if (summary === undefined) return null;
  const titles = new Map<string, string>();
  for (const { name, replaced, outcome, result, input } of operations) {
    if (!isTaskCreateOperation(name) || !replaced || outcome !== 'done') continue;
    const id = result && typeof result === 'object' && 'taskId' in result ? result.taskId : null;
    const title = input && typeof input === 'object' && 'title' in input ? input.title : null;
    if (typeof id === 'string' && typeof title === 'string') titles.set(id, title);
  }
  const composed = replacePreviewTaskIds(redactSecrets(summary), titles);
  return redactSecrets(composed);
}

const previewWrites = JSON.stringify(Object.entries(automationOperations).filter(([, spec]) => spec.write).map(([name]) => name));

function trialOperations(db: DatabaseSync, previewId: string) {
  return db.prepare(`SELECT o.name,o.code,o.outcome,o.duration_ms,
      CASE WHEN o.name = 'agent.run' THEN o.model END AS model,
      CASE WHEN o.name = 'agent.run' THEN o.cost_usd END AS cost,
      o.target ->> '$.task' AS task, o.target ->> '$.name' AS destination, o.target ->> '$.host' AS host,
      d.data ->> '$.input.title' AS title, coalesce(d.data ->> '$.input.instruction', d.data ->> '$.input.prompt') AS instruction,
      d.data -> '$.input.ai' AS ai,
      d.data ->> '$.result.status' AS http_status,
      CASE WHEN o.name IN (${AUTOMATION_TASK_CREATE_OPERATIONS_SQL}) THEN d.data ->> '$.result.taskId' END AS preview_task
    FROM automation_operations o LEFT JOIN automation_operation_data d
      ON d.operation_id=CASE WHEN o.name IN (SELECT value FROM json_each($writes)) THEN o.id END
    WHERE o.preview_id=$preview AND (o.name = 'agent.run' OR json_extract(d.data,'$.replaced')=1)
    ORDER BY o.ordinal,o.id`).all({ $preview: previewId, $writes: previewWrites });
}

/** Each content address is immutable. Publish the ESM tree only after every file is written. */
export async function materializeBundle(root: string, version: Pick<RunnableAutomationVersion, 'digest' | 'files'>): Promise<string> {
  const parent = join(root, '.automations'), destination = join(parent, version.digest), entry = join(destination, 'main.ts');
  const completeBundle = async () => (await lstat(destination)).isDirectory() && (await lstat(entry)).isFile();
  try {
    if (await completeBundle()) return entry;
    throw new Error('The automation bundle cache has an unexpected entry');
  } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(parent, '.bundle-'));
  const directories = new Set([scratch]);
  const files: string[] = [];
  let published = false;
  try {
    const manifest = join(scratch, 'package.json');
    await writeFile(manifest, '{"type":"module"}\n', { mode: 0o400, flag: 'wx' });
    files.push(manifest);
    for (const { path, source } of version.files) {
      const parts = path.split('/'), file = parts.pop()!;
      let directory = scratch;
      for (const part of parts) {
        directory = join(directory, part);
        if (directories.has(directory)) continue;
        await mkdir(directory, { mode: 0o700 });
        directories.add(directory);
      }
      const target = join(directory, file);
      await writeFile(target, source, { mode: 0o400, flag: 'wx' });
      files.push(target);
    }
    for (const directory of directories) await chmod(directory, 0o500);
    try { await rename(scratch, destination); published = true; }
    catch (error) {
      // Windows can map a refused directory replacement to EPERM or EACCES. A concurrent publisher
      // must have installed a complete bundle at this content address before we can reuse it.
      const conflict = ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].some(code => hasCode(error, code));
      if (!conflict || !await completeBundle().catch(() => false)) throw error;
    }
    return entry;
  } finally {
    if (!published) {
      for (const directory of directories) await chmod(directory, 0o700).catch(() => {});
      for (const file of files) await chmod(file, 0o600).catch(() => {});
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

export class BundleRuntime {
  /** `slot` is given back once the program's result is recorded and only its background work goes on. */
  private readonly active = new Map<string, { stop: AbortController; work: Promise<void>; automation: string | null; slot: boolean }>();
  private readonly grants = new Map<string, Grant>();
  private readonly previewAbort = new Map<string, { stop: AbortController; automation: string | null; done: Promise<void> }>();
  /** Values have slots of their own, so that neither they nor the runs after an event keep each other waiting. */
  private readonly values = new Slots(VALUE_PARALLEL);
  private stopping = false;
  private loop: ReturnType<typeof setInterval> | undefined;
  private pumping: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(readonly root: string, readonly server: string, private readonly orderedWrite: OrderedWrite,
    private readonly operations: Omit<OperatorDependencies, 'clock'>) {}

  private conditionMs(): number {
    return this.operations?.timing?.conditionMs ?? BUNDLE_CONDITION_MS;
  }

  private write<T>(work: (db: DatabaseSync) => T) { return this.orderedWrite(() => bundleNowWrite(this.root, work)); }

  start() {
    if (this.loop) return;
    this.loop = setInterval(() => this.kick(), 250);
    this.loop.unref();
    this.kick();
  }

  kick() {
    if (this.pumping || this.stopping) return;
    this.pumping = this.pump().catch(error => console.error('Automation process scan failed', error)).finally(() => { this.pumping = undefined; });
  }

  close() {
    return this.closing ??= (async () => {
      this.stopping = true;
      clearInterval(this.loop);
      for (const item of this.active.values()) item.stop.abort(SERVER_SHUTDOWN);
      for (const { stop } of this.previewAbort.values()) stop.abort();
      await this.pumping;
      await Promise.allSettled([...this.active.values()].map(item => item.work));
      await Promise.allSettled([...this.previewAbort.values()].map(item => item.done));
      await this.pump(true);
      const unconfirmed = bundleNowRead(this.root, db => db.prepare(`SELECT 1 FROM automation_runs WHERE attempt IS NOT NULL
        UNION ALL SELECT 1 FROM automation_previews WHERE result IS NULL AND attempt IS NOT NULL LIMIT 1`).get());
      if (unconfirmed) throw new Problem(PROBLEM_CODE.conflict, 'An automation process has not been confirmed stopped');
    })().catch(error => { this.closing = undefined; throw error; });
  }

  private isCurrent(db: DatabaseSync, run: ClaimedRun, phase?: BundlePhase): boolean {
    const row = bundleRunRow(db, run.key);
    const automation = readBundleAutomation(db, run.automation.id);
    const attempt = parseAttempt(row?.attempt);
    return !!row && row.phase !== 'stopping' && (!phase || phase === (row.phase === 'background' ? 'run' : row.phase))
      && !automation.deleted && run.identity.generation === restoreId(this.root)
      && attempt?.id === run.identity.id && !attempt.settlement
      && (run.trial ? row.activation_epoch === automation.activationEpoch
        : automation.live !== null && row.activation_epoch === automation.activationEpoch);
  }

  /** `stopped` is left out while the process is still to be stopped: the outcome is saved first. */
  private recordOutcome(db: DatabaseSync, automation: BundleAutomation, key: RunKey, attempt: RunIdentity,
    outcome: BundleSettlement, stopped?: boolean): void {
    if (stopped) {
      settleBundleRun(db, this.root, automation, key.number, new Date(), outcome);
    } else {
      const row = bundleRunRow(db, key);
      const failedNow = stopped === false && !attempt.stopUnconfirmed;
      if (!failedNow && attempt.settlement && row?.phase === 'stopping' && row.reason_kind === (outcome.kind ?? null)) return;
      const settlement = attempt.settlement ?? safeBundleSettlement(outcome);
      db.prepare(`UPDATE automation_runs SET phase='stopping',reason_kind=?,attempt=?,version=version+1
        WHERE automation_id=? AND number=?`).run(settlement.kind ?? null,
        JSON.stringify({ ...attempt, settlement, ...(failedNow && { stopUnconfirmed: true }) }), key.uuid, key.number);
      touchBundleRun(db, automation, key.number);
    }
  }

  private slotted() { return [...this.active.values()].filter(item => item.slot); }

  private async pump(recoveryOnly = false) {
    let unknownStops = 0;
    const stalePreviews = bundleNowRead(this.root, db => db.prepare(`SELECT id,attempt FROM automation_previews
      WHERE result IS NULL AND attempt IS NOT NULL`).all());
    for (const row of stalePreviews) {
      const active = this.previewAbort.get(String(row.id));
      if (active) {
        if (JSON.parse(String(row.attempt)).phase === 'stopping') active.stop.abort();
        continue;
      }
      const attempt = parseAttempt(row.attempt);
      if (attempt?.identity && !await recoverAutomationBundle(attempt.identity)) { unknownStops++; continue; }
      await this.write(db => {
        const updated = db.prepare('UPDATE automation_previews SET attempt=NULL WHERE id=? AND attempt=?').run(row.id!, row.attempt!);
        if (updated.changes) failRunningOperations(db, { previewId: String(row.id) });
      });
    }
    const stale = bundleNowRead(this.root, db => db.prepare(`SELECT a.external_id,r.automation_id,r.number,r.attempt
      FROM automation_runs r JOIN automations a ON r.automation_id=a.id
      WHERE r.attempt IS NOT NULL ORDER BY r.at LIMIT 128`).all());
    for (const row of stale) {
      if (this.stopping && !recoveryOnly) return;
      const key = { uuid: String(row.automation_id), number: Number(row.number) };
      const marker = parseAttempt(row.attempt)!;
      const active = this.active.get(marker.id);
      if (active) {
        const valid = bundleNowRead(this.root, db => {
          const current = bundleRunRow(db, key);
          const automation = readBundleAutomation(db, String(row.external_id));
          return !!current && current.phase !== 'stopping' && !automation.deleted
            && current.activation_epoch === automation.activationEpoch;
        });
        if (!valid) active.stop.abort();
      } else {
        const stopped = !marker.identity || await recoverAutomationBundle(marker.identity);
        if (!stopped) unknownStops++;
        await this.write(db => {
          const current = bundleRunRow(db, key);
          const attempt = parseAttempt(current?.attempt);
          if (!current || attempt?.id !== marker.id) return;
          const automation = readBundleAutomation(db, String(row.external_id));
          const outcome = attempt.settlement ?? cutShortRun(current, attempt.cancelledAt !== undefined ? 'cancelled' : 'interrupted');
          this.recordOutcome(db, automation, key, attempt, outcome, stopped);
        });
      }
    }
    while (!this.stopping && this.slotted().length + this.previewAbort.size + unknownStops < 4) {
      const claim = await this.write(db => this.claim(db, new Date()));
      if (!claim || this.stopping) break;
      const stop = new AbortController();
      const work = this.execute(claim, stop.signal).catch(error => console.error('Automation run failed to settle', error))
        .finally(() => { this.active.delete(claim.identity.id); this.kick(); });
      this.active.set(claim.identity.id, { stop, work, automation: claim.automation.uuid, slot: true });
    }
  }

  private claim(db: DatabaseSync, now: Date): ClaimedRun | null {
    const rows = db.prepare(`SELECT a.external_id,r.automation_id,r.number FROM automation_runs r
      JOIN automations a ON a.id=r.automation_id WHERE r.state='running' AND r.attempt IS NULL AND r.phase='condition'
      ORDER BY r.at,a.number,r.number LIMIT 128`).all();
    for (const row of rows) {
      const automation = readBundleAutomation(db, String(row.external_id));
      const key = { uuid: automation.uuid, number: Number(row.number) };
      const candidate = bundleRunRow(db, key)!;
      const cancelled = automation.deleted || candidate.activation_epoch !== automation.activationEpoch;
      if (cancelled || now.getTime() - Date.parse(String(candidate.phase_started_at ?? candidate.at)) >= START_MS) {
        settleBundleRun(db, this.root, automation, key.number, now, { state: 'skipped', kind: cancelled ? 'cancelled' : 'start_wait_expired',
          reason: cancelled ? 'The automation was turned off' : 'No execution slot became available in time' });
        continue;
      }
      if (db.prepare(`SELECT 1 FROM automation_runs r WHERE automation_id=? AND state='running' AND attempt IS NOT NULL AND NOT ${carriesValueSql('r')}`).get(automation.uuid)
        || this.slotted().some(x => x.automation === automation.uuid)
        || [...this.previewAbort.values()].some(x => x.automation === automation.uuid)
        || db.prepare('SELECT 1 FROM automation_previews WHERE automation_id=? AND result IS NULL AND attempt IS NOT NULL').get(automation.uuid)) continue;
      const saved = bundleVersion(db, key.uuid, String(candidate.digest));
      if (!isCurrentAutomationContract(saved.contractVersion)) {
        settleBundleRun(db, this.root, automation, key.number, now, { state: 'skipped', kind: 'program_contract_changed', reason: CONTRACT_CHANGED_MESSAGE });
        continue;
      }
      const version = { ...saved, config: runnableConfig(this.root, saved.config) };
      const refusal = candidate.mode === 'live' ? bundleLimit(db, automation, version.config, now) : null;
      if (refusal) {
        settleBundleRun(db, this.root, automation, key.number, now, { state: 'skipped', ...refusal });
        continue;
      }
      return this.begin(db, automation, key, version, now);
    }
    return null;
  }

  /** Gives an admitted run its credential. The run keeps the time zones it starts with. */
  private begin(db: DatabaseSync, automation: BundleAutomation, key: RunKey, version: RunnableAutomationVersion, now: Date): ClaimedRun {
    const candidate = bundleRunRow(db, key)!, workspaceTimezone = savedTimeZone(this.root);
    const event = readBundleEvent(db, key);
    if (!event) throw new Error('An admitted automation has no event');
    const token = randomBytes(32).toString('hex');
    const identity = { id: randomUUID(), tokenDigest: digest(token), generation: restoreId(this.root) };
    const at = now.toISOString();
    db.prepare(`UPDATE automation_runs SET attempt=?,started_at=?,phase_started_at=?,version=version+1
      WHERE automation_id=? AND number=?`).run(JSON.stringify(identity), at, at, key.uuid, key.number);
    touchBundleRun(db, automation, key.number);
    const revision = candidate.activation_revision === null ? automation.revision : Number(candidate.activation_revision);
    // A queued run keeps the SDK project it had at admission, even if its task moves.
    const owner = candidate.project_task_id === null ? undefined
      : db.prepare('SELECT id, external_id FROM tasks WHERE id=?').get(candidate.project_task_id!);
    const project = owner ? { id: String(owner.external_id), uuid: String(owner.id) } : null;
    const trial = candidate.mode === 'trial';
    const folderSnapshot = trial ? readTrialFolderSnapshot(db, key) : null;
    return { key, automation, event, identity, token, version, workspaceTimezone, revision, trial, project, folderSnapshot };
  }

  /** Runs one automation on a value and answers as soon as the value can go on; the run may go on after that. Null: it is off by now. */
  async passValue(request: ValueRequest): Promise<ValueOutcome | null> {
    const { automation: id, event, asWritten } = request;
    const live = bundleNowRead(this.root, db => {
      const automation = readBundleAutomation(db, id);
      return automation.live === null ? null : bundleVersion(db, automation.uuid, automation.live).config;
    });
    if (live === null) return null;
    const from = Date.now(), stop = new AbortController();
    let answer!: (outcome: ValueOutcome) => void;
    const answered = new Promise<ValueOutcome>(resolve => { answer = resolve; });
    const over = new AbortController();
    const wait: ValueWait = { problem: request.problem, cut: null, decided: false, decide: outcome => {
      if (wait.decided) return;
      wait.decided = true;
      over.abort();
      answer(outcome);
    } };
    const cut = (reason: ValueCut) => {
      if (wait.decided) return;
      wait.cut = reason;
      wait.decide(valueOutcome(cutValueRun(reason)));
      stop.abort(reason);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitFor = ({ limits }: Pick<RunnableConfig, 'limits'>) => {
      clearTimeout(timer);
      const own = from + (limits.valueWithinSeconds ?? AUTOMATION_VALUE_SECONDS) * 1000, left = Math.min(own, request.until) - Date.now();
      const tooLong = () => cut(own <= request.until ? 'value_timeout' : 'value_total_timeout');
      if (left <= 0) tooLong(); else timer = setTimeout(tooLong, left);
    };
    waitFor(live);
    const passAsWritten = () => cut('passed_as_written');
    asWritten.addEventListener('abort', passAsWritten, { once: true });
    if (asWritten.aborted) passAsWritten();
    void answered.finally(() => { clearTimeout(timer); asWritten.removeEventListener('abort', passAsWritten); });

    const release = await this.values.take(over.signal);
    let finished!: () => void;
    const work = new Promise<void>(resolve => { finished = resolve; });
    let run: ClaimedRun | ValueOutcome | null;
    try {
      run = await this.write(db => {
        if (this.stopping) return { state: 'skipped' as const, kind: 'restarted' };
        const automation = readBundleAutomation(db, id), now = new Date();
        if (automation.deleted || automation.live === null) return null;
        const saved = bundleVersion(db, automation.uuid, automation.live);
        if (!isCurrentAutomationContract(saved.contractVersion)) return null;
        const version = { ...saved, config: runnableConfig(this.root, saved.config) };
        // The version may be a newer one than the value was sent to, with other filters.
        if (!takes(version.config, id, event)) return null;
        // And another time to wait, counted from when the value came to it.
        if (!wait.decided) waitFor(version.config);
        const refusal = wait.cut === 'value_timeout' ? { kind: 'start_wait_expired', reason: 'No execution slot became available in time' }
          : wait.cut ? { kind: wait.cut, reason: '' } : bundleLimit(db, automation, version.config, now);
        const { number } = enqueueBundleRun(db, this.root, automation, version.digest, event, 'live', now, refusal);
        request.admitted(db, number);
        if (refusal) return { state: 'skipped' as const, kind: refusal.kind };
        const claimed = this.begin(db, automation, { uuid: automation.uuid, number }, version, now);
        // Registered before the write ends, so that a scan never takes the run for one a stopped server left behind.
        this.active.set(claimed.identity.id, { stop, work, automation: automation.uuid, slot: false });
        return claimed;
      });
    } catch (error) {
      release?.();
      wait.decide({ state: 'skipped', kind: 'restarted' });
      throw error;
    }
    if (run === null || 'state' in run) {
      release?.();
      wait.decide(run ?? { state: 'declined' });
      return run;
    }
    const { id: attempt } = run.identity;
    void this.execute(run, stop.signal, wait, release ?? undefined).catch(error => {
      console.error('Automation run failed to settle', error);
      wait.decide({ state: 'failed', kind: 'program_start_failed' });
    }).finally(() => { release?.(); this.active.delete(attempt); finished(); this.kick(); });
    return answered;
  }

  private async execute(run: ClaimedRun, stop: AbortSignal, wait?: ValueWait, release?: () => void) {
    let result: BundleCompletion;
    let cwd: string | undefined;
    let refusal: { kind: string; reason: string } | null = null;
    const scopeProject = projectScope(run.automation.project, run.automation.projectUuid);
    const folder = new BundleFolder(this.root, run.project, scopeProject, run.automation, false, run.folderSnapshot);
    const checkTrial = (db: DatabaseSync) => {
      try { folder.checkTrial(db); return true; }
      catch (error) {
        if (error !== folder.trialConflict) throw error;
        return false;
      }
    };
    const clock = new PhaseClock();
    const timeoutMinutes = run.version.config.limits.timeoutMinutes ?? 10;
    const operate = createBundleOperator(this.root, {
      folder, project: run.project, scopeProject, automation: run.automation, config: run.version.config, workspaceTimezone: run.workspaceTimezone,
      event: run.event, target: { runNumber: run.key.number, revision: run.revision, digest: run.version.digest, trial: run.trial },
      permit: (db, phase) => this.isCurrent(db, run, phase),
    }, { ...this.operations, clock: clock.handle() });
    this.openGrant(run.identity.id, operate, stop);
    const saveCompletion = async (observed: ObservedBundleResult, stopped?: boolean) => {
      await this.write(db => {
        const row = bundleRunRow(db, run.key), attempt = parseAttempt(row?.attempt);
        if (!row || attempt?.id !== run.identity.id) return;
        const automation = readBundleAutomation(db, run.automation.id), started = row.run_started_at !== null;
        if (attempt.settlement) {
          this.recordOutcome(db, automation, run.key, attempt, { ...attempt.settlement, output: observed.outputTail }, stopped);
          return;
        }
        const { outcome } = observed;
        const done = (value: BundleSettlement) => { wait?.decide(valueOutcome(value)); return value; };
        const condition = outcome?.condition ? { run: outcome.condition.run, reason: redactSecrets(outcome.condition.reason) } : null;
        const finish = (value: BundleSettlement) =>
          this.recordOutcome(db, automation, run.key, attempt, { ...done(value), output: observed.outputTail, condition }, stopped);
        if (wait?.cut && row.finished_at === null) return finish(cutValueRun(wait.cut));
        // A user stop recorded before the process completed owns the outcome even if polling delivered it later.
        if (attempt.cancelledAt !== undefined && attempt.cancelledAt <= observed.completedAt) return finish(cutShortRun(row, 'cancelled'));
        if (observed.timedOut) return finish(cutShortRun(row, 'timeout'));
        if (observed.abortedBySignal)
          return finish(cutShortRun(row, stop.reason === SERVER_SHUTDOWN ? 'interrupted' : 'cancelled'));
        if (folder.trialConflict) return finish({ state: 'skipped', kind: 'conflict', reason: folder.trialConflict.message });
        if (refusal) return finish({ state: 'skipped', ...refusal, resolveCondition: true });
        if (outcome?.limit) return finish({ state: started ? 'stopped' : 'skipped', kind: 'limit:' + outcome.limit, reason: outcome.reason ?? 'Operation limit reached' });
        if (outcome?.state === 'skipped') return finish({ state: 'skipped', kind: 'condition_rejected', reason: outcome.reason ?? condition?.reason ?? 'Condition did not match', resolveCondition: true });
        const background = !observed.ended ? { kind: row.finished_at === null ? 'background_limit' : 'background_interrupted' }
          : observed.ended.error ? { kind: 'background_failed', reason: observed.ended.error.message ?? undefined, error: observed.ended.error } : {};
        if (outcome?.state === 'done') {
          const result = doneRun(run.event, outcome, wait && (value => wait.problem(db, value)));
          return finish(result.state === 'done' ? { ...result, ...background } : result);
        }
        return finish(failedRun(outcome?.error ?? bundleError('program_no_result'), started));
      });
    };
    try {
      cwd = await mkdtemp(join(this.root, '.automation-run-'));
      const entry = await materializeBundle(this.root, run.version);
      result = await runAutomationBundle({ entry, cwd, event: run.event, preview: false,
        timeoutMinutes, conditionMs: this.conditionMs(),
        token: run.token, server: this.server, restoreId: run.identity.generation }, {
        recordIdentity: identity => this.write(db => {
          const current = bundleRunRow(db, run.key);
          const attempt = parseAttempt(current?.attempt);
          if (current?.state !== 'running' || attempt?.id !== run.identity.id) throw new Error('Automation no longer active');
          // A stop can precede identification. Recovery still needs the identity of that process.
          writeRunAttempt(db, run.key, { ...attempt, identity });
        }),
        beforeImport: () => !stop.aborted && bundleNowRead(this.root, db =>
          this.isCurrent(db, run, 'condition') && checkTrial(db)),
        beforeRun: condition => this.write(db => {
          if (stop.aborted || !this.isCurrent(db, run, 'condition')) return { allowed: false, reason: 'The automation was stopped' };
          if (!checkTrial(db)) return { allowed: false, reason: folder.trialConflict!.message };
          const current = readBundleAutomation(db, run.automation.id), now = new Date();
          refusal = run.trial ? null : bundleLimit(db, current, run.version.config, now);
          if (refusal) return { allowed: false, reason: refusal.reason };
          const at = now.toISOString();
          db.prepare(`UPDATE automation_runs SET version=version+1,phase='run',phase_started_at=?,run_started_at=?,condition_result=?
            WHERE automation_id=? AND number=?`).run(at, at, condition ? JSON.stringify({ run: condition.run, reason: redactSecrets(condition.reason) }) : null,
            run.key.uuid, run.key.number);
          touchBundleRun(db, current, run.key.number);
          return { allowed: true };
        }),
        operate,
        returned: async outcome => {
          const goesOn = await this.write(db => {
            if (wait?.cut || !this.isCurrent(db, run, 'run') || backgroundRuns(db) >= BACKGROUND_PARALLEL) return false;
            const condition = outcome.condition && { run: outcome.condition.run, reason: outcome.condition.reason };
            const result = doneRun(run.event, outcome, wait && (value => wait.problem(db, value)));
            if (result.state !== 'done') return false;
            settleBundleRun(db, this.root, readBundleAutomation(db, run.automation.id), run.key.number, new Date(), { ...result, condition }, true);
            wait?.decide(valueOutcome(result));
            return true;
          });
          const active = this.active.get(run.identity.id);
          if (goesOn && active) { active.slot = false; release?.(); this.kick(); }
          return goesOn;
        },
        beforeStopping: outcome => saveCompletion(outcome),
      }, stop, undefined, clock);
    } catch {
      result = { stopped: true, abortedBySignal: stop.aborted, completedAt: Date.now(), timedOut: false, phase: 'condition', exitCode: null, signal: null, outputTail: [],
        outcome: { state: 'failed', condition: null, result: null, error: bundleError('program_start_failed') }, ended: { error: null } };
    } finally {
      await this.closeGrant(run.identity.id);
      if (cwd) await rm(cwd, { force: true, recursive: true }).catch(() => {});
    }

    await saveCompletion(result, result.stopped);
  }

  private openGrant(id: string, operate: BundleCallbacks['operate'], stop: AbortSignal) {
    const control = new AbortController();
    this.grants.set(id, { operate, control, stop: AbortSignal.any([stop, control.signal]), receipts: new Map() });
  }

  private async closeGrant(id: string) {
    const grant = this.grants.get(id);
    this.grants.delete(id);
    if (!grant) return;
    grant.control.abort();
    await Promise.allSettled([...grant.receipts.values()].map(receipt => receipt.result));
  }

  operate(
    caller: ProgramCaller,
    operationId: string,
    operation: Parameters<BundleCallbacks['operate']>[1],
    input: unknown,
    timeoutMs?: number,
  ) {
    const grant = this.grants.get(caller.attemptId);
    if (!grant || grant.stop.aborted) throw new Problem(PROBLEM_CODE.forbidden, 'Automation credential is not active');
    const fingerprint = digest(JSON.stringify([operation, input, timeoutMs ?? null]));
    const previous = grant.receipts.get(operationId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Operation ID belongs to a different operation');
      return previous.result;
    }
    if (grant.receipts.size >= 1000) throw new Problem(PROBLEM_CODE.conflict, 'The run reached its CLI operation limit');
    const options: OperationCallOptions = {
      id: operationId,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
    const result = Promise.resolve().then(() =>
      grant.operate(caller.stage === 'condition' ? 'condition' : 'run', operation, input, grant.stop, 0, options),
    );
    grant.receipts.set(operationId, { fingerprint, result });
    return result;
  }

  preview(project: string | null, automation: BundleAutomation | null, version: RunnableAutomationVersion, event: ProgramAutomationEvent,
    by: TaskActor, mode: 'trial', caller: Caller): Promise<AutomationTrialPreview>;
  preview(project: string | null, automation: BundleAutomation | null, version: RunnableAutomationVersion, event: ProgramAutomationEvent,
    by: TaskActor, mode: 'condition' | 'run', caller: Caller): Promise<AutomationProgramPreview>;
  async preview(project: string | null, automation: BundleAutomation | null, version: RunnableAutomationVersion, event: ProgramAutomationEvent,
    by: TaskActor, mode: 'trial' | 'condition' | 'run', caller: Caller) {
    const trial = mode === 'trial', executeRun = mode !== 'condition';
    const deadline = Date.now() + START_MS;
    const hasSlot = () => bundleNowRead(this.root, db => {
      const attempts = db.prepare(`SELECT automation_id FROM automation_runs r WHERE state='running' AND attempt IS NOT NULL AND NOT ${carriesValueSql('r')}`).all();
      const previews = db.prepare("SELECT id,automation_id FROM automation_previews WHERE result IS NULL AND attempt IS NOT NULL").all()
        .filter(row => !this.previewAbort.has(String(row.id)));
      return attempts.length + previews.length + this.previewAbort.size < 4 && (!automation ||
        ![...attempts, ...previews].some(row => row.automation_id === automation.uuid) &&
        ![...this.previewAbort.values()].some(row => row.automation === automation.uuid));
    });
    while (!this.stopping && !hasSlot()) {
      if (Date.now() >= deadline) throw new Problem(PROBLEM_CODE.busy, 'No automation execution slot became available in time', undefined,
        { reason: { kind: 'automation_slot_unavailable' } });
      await pause(100);
    }
    if (this.stopping) throw new Problem(PROBLEM_CODE.unavailable, 'The workspace is closing', undefined,
      { reason: { kind: 'server_closing' } });
    const uuid = randomUUID(), stop = new AbortController(), token = randomBytes(32).toString('hex');
    const generation = restoreId(this.root);
    const attempt = { tokenDigest: digest(token), generation, by, phase: 'condition' };
    let finished!: () => void;
    const done = new Promise<void>(resolve => { finished = resolve; });
    this.previewAbort.set(uuid, { stop, automation: automation?.uuid ?? null, done });
    let cwd: string | undefined;
    try {
      const at = new Date().toISOString();
      const { projectUuid, operationProject } = await this.write(db => {
        if (trial && automation) {
          const current = readBundleAutomation(db, automation.id);
          if (current.deleted || current.latest !== version.digest) throw new Problem(PROBLEM_CODE.conflict, 'Automation version changed', undefined,
            { reason: { kind: 'automation_changed' } });
        }
        const projectUuid = project === null ? null : bundleProject(db, project);
        db.prepare('INSERT INTO automation_previews(id,project_task_id,automation_id,digest,event,attempt,at) VALUES (?,?,?,?,?,?,?)')
          .run(uuid, projectUuid, automation?.uuid ?? null, version.digest, JSON.stringify(event), JSON.stringify(attempt), at);
        const operationProject = project !== null && projectUuid !== null ? { id: project, uuid: projectUuid }
          : eventProject(db, event);
        return { projectUuid, operationProject };
      });
      const entry = await materializeBundle(this.root, version);
      cwd = await mkdtemp(join(this.root, '.automation-preview-'));
      const permit: BundleOperationContext['permit'] = (db, phase) => !stop.signal.aborted && generation === restoreId(this.root) &&
        !!db.prepare("SELECT 1 FROM automation_previews WHERE id=? AND result IS NULL AND json_extract(attempt,'$.phase')=?").get(uuid, phase)
        && (!automation || !readBundleAutomation(db, automation.id).deleted);
      const scopeProject = projectScope(project, projectUuid);
      const folder = new BundleFolder(this.root, operationProject, scopeProject, automation, true);
      const clock = new PhaseClock();
      const timeoutMinutes = version.config.limits.timeoutMinutes ?? 10;
      const operate = createBundleOperator(this.root, {
        project: operationProject, scopeProject, automation, config: version.config, workspaceTimezone: savedTimeZone(this.root), event, target: { previewId: uuid, caller }, permit, folder,
      }, { ...this.operations, clock: clock.handle() });
      this.openGrant(uuid, operate, stop.signal);
      const result = await runAutomationBundle({ entry, cwd, event, preview: true, previewRun: executeRun,
        timeoutMinutes, conditionMs: this.conditionMs(),
        token, server: this.server, restoreId: generation }, {
        recordIdentity: identity => this.write(db => {
          db.prepare("UPDATE automation_previews SET attempt=json_set(attempt,'$.identity',json(?)) WHERE id=?").run(JSON.stringify(identity), uuid);
        }),
        beforeImport: () => bundleNowRead(this.root, db => permit(db, 'condition')),
        beforeRun: () => this.write(db => {
          if (!executeRun || !permit(db, 'condition')) return { allowed: false };
          db.prepare("UPDATE automation_previews SET attempt=json_set(attempt,'$.phase','run','$.ran',1) WHERE id=?").run(uuid);
          return { allowed: true };
        }),
        operate,
      }, stop.signal, undefined, clock);
      await this.closeGrant(uuid);
      if (!result.stopped) throw new Problem(PROBLEM_CODE.conflict, 'Waiting to confirm the preview stopped', undefined,
        { reason: { kind: 'automation_preview_stopping' } });
      const preview = await this.write(db => {
        const outcome = result.outcome, decision = outcome?.condition;
        const returned = result.timedOut || !outcome?.returned || !isBeforeEvent(event) ? undefined : passedValue(event, outcome.returned);
        const unfit = returned && 'problem' in returned ? { code: null, message: redactSecrets(returned.problem), file: null, line: null } : null;
        const passed = returnedView(returned && !('problem' in returned) ? returned : undefined);
        const state = result.timedOut || unfit ? 'failed' : outcome?.state ?? 'failed';
        const error = result.timedOut ? bundleError('timeout')
          : unfit ?? outcome?.error ?? result.ended?.error ?? (state === 'failed' ? bundleError(result.abortedBySignal ? 'interrupted' : 'program_no_result') : null);
        const common = {
          hash: digest(JSON.stringify([uuid, projectUuid, version.digest, event])),
          ran: db.prepare("SELECT json_extract(attempt,'$.ran') AS ran FROM automation_previews WHERE id=?").get(uuid)?.ran === 1,
          condition: decision ? { run: decision.run, reason: redactSecrets(decision.reason) } : null,
        };
        const save = db.prepare('UPDATE automation_previews SET result=?,attempt=NULL WHERE id=?');
        if (trial) {
          const rows = trialOperations(db, uuid);
          const replaced = rows.filter(row => row.name !== 'agent.run');
          const summaryOperations = replaced.map(row => ({
            name: String(row.name), replaced: true, outcome: row.outcome, input: { title: row.title }, result: { taskId: row.preview_task },
          }));
          const view = automationTrialPreviewSchema.parse({
            ...common,
            ...(isBeforeEvent(event) && { received: event.value }),
            intents: replaced.map(row => ({
              name: row.name, code: row.code, outcome: row.outcome,
              target: row.task === null && row.destination === null ? null : { task: row.task, name: row.destination, host: row.host },
              input: { title: row.title, instruction: row.instruction, ai: typeof row.ai === 'string' ? JSON.parse(row.ai) : null },
              httpStatus: row.http_status,
              request: row.name === 'tasks.create' ? false : (row.name === 'tasks.createAndRequest' || row.name === 'tasks.request') ? true : null,
            })),
            judgments: rows.filter(row => row.name === 'agent.run').map(row => ({
              result: null,
              usage: { model: row.model, costUsd: row.cost }, durationMs: row.duration_ms,
            })),
            outcome: { state, summary: previewSummary(outcome?.result?.summary, summaryOperations),
              error: error && { code: error.code, message: error.message }, ...passed },
          });
          // A trial is used for execution confirmation and is never published as the overview's saved preview.
          save.run(JSON.stringify({ trial: true, hash: view.hash,
            condition: view.condition && { run: view.condition.run }, outcome: { state }, folderSnapshot: folder.snapshot() }), uuid);
          return view;
        }
        const records = operationViews(db, { previewId: uuid });
        const operations = records.map(({ ordinal: _ordinal, at: _at, durationMs: _duration,
          taskState: _taskState, usage, ...operation }) => ({ ...operation, usage: usage && { model: usage.model, costUsd: usage.costUsd } }));
        const full = automationProgramPreviewSchema.parse({
          ...common, at, by, event: eventReference(event), operations,
          outcome: { state, summary: previewSummary(outcome?.result?.summary, records),
            report: outcome?.result?.report ?? null, notify: !!outcome?.result?.notify, error, ...redactRecord(passed) as typeof passed },
        });
        save.run(JSON.stringify({ ...full, folderSnapshot: folder.snapshot() }), uuid);
        if (automation) touch(db, { kind: 'automation', id: automation.id });
        return full;
      });
      if (!trial && executeRun && preview.condition?.run === false)
        throw new Problem(PROBLEM_CODE.conflict, 'The condition declined the event', preview,
          { reason: { kind: 'automation_condition_declined' } });
      return preview;
    } finally {
      await this.closeGrant(uuid);
      this.previewAbort.delete(uuid);
      try { if (cwd) await rm(cwd, { force: true, recursive: true }); }
      finally { finished(); }
    }
  }
}

export function stopBundleRun(db: DatabaseSync, root: string, automation: BundleAutomation, requestedNumber: number, version: number, now: Date) {
  const row = bundleRunRow(db, { uuid: automation.uuid, number: requestedNumber });
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Automation run does not exist', undefined,
    { reason: { kind: 'automation_run_does_not_exist' } });
  const number = Number(row.number);
  if (row.version !== version || row.finished_at !== null && row.phase === null) throw new Problem(PROBLEM_CODE.conflict, 'The run changed; read it again', undefined,
    { reason: { kind: 'automation_run_changed' } });
  if (row.phase === 'stopping') return null;
  if (!row.attempt) return settleBundleRun(db, root, automation, number, now, cutShortRun(row, 'cancelled'));
  requestBundleStop(db, automation, now, number);
  return null;
}
