/** What launches ran under, read from their Run folders once and shared by the analysis reads. */
import { runFolder, type RunConditions } from '@alpacawork/contract/run';
import { readConditions } from '../runs/conditions.js';
import type { FactLaunch } from './facts.js';

/** Kept while the facts keep the same launch: a Run's launch is made again when its record changes. */
const kept = new WeakMap<FactLaunch, RunConditions>();
/** Ended Runs that kept no conditions (from before they were kept): they never will, so their folders are not read again. */
const none = new Set<string>();

/** A Run's conditions are written once, before its agent starts, so only a Run still running without them is read again. */
export function launchConditions(root: string, run: FactLaunch): RunConditions | null {
  let conditions = kept.get(run) ?? null;
  const key = `${root}\0${run.id}`;
  if (conditions || none.has(key)) return conditions;
  conditions = readConditions(runFolder(root, run.id));
  if (conditions) kept.set(run, conditions);
  else if (!run.live) none.add(key);
  return conditions;
}
