import { join } from 'node:path';
import { hasCode, publishImmutable, readImmutable } from '@alpacawork/core';
import { RUN_ENDED_STATES, RUN_STATE } from '@alpacawork/contract/run';

const marker = 'change-history-git-since';

/** Initialize once under the workspace writer lease, before Run Git history is collected. */
export function openRunGitScope(root: string): number {
  const existing = readRunGitScope(root);
  if (existing !== null) return existing;
  const now = Date.now();
  publishImmutable(join(root, '.alpacawork'), marker, new Date(now).toISOString());
  return now;
}

/** Read the existing collection boundary without opening a new one. */
export function readRunGitScope(root: string): number | null {
  const directory = join(root, '.alpacawork');
  let stored: string;
  try { stored = readImmutable(directory, marker, 24).toString('utf8'); }
  catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    return null;
  }
  const since = Date.parse(stored);
  if (!Number.isFinite(since) || new Date(since).toISOString() !== stored)
    throw new Error(`Invalid Run Git history start time in ${join(directory, marker)}`);
  return since;
}

const terminal = RUN_ENDED_STATES.filter(state => state !== RUN_STATE.joined).map(state => `'${state}'`).join(',');
const startedAtMs = "round(unixepoch(json_extract(record,'$.started_at'), 'subsec') * 1000)";
const endedAtMs = "round(unixepoch(json_extract(record,'$.ended_at'), 'subsec') * 1000)";

/** Ended agent Runs from the history boundary on; independent of analysis rows and analysis periods. */
export const runGitEligible = `state IN (${terminal})
  AND json_extract(record,'$.pids.agent') IS NOT NULL
  AND min(${startedAtMs}, ${endedAtMs}) >= ?`;
