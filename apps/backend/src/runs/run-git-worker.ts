import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { hasCode } from '@alpacawork/core';
import { runFolder, runNumber } from '@alpacawork/contract/run';
import { runIdSchema } from '@alpacawork/contract';
import { readControl } from '../control/task-store.js';
import { runtimeAdapter } from '../agents/registry.js';
import { observedRunGit } from './run-step-evidence.js';
import { runGitEligible } from './run-git-scope.js';
import type { RunGitHistoryBatch, RunGitHistoryBatchItem } from './run-git-history.js';

const BATCH_SIZE = 32;
const { root, since } = workerData as { root: string; since: number };
const port = parentPort!;
type GitRun = { id: string; adapter: string; cwd: string };
const runSource = `SELECT 'R' || id AS id, json_extract(record,'$.launch.adapter') AS adapter,
  json_extract(record,'$.cwd') AS cwd FROM runs WHERE ${runGitEligible}`;
const pending = new Set<string>(), done = new Set<string>();
let history: GitRun[] = [], recent: GitRun[] = [], running = false, stopped = false;

function observe({ id, adapter, cwd }: GitRun): RunGitHistoryBatchItem | undefined {
  const folder = runFolder(root, id);
  if (!lstatSync(dirname(folder)).isDirectory() || !lstatSync(folder).isDirectory()) return;
  const reader = runtimeAdapter(adapter);
  return { runId: id, observations: reader ? observedRunGit(folder, reader, cwd || root) : [] };
}

function loadPending() {
  const ids: string[] = [];
  for (const id of pending) {
    pending.delete(id);
    ids.push(id);
    if (ids.length === BATCH_SIZE) break;
  }
  try {
    return readControl(root, db => db.prepare(runSource + ' AND runs.id IN (SELECT value FROM json_each(?))')
      .all(since, JSON.stringify(ids.map(runNumber))) as GitRun[]);
  } catch {
    for (const id of ids) if (!done.has(id)) pending.add(id);
    port.postMessage({ issue: ids.join(', ') });
    return [];
  }
}

function work() {
  if (stopped) return;
  if (!recent.length && pending.size) recent = loadPending();
  const batch: RunGitHistoryBatch = [], until = performance.now() + 20;
  while (recent.length || !pending.size && history.length) {
    if (batch.length >= BATCH_SIZE || performance.now() >= until) break;
    const run = recent.pop() ?? history.pop()!;
    if (done.has(run.id)) continue;
    try {
      const item = observe(run);
      if (item) {
        done.add(run.id);
        if (item.observations.length) batch.push(item);
      }
    } catch (error) {
      // A missing Run folder may be read again if the Run changes; other faults are reported once.
      if (!hasCode(error, 'ENOENT')) port.postMessage({ issue: run.id });
    }
  }
  if (batch.length) port.postMessage({ batch });
  if (pending.size || recent.length || history.length) setTimeout(work, 20);
  else running = false;
}

function rescan(): boolean {
  try {
    history = readControl(root, db => db.prepare(runSource + " ORDER BY julianday(json_extract(record,'$.ended_at')), runs.id")
      .all(since) as GitRun[]).filter(run => !done.has(run.id));
    return true;
  } catch {
    port.postMessage({ issue: 'rescan' });
    if (!stopped) setTimeout(() => {
      if (stopped) return;
      if (rescan() && !running && (pending.size || recent.length || history.length)) {
        running = true; setImmediate(work);
      }
    }, 100);
    return false;
  }
}

port.on('message', (message: { stop?: true; rescan?: true; ids?: string[] }) => {
  if (message.stop) { stopped = true; port.close(); return; }
  if (message.rescan) rescan();
  for (const id of message.ids ?? []) if (runIdSchema.safeParse(id).success && !done.has(id)) pending.add(id);
  if (!running) { running = true; setImmediate(work); }
});
