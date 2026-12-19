import type { DatabaseSync } from 'node:sqlite';
import type { HistoryEntry } from '@alpacawork/contract';
import { runNumber } from '@alpacawork/contract/run';
import { recordGitHistory } from '../control/change-history.js';
import { commitTitle, pullRequestReference } from '../git-references.js';
import type { RunGitObservation } from './git-evidence.js';

export type RunGitHistoryBatchItem = {
  runId: string;
  observations: RunGitObservation[];
  snapshot?: string | null;
};
export type RunGitHistoryBatch = RunGitHistoryBatchItem[];

export type RunGitAction = Extract<HistoryEntry['action'], 'committed' | 'created' | 'merged'>;

export function runGitAction(observation: Pick<RunGitObservation, 'git'>): RunGitAction {
  if (observation.git.type === 'commit') return 'committed';
  return observation.git.status === 'merged' ? 'merged' : 'created';
}

/** Stable identity of one observed Git occurrence in one Run; creation and merge of the same PR differ. */
export function runGitSourceKey(runId: string, observation: Pick<RunGitObservation, 'git'>): string {
  return `run-git:${runId}:${runGitAction(observation)}:${observation.git.ref}`;
}

function runActor(role: string | null): string {
  if (role === 'coordinator') return 'coordinator';
  if (role === 'automation') return 'automation';
  return 'run';
}

function titleOf(observation: RunGitObservation): string {
  if (observation.title) return observation.title;
  const { git } = observation;
  return git.type === 'commit' ? commitTitle(git.ref) : pullRequestReference(git.ref).title;
}

/**
 * Record successful Git occurrences collected from ended Runs. Runs and step evidence are the only sources: no
 * analysis row, recalculation or analysis period decides whether an observation is kept. Re-ingesting the same
 * observation is suppressed by its stable source key.
 */
export function recordRunGitHistory(db: DatabaseSync, batch: readonly RunGitHistoryBatchItem[]): void {
  if (!db.isTransaction) throw new Error('Recording Run Git references requires a write transaction');
  const readRun = db.prepare(`SELECT task_id, json_extract(record,'$.role') AS role,
    json_extract(record,'$.ended_at') AS ended_at, json_extract(record,'$.started_at') AS started_at
    FROM runs WHERE id=?`);
  const readScope = db.prepare(`SELECT t.external_id AS task, p.external_id AS project
    FROM tasks t JOIN tasks p ON p.id=coalesce(t.project_task_id,t.id) WHERE t.external_id=?`);
  const saveObservation = db.prepare(`INSERT INTO run_git_observations(run_id,snapshot)
    SELECT id,? FROM runs WHERE id=?
    ON CONFLICT(run_id) DO UPDATE SET snapshot=excluded.snapshot
    WHERE run_git_observations.snapshot IS NOT excluded.snapshot`);
  for (const item of batch) {
    const id = runNumber(item.runId);
    const snapshot = item.snapshot ?? null;
    if (!item.observations.length) {
      if (snapshot !== null) saveObservation.run(snapshot, id);
      continue;
    }
    const run = readRun.get(id);
    if (!run) continue;
    let task: string | null = null, project: string | null = null;
    if (typeof run.task_id === 'string') {
      const scope = readScope.get(run.task_id);
      if (scope) {
        task = String(scope.task);
        project = String(scope.project);
      }
    }
    const actor = runActor(typeof run.role === 'string' ? run.role : null);
    const fallback = Date.parse(String(run.ended_at ?? run.started_at ?? ''));
    const fallbackAt = Number.isFinite(fallback) ? Math.trunc(fallback) : Date.now();
    for (const observation of item.observations) {
      const parsed = observation.at === null ? null : Date.parse(observation.at);
      recordGitHistory(db, {
        at: parsed !== null && Number.isFinite(parsed) ? Math.trunc(parsed) : fallbackAt,
        project,
        actor,
        task,
        title: titleOf(observation),
        git: observation.git,
        sourceKey: runGitSourceKey(item.runId, observation),
        action: runGitAction(observation),
      });
    }
    if (snapshot !== null) saveObservation.run(snapshot, id);
  }
}
