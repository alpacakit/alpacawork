import type { RunProduced } from '@alpacawork/contract/run-summary';
import type { HistoryGit } from '@alpacawork/contract';
import { commitTitle, pullRequestReference } from '../git-references.js';

/**
 * One successful Git occurrence observed in a completed Run step. `at` is the step journal's end time when it was
 * kept; null lets the ingestion point use its own observation time without presenting it as the commit time.
 */
export type RunGitObservation = { step: number; at: string | null; title: string; git: HistoryGit };

/**
 * Turn the same successful produced commits and pull requests that Run step evidence summarizes into history
 * references. Only completed successful steps reach `produced`; failed, unknown and unread steps contribute none.
 */
export function runGitObservations(
  produced: Pick<RunProduced, 'commits' | 'prs'>,
  stepTime: (step: number) => string | null = () => null,
): RunGitObservation[] {
  const observations: RunGitObservation[] = [];
  for (const commit of produced.commits) {
    const ref = commit.sha.toLowerCase();
    observations.push({
      step: commit.step, at: stepTime(commit.step), title: commitTitle(ref),
      git: { type: 'commit', ref, url: null, status: 'unknown', ...(commit.branch ? { branch: commit.branch } : {}) },
    });
  }
  for (const pr of produced.prs) {
    const reference = pullRequestReference(pr.url);
    observations.push({
      step: pr.step, at: stepTime(pr.step), title: reference.title,
      git: { type: 'pr', ref: reference.ref, url: reference.url, status: pr.action === 'merged' ? 'merged' : 'open' },
    });
  }
  // Stable order keeps commits before a merge of the same step, as observed from its output.
  return observations.sort((a, b) => a.step - b.step);
}
