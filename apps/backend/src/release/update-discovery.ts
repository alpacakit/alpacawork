/** npm observation and local eligibility have separate clocks and a shared release decision lock. */
import { randomUUID } from 'node:crypto';
import { loadJournal, saveJournal, terminal, type SwitchJournal } from './journal.js';
import { observeNpmCandidate } from './npm-candidate.js';
import { readUpdateRecord, completedUpdate, replaceableUpdate, controllerAlive, saveUpdateRecord, updateTarget, type UpdateOperation } from './update-record.js';
import { acceptAutomaticUpdateLocked, currentRelease, managedScope, offerUpdateLocked, updateDecision } from './update-operation.js';
import { newerNpmVersion } from './npm-registry.js';
import { CandidateRejection, stable } from './npm-records.js';
import { readManifest } from './package-closure.js';
import { updateRuntime, type UpdateRuntime } from './update-runtime.js';
import { launchUpdateController } from './update-controller.js';
import { automaticUpdatesEnabled, readUpdatePolicy } from './update-settings.js';
import { acquisitionCategory, canAutoApply, observeQuiet, QUIET_MS, type QuietPeriod } from './update-policy.js';
import { prepareSwitch, SwitchRunsActive, switchNeedsNoRuns } from './switch.js';
import { readUpdateRuns } from './update-execution.js';
import type { inspectExecution } from '../runs/execution-control.js';
import { InstalledSkillsStore, bundledSkillSelection } from '@alpacawork/core/installed-skills';

export async function discoverUpdate(runtime: UpdateRuntime, signal?: AbortSignal): Promise<'deferred' | void> {
  const { releases } = runtime.place;
  const journal = loadJournal(runtime.place), state = readUpdateRecord(releases), op = state.operation;
  if (journal && !terminal(journal) || op && !completedUpdate(releases, op, journal) && !replaceableUpdate(releases, op, journal))
    return 'deferred';
  const current = currentRelease(releases);
  if (!current) return;
  const result = await observeNpmCandidate({ releases, candidateId: randomUUID(), expectedActive: current,
    registry: { ...runtime.registry, signal }, environment: runtime.environment });
  if (signal?.aborted) return;
  try {
    return updateDecision(releases, () => {
      const after = loadJournal(runtime.place);
      if (after && !terminal(after) || after?.opId !== journal?.opId || currentRelease(releases) !== current)
        return 'deferred';
      if (result.ok) {
        offerUpdateLocked(releases, newerNpmVersion(result.value.exactVersion, readManifest(current).version) ? result.value : null, after);
      } else if (acquisitionCategory(result.error.cause ?? result.error.kind, result.error.httpStatus) === 'network') {
        const observed = readUpdateRecord(releases);
        if (observed.unreachableSince === null) {
          observed.unreachableSince = new Date().toISOString();
          saveUpdateRecord(releases, observed);
        }
      }
    });
  } catch (error) {
    if (error instanceof CandidateRejection && error.kind === 'operation_busy') return 'deferred';
    throw error;
  }
}

type MonitorOptions = {
  accepting: () => boolean;
  awayIn: () => number;
  ordered: <T>(work: () => T | Promise<T>) => Promise<T>;
  report: (error: unknown) => void;
};
type Reservation = { kind: 'deferred' | 'reserved' };

