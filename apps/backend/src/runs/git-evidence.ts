import type { RunProduced } from '@alpacawork/contract/run-summary';
import { pullRequestReference } from '../git-references.js';

/**
 * One successful Git occurrence observed in a completed Run step. `at` is the step journal's end time when it was
 * kept; null lets the ingestion point use its own observation time without presenting it as the commit time.
 */
export type RunGitObservation = { step: number; at: string | null; ref: string } &
  ({ action: 'committed'; branch: string | null } | { action: 'created' | 'merged' });

/**
 * Turn the same successful produced commits and pull requests that Run step evidence summarizes into history
 * references. Only completed successful steps reach `produced`; failed, unknown and unread steps contribute none.
 */
export function runGitObservations(
  produced: Pick<RunProduced, 'commits' | 'prs'>,
  stepTime: (step: number) => string | null = () => null,
): RunGitObservation[] {
  const observations: RunGitObservation[] = [
    ...produced.commits.map(({ step, sha, branch }) =>
      ({ step, at: stepTime(step), action: 'committed' as const, ref: sha.toLowerCase(), branch })),
    ...produced.prs.map(({ step, url, action }) => ({ step, at: stepTime(step),
      action: action === 'merged' ? 'merged' as const : 'created' as const, ref: pullRequestReference(url).ref })),
  ];
  // Stable order keeps commits before a merge of the same step, as observed from its output.
  return observations.sort((a, b) => a.step - b.step);
}
