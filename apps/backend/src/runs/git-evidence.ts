import { pullRequestReference } from '../git-references.js';
import type { ObservedStep } from './step-evidence.js';

/**
 * One thing a Run did in Git, as its steps tell it. `at` is when Git says it was, or for a pull request it opened, when
 * the step ended; null when the step journal does not say.
 */
export type RunGitObservation = { ref: string; at: string | null } & (
  | { action: 'committed'; branch: string | null; title: string; remote: string | null; /** The commit it amended. */ replaces: string | null }
  | { action: 'created' }
  | { action: 'merged'; sha: string });

/** Every commit and pull request of the steps, in their order. */
export function runGitObservations(steps: Iterable<ObservedStep>): RunGitObservation[] {
  const observations: RunGitObservation[] = [];
  for (const { entry, evidence, git, completed } of steps) {
    for (const { sha, at, branch, subject, remote, previous } of git?.commits ?? [])
      observations.push({ action: 'committed', ref: sha, at, branch, title: subject, remote, replaces: previous ?? null });
    if (completed && entry.state === 'done') for (const url of evidence?.created ?? [])
      observations.push({ action: 'created', ref: pullRequestReference(url).ref, at: entry.endedAt });
    for (const { url, sha, at } of git?.merged ?? []) observations.push({ action: 'merged', ref: url, at, sha });
  }
  return observations;
}
