/** Read-only public projection of the release Owner's saved facts. */
import type { UpdatePhase, UpdateStatus } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { lastChecked } from './update-discovery.js';
import { managedScope } from './update-operation.js';
import { completionFor, isNpmCandidate, isReplaceableAutomaticOperation, observeUpdate, replaceableUpdate } from './update-record.js';
import { updateRuntime } from './update-runtime.js';
import { automaticUpdatesEnabled, readUpdatePolicy } from './update-settings.js';
import { allowsAutomaticOperation, checkOverdue, sameVersion, versionKey, waitingOver24h } from './update-policy.js';
import { newerNpmVersion } from './npm-registry.js';
import { readUpdateRuns, updateRequiresNoRuns } from './update-execution.js';

export function updateStatus(workspace: string, now = Date.now(), webBuild: string | null = null): UpdateStatus {
  if (!updateRuntime(workspace)) return { kind: 'unmanaged' };
  let scope: ReturnType<typeof managedScope>;
  try { scope = managedScope(workspace); }
  catch (cause) { throw new Problem(PROBLEM_CODE.unavailable, 'Update state could not be read', undefined, { reason: { kind: 'update_state_unreadable' }, cause }); }
  const automatic = automaticUpdatesEnabled(readUpdatePolicy(scope.releases));
  const { state, journal, releases, current } = scope, op = state.operation;
  const offer = state.offer?.expectedActive === current ? state.offer : null;
  const progress = op ? observeUpdate(releases, op, journal) : state.lastResult?.result;
  const version = op?.candidate.exactVersion ?? state.lastResult?.version ?? null;
  const lastCompletion = op && progress === 'committed' ? completionFor(op, webBuild) : state.lastCompletion;
  const status = (phase: UpdatePhase): UpdateStatus => ({
    kind: 'managed', automatic, phase, completion: lastCompletion, checkOverdue: checkOverdue(state.unreachableSince, now),
    checkedAt: lastChecked(releases),
  });
  const attention = (opId: string | null) => status({ kind: 'attention', opId, version });
  const available = (candidate: NonNullable<typeof offer>, requiresNoRuns: boolean) => ({
    candidateId: candidate.candidateId, version: candidate.exactVersion, requiresNoRuns,
    runs: requiresNoRuns ? readUpdateRuns(workspace).runs : 0,
  });
  function offered(): UpdateStatus {
    if (!offer) return status({ kind: 'current' });
    const suppressed = state.suppressedFailure;
    if (suppressed && sameVersion(suppressed.key, versionKey(offer)))
      return status({ kind: 'failed', candidateId: offer.candidateId, version: offer.exactVersion, category: suppressed.category });
    return status({ kind: 'available', ...available(offer, updateRequiresNoRuns(workspace, offer.facts, current)) });
  }

  if (op) {
    const version = op.candidate.exactVersion;
    const replaceableAutomatic = isReplaceableAutomaticOperation(releases, op, journal);
    const allowed = allowsAutomaticOperation(op.origin, () => automatic);
    if (offer && newerNpmVersion(offer.exactVersion, version) && (replaceableAutomatic ||
        (progress === 'failed' || progress === 'unsupported') && replaceableUpdate(releases, op, journal))) return offered();
    switch (progress) {
      case 'fetching': case 'staged': case 'failed': {
        const candidate = op.candidate;
        if (progress === 'failed' && !(op.origin === 'auto' && op.failure?.category === 'network'))
          return status({ kind: 'failed', candidateId: candidate.candidateId, version, category: op.failure?.category ?? 'other',
            ...(op.origin === 'manual' && op.failure?.runConflict ? { runConflict: op.failure.runConflict } : {}) });
        if (progress === 'staged' && allowed && isNpmCandidate(candidate))
          return status({ kind: 'ready', ...available(candidate, op.requiresNoRuns),
            overdue: op.requiresNoRuns && waitingOver24h(op.stagedAt, now) });
        if (!allowed && isNpmCandidate(candidate))
          return status({ kind: 'available', ...available(candidate, op.requiresNoRuns) });
        return status({ kind: 'preparing', version });
      }
      case 'applying': case 'recovering': return status({ kind: progress, version });
      case 'waiting_runs': return status({ kind: 'recovering', version });
      case 'stopped':
        if (replaceableAutomatic && op.phase === 'fetching' && isNpmCandidate(op.candidate))
          return allowed ? status({ kind: 'preparing', version }) : status({ kind: 'available', ...available(op.candidate, op.requiresNoRuns) });
        return attention(op.opId);
      case 'unsupported': case 'recovered': return attention(op.opId);
    }
  }
  if (offer) return offered();
  if (progress === 'recovered') return attention(null);
  if (progress === 'withdrawn' && version !== null) return status({ kind: 'withdrawn', version });
  return status({ kind: 'current' });
}
