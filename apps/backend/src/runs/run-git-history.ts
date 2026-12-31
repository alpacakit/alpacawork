import type { DatabaseSync } from 'node:sqlite';
import { runNumber } from '@alpacawork/contract/run';
import { recordGitReference } from '../control/change-history-record.js';
import type { RunGitObservation } from './git-evidence.js';

export type RunGitHistoryBatchItem = {
  runId: string;
  observations: RunGitObservation[];
  snapshot?: string | null;
};
export type RunGitHistoryBatch = RunGitHistoryBatchItem[];

function runActor(role: string | null): string {
  if (role === 'coordinator') return 'coordinator';
  if (role === 'automation') return 'automation';
  return 'run';
}

/**
 * Record what ended Runs did in Git. Runs and step evidence are the only sources: no
 * analysis row, recalculation or analysis period decides whether an observation is kept. Re-ingesting the same
 * observation is suppressed by its Run, action and reference; creation and merge of one pull request differ.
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
      recordGitReference(db, {
        at: parsed !== null && Number.isFinite(parsed) ? Math.trunc(parsed) : fallbackAt,
        project,
        actor,
        task,
        type: observation.action === 'committed' ? 'commit' : 'pr',
        ref: observation.ref,
        action: observation.action,
        source: { runId: id, branch: observation.action === 'committed' ? observation.branch : null },
        title: observation.title,
        ...(observation.action === 'committed' && { remote: observation.remote, replaces: observation.replaces }),
        ...(observation.action === 'merged' && { mergeSha: observation.sha }),
      });
    }
    if (snapshot !== null) saveObservation.run(snapshot, id);
  }
}