/** This instance owns the monotonic quiet observation for one serve generation. */
export function monitorUpdates(workspace: string, options: MonitorOptions) {
  const cancellation = new AbortController();
  const HOUR = 3_600_000, RETRY_LOCAL = 5_000, RETRY_CHECK = 60_000;
  let observation: Promise<void> | null = null, local: Promise<void> | null = null;
  let checkTimer: ReturnType<typeof setTimeout> | undefined, localTimer: ReturnType<typeof setTimeout> | undefined;
  let quiet: QuietPeriod = null, quietOperation: string | null = null, retryNetwork = false;
  let watching = true, scheduled = false;
  let localFault: unknown;

  function eligibility(op: UpdateOperation, facts: ReturnType<typeof readUpdateRuns>, requiresNoRuns = op.requiresNoRuns) {
    const now = performance.now();
    if (quietOperation !== op.opId) { quiet = null; quietOperation = op.opId; }
    quiet = observeQuiet(quiet, facts.sequence, Math.max(facts.runs, facts.stops), now);
    const awayIn = options.awayIn();
    const quietForMs = quiet ? now - quiet.since : 0;
    const wait = requiresNoRuns ? quiet ? QUIET_MS - quietForMs : RETRY_LOCAL : 0;
    return {
      apply: facts.stops === 0 && canAutoApply({ away: awayIn === 0, requiresNoRuns, runs: facts.runs, quietForMs }),
      delay: Math.max(facts.stops ? RETRY_LOCAL : 0, awayIn, wait),
    };
  }

  function schedule(delayMs: number) {
    if (cancellation.signal.aborted || !Number.isFinite(delayMs)) return;
    clearTimeout(localTimer);
    localTimer = setTimeout(evaluate, Math.max(0, delayMs));
    localTimer.unref();
  }

  function evaluate() {
    if (cancellation.signal.aborted || !options.accepting()) return;
    if (local) { scheduled = true; return; }
    local = options.ordered(() => {
      const runtime = updateRuntime(workspace);
      if (!runtime) { watching = false; return; }
      const { releases } = runtime.place;
      const result = updateDecision(releases, () => {
        const scope = managedScope(workspace), { state, journal } = scope;
        if (journal && !terminal(journal)) return null;
        const accepted = acceptAutomaticUpdateLocked(scope, retryNetwork);
        retryNetwork = false;
        const op = accepted ?? state.operation;
        if (!op || completedUpdate(releases, op, journal) || op.phase === 'failed') return null;
        if (op.origin === 'auto' && !automaticUpdatesEnabled(readUpdatePolicy(releases))) return null;
        if (controllerAlive(op)) return { delay: 1000 };
        if (op.phase === 'fetching' || op.origin === 'manual') return { opId: op.opId };
        const gate = eligibility(op, readUpdateRuns(workspace, op.requiresNoRuns));
        return gate.apply ? { opId: op.opId } : { delay: gate.delay };
      });
      watching = result !== null;
      localFault = undefined;
      if (result && 'opId' in result && result.opId) {
        void launchUpdateController(workspace, result.opId).catch(options.report);
        schedule(1000);
      } else if (result && 'delay' in result && result.delay !== undefined) schedule(result.delay);
    }).catch(error => {
      if (!(error instanceof CandidateRejection && error.kind === 'operation_busy') &&
          !cancellation.signal.aborted && String(error) !== String(localFault)) {
        localFault = error;
        options.report(error);
      }
      schedule(RETRY_LOCAL);
    }).finally(() => {
      local = null;
      if (scheduled) { scheduled = false; schedule(0); }
    });
  }

  function reconcile() {
    watching = true;
    if (local) scheduled = true;
    else schedule(0);
  }

  function check(): Promise<void> {
    if (observation) return observation;
    if (cancellation.signal.aborted) return Promise.resolve();
    clearTimeout(checkTimer);
    let nextCheck = HOUR;
    observation = Promise.resolve().then(async () => {
      const runtime = updateRuntime(workspace);
      if (!runtime) return;
      if (await discoverUpdate(runtime, cancellation.signal) === 'deferred') nextCheck = RETRY_CHECK;
      else { retryNetwork = true; reconcile(); }
    }).catch(options.report).finally(() => {
      observation = null;
      if (!cancellation.signal.aborted) {
        checkTimer = setTimeout(() => void check(), nextCheck);
        checkTimer.unref();
      }
    });
    return observation;
  }

  function reserve(opId: string, inspect: () => ReturnType<typeof inspectExecution> & { sequence: number }): Reservation {
    const runtime = updateRuntime(workspace);
    if (!runtime || cancellation.signal.aborted || !options.accepting()) return { kind: 'deferred' };
    const { releases } = runtime.place;
    const defer = (): Reservation => {
      quiet = null;
      schedule(RETRY_LOCAL);
      return { kind: 'deferred' };
    };
    try {
      return updateDecision(releases, () => {
        const { state, journal, current } = managedScope(workspace);
        if (journal?.opId === opId && journal.phase === 'prepared') return { kind: 'reserved' };
        const op = state.operation;
        if (!op || op.opId !== opId || op.origin !== 'auto' || op.phase !== 'staged' ||
            !controllerAlive(op) || !replaceableUpdate(releases, op, journal)) return defer();
        if (current !== op.candidate.expectedActive || !automaticUpdatesEnabled(readUpdatePolicy(releases))) return defer();
        const receipt = new InstalledSkillsStore(runtime.writer.root).read()?.receipt;
        if (op.skills.root !== runtime.writer.root || receipt?.state !== 'complete' ||
            stable(bundledSkillSelection(receipt.skills.map(skill => skill.name))) !== stable(op.skills.place))
          throw new Error('Installed skills changed after the update was authorized');

        const execution = inspect();
        const requiresNoRuns = switchNeedsNoRuns(execution, op.candidate.facts, current) !== null;
        const pending = Math.max(execution.unfinishedRuns.length, execution.contractUsers.length);
        if (op.requiresNoRuns !== requiresNoRuns) {
          op.requiresNoRuns = requiresNoRuns;
          saveUpdateRecord(releases, state);
        }
        if (!eligibility(op, { runs: pending, sequence: execution.sequence, stops: execution.unpublishedStops }, requiresNoRuns).apply)
          return defer();
        let prepared: SwitchJournal;
        try { prepared = prepareSwitch(runtime.place, updateTarget(releases, op), current, journal, opId, execution); }
        catch (error) { if (error instanceof SwitchRunsActive) return defer(); throw error; }
        saveJournal(runtime.place, prepared);
        return { kind: 'reserved' };
      });
    } catch (error) {
      if (error instanceof CandidateRejection && error.kind === 'operation_busy') return defer();
      throw error;
    }
  }

  void check();
  schedule(0);
  return {
    check, reserve, reconcile, changed: () => { if (watching) reconcile(); },
    async close() {
      cancellation.abort();
      clearTimeout(checkTimer);
      clearTimeout(localTimer);
      await observation;
    },
  };
}
