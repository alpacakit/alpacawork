import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { hasCode } from '@alpacawork/core';
import { RUN_FILES, runFolder, runNumber } from '@alpacawork/contract/run';
import { runIdSchema } from '@alpacawork/contract';
import { readControl } from '../control/task-store.js';
import { runtimeAdapter } from '../agents/registry.js';
import { observedRunGit } from './run-step-evidence.js';
import { runGitEligible } from './run-git-scope.js';
import type { RunGitHistoryBatchItem } from './run-git-history.js';

const HINT_LIMIT = 256, HINT_BATCH = 16, PAGE_SIZE = 128, CACHE_LIMIT = 8192;
const JOURNAL_GRACE_MS = 30_000;
const { root, since } = workerData as { root: string; since: number };
const port = parentPort!;
type GitRun = { id: number; adapter: string; cwd: string };
const runFields = `id, json_extract(record,'$.launch.adapter') AS adapter, json_extract(record,'$.cwd') AS cwd`;
const hints = new Set<string>(), savedSnapshots = new Map<number, string>();
let scanBefore: number | null = null;
let queue: GitRun[] = [];
let awaiting: { id: number; snapshot: string | null } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function evidenceSnapshot(folder: string) {
  const stdout = fileStamp(join(folder, RUN_FILES.stdout));
  if (!stdout || stdout.size === 0n) return null;
  const journal = fileStamp(join(folder, RUN_FILES.steps));
  return {
    key: `${stdout.key}/${journal?.key ?? ''}`,
    changedAt: Math.max(stdout.changedAt, journal?.changedAt ?? 0),
  };
}

function fileStamp(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Expected a regular Git evidence file');
  return { key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
    changedAt: Number(stat.ctimeMs), size: stat.size };
}

function remember(id: number, snapshot: string) {
  savedSnapshots.delete(id);
  savedSnapshots.set(id, snapshot);
  if (savedSnapshots.size > CACHE_LIMIT) savedSnapshots.delete(savedSnapshots.keys().next().value!);
}

function observe({ id, adapter, cwd }: GitRun) {
  const runId = `R${id}` as const, reader = runtimeAdapter(adapter);
  if (!reader) return;
  const folder = runFolder(root, runId);
  if (!lstatSync(dirname(folder)).isDirectory() || !lstatSync(folder).isDirectory()) return;
  const before = evidenceSnapshot(folder);
  if (!before || savedSnapshots.get(id) === before.key) return;

  const read = observedRunGit(folder, reader, cwd || root);
  if (evidenceSnapshot(folder)?.key !== before.key) return;
  // Most Runs have journal times before they end. Allow a late journal to supply them before using the Run end.
  const waitForTimes = Date.now() - before.changedAt < JOURNAL_GRACE_MS && read.observations.some(item => item.at === null);
  const observations = waitForTimes ? read.observations.filter(item => item.at !== null) : read.observations;
  const snapshot = read.state === 'complete' && !waitForTimes ? before.key : null;
  if (!observations.length) {
    if (snapshot !== null) remember(id, snapshot);
    return;
  }
  const item: RunGitHistoryBatchItem = { runId, observations };
  awaiting = { id, snapshot };
  port.postMessage({ item });
}

function loadQueue() {
  const ids = [...hints].slice(0, HINT_BATCH);
  for (const id of ids) hints.delete(id);
  const before = scanBefore;
  try {
    const { changed, page } = readControl(root, db => ({
      changed: ids.length ? db.prepare(`SELECT ${runFields} FROM runs WHERE ${runGitEligible}
        AND id IN (SELECT value FROM json_each(?))`).all(since, JSON.stringify(ids.map(runNumber))) as GitRun[] : [],
      // Limit the candidate rows before checking eligibility. A pass walks even a large pre-history DB a page at a time.
      page: before === null ? [] : db.prepare(`WITH page AS MATERIALIZED (
        SELECT id, record, state FROM runs WHERE id < ? ORDER BY id DESC LIMIT ?
      ) SELECT ${runFields}, (${runGitEligible}) AS eligible FROM page ORDER BY id DESC`)
        .all(before, PAGE_SIZE, since) as (GitRun & { eligible: number | null })[],
    }));
    scanBefore = page.length === PAGE_SIZE ? page.at(-1)!.id : null;
    queue = [...new Map([...changed, ...page.filter(run => run.eligible)].map(run => [run.id, run])).values()];
  } catch (error) {
    // The next pass can reconstruct these hints from the Run rows.
    scanBefore = null;
    port.postMessage({ issue: `reading eligible Runs: ${String(error)}` });
  }
}

function schedule() {
  if (timer || awaiting || !(queue.length || hints.size || scanBefore !== null)) return;
  timer = setTimeout(work, 20);
}

function work() {
  timer = undefined;
  if (!queue.length) loadQueue();
  const until = performance.now() + 20;
  while (queue.length && !awaiting && performance.now() < until) {
    const run = queue.shift()!;
    try { observe(run); }
    catch (error) {
      if (!hasCode(error, 'ENOENT')) port.postMessage({ issue: `R${run.id}: ${String(error)}` });
    }
  }
  schedule();
}

port.on('message', (message: { scan?: true; ids?: string[]; saved?: boolean }) => {
  if (message.saved !== undefined && awaiting) {
    if (message.saved && awaiting.snapshot !== null) remember(awaiting.id, awaiting.snapshot);
    awaiting = undefined;
  }
  if (message.scan && scanBefore === null) scanBefore = Number.MAX_SAFE_INTEGER;
  for (const id of message.ids ?? []) {
    if (hints.size >= HINT_LIMIT) break;
    if (runIdSchema.safeParse(id).success) hints.add(id);
  }
  schedule();
});
