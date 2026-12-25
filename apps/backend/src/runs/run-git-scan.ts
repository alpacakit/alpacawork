import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { runIdSchema } from '@alpacawork/contract';
import { RUN_FILES, runFolder, runNumber } from '@alpacawork/contract/run';
import { hasCode } from '@alpacawork/core';
import { runtimeAdapter } from '../agents/registry.js';
import type { RunGitHistoryBatch, RunGitHistoryBatchItem } from './run-git-history.js';
import { runGitEligible } from './run-git-scope.js';
import { observedRunGit } from './run-step-evidence.js';

export const RUN_GIT_HINT_LIMIT = 256;
export const RUN_GIT_HINT_BATCH = 16;
export const RUN_GIT_PAGE_SIZE = 128;
export const RUN_GIT_SAVE_BATCH = 32;
export const RUN_GIT_JOURNAL_GRACE_MS = 30_000;

export type RunGitCandidate = {
  id: number;
  adapter: string;
  cwd: string;
  observedSnapshot: string | null;
};

export type RunGitEvidenceReader = typeof observedRunGit;

function fileStamp(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Expected a regular Git evidence file');
  return {
    key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
    changedAt: Number(stat.ctimeMs),
    size: stat.size,
  };
}

/** Compact metadata stamp of a Run's Git evidence files; carries no output body or secrets. */
export function evidenceSnapshot(folder: string) {
  const stdout = fileStamp(join(folder, RUN_FILES.stdout));
  if (!stdout || stdout.size === 0n) return null;
  const journal = fileStamp(join(folder, RUN_FILES.steps));
  return {
    key: `${stdout.key}/${journal?.key ?? ''}`,
    changedAt: Math.max(stdout.changedAt, journal?.changedAt ?? 0),
  };
}

const runFields = `id, json_extract(record,'$.launch.adapter') AS adapter, json_extract(record,'$.cwd') AS cwd`;

/** Read hinted Runs and one descending page of eligible Runs with their persisted observation snapshot. */
export function readRunGitQueue(
  db: DatabaseSync,
  since: number,
  hintIds: readonly string[],
  scanBefore: number | null,
  pageSize = RUN_GIT_PAGE_SIZE,
): { queue: RunGitCandidate[]; nextScanBefore: number | null } {
  const changed = hintIds.length
    ? db.prepare(`SELECT r.id, json_extract(r.record,'$.launch.adapter') AS adapter,
        json_extract(r.record,'$.cwd') AS cwd, o.snapshot AS observedSnapshot
        FROM runs r LEFT JOIN run_git_observations o ON o.run_id = r.id
        WHERE ${runGitEligible} AND r.id IN (SELECT value FROM json_each(?))`)
      .all(since, JSON.stringify(hintIds.map(runNumber))) as RunGitCandidate[]
    : [];
  // Limit the candidate rows before checking eligibility. A pass walks even a large pre-history DB a page at a time.
  // The stored state column follows the prompt and result, so reading it would also read both for every Run walked.
  const page = scanBefore === null
    ? []
    : db.prepare(`WITH page AS MATERIALIZED (
        SELECT r.id, r.record, json_extract(r.record,'$.state') AS state, o.snapshot AS observedSnapshot
        FROM runs r LEFT JOIN run_git_observations o ON o.run_id = r.id
        WHERE r.id < ? ORDER BY r.id DESC LIMIT ?
      ) SELECT ${runFields}, observedSnapshot, (${runGitEligible}) AS eligible FROM page ORDER BY id DESC`)
      .all(scanBefore, pageSize, since) as (RunGitCandidate & { eligible: number | null })[];
  const nextScanBefore = page.length === pageSize ? page.at(-1)!.id : null;
  const queue = [...new Map([...changed, ...page.filter(run => run.eligible)].map(run => [run.id, run])).values()];
  return { queue, nextScanBefore };
}

/** Observe one Run's Git evidence only when its file stamp differs from the persisted observation snapshot. */
export function observeRunGitCandidate(
  root: string,
  { id, adapter, cwd, observedSnapshot }: RunGitCandidate,
  readEvidence: RunGitEvidenceReader = observedRunGit,
  now = Date.now,
): RunGitHistoryBatchItem | null {
  const runId = `R${id}` as const;
  const reader = runtimeAdapter(adapter);
  if (!reader) return null;
  const folder = runFolder(root, runId);
  if (!lstatSync(dirname(folder)).isDirectory() || !lstatSync(folder).isDirectory()) return null;
  const before = evidenceSnapshot(folder);
  if (!before || observedSnapshot === before.key) return null;

  const read = readEvidence(folder, reader, cwd || root);
  if (evidenceSnapshot(folder)?.key !== before.key) return null;
  // Most Runs have journal times before they end. Allow a late journal to supply them before using the Run end.
  const waitForTimes = now() - before.changedAt < RUN_GIT_JOURNAL_GRACE_MS
    && read.observations.some(item => item.at === null);
  const observations = waitForTimes ? read.observations.filter(item => item.at !== null) : read.observations;
  const snapshot = read.state === 'complete' && !waitForTimes ? before.key : null;
  if (!observations.length && snapshot === null) return null;
  return { runId, observations, snapshot };
}

/** Bounded, capacity-independent Run Git scanner backed by persisted observation snapshots. */
export class RunGitScanner {
  private readonly hints = new Set<string>();
  private scanBefore: number | null = null;
  private queue: RunGitCandidate[] = [];

  constructor(
    private readonly root: string,
    private readonly since: number,
    private readonly options: {
      pageSize?: number;
      saveBatch?: number;
      readEvidence?: RunGitEvidenceReader;
      now?: () => number;
    } = {},
  ) {}

  requestScan(): void {
    if (this.scanBefore === null) this.scanBefore = Number.MAX_SAFE_INTEGER;
  }

  addHints(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.hints.size >= RUN_GIT_HINT_LIMIT) break;
      if (runIdSchema.safeParse(id).success) this.hints.add(id);
    }
  }

  hasPendingWork(): boolean {
    return this.queue.length > 0 || this.hints.size > 0 || this.scanBefore !== null;
  }

  /** Advance one bounded slice, returning observed items to persist and any non-ENOENT issues. */
  step(
    readDb: <T>(read: (db: DatabaseSync) => T) => T,
    budgetMs = 20,
  ): { batch: RunGitHistoryBatch; issues: string[] } {
    const batch: RunGitHistoryBatch = [];
    const issues: string[] = [];
    const pageSize = this.options.pageSize ?? RUN_GIT_PAGE_SIZE;
    const saveBatch = this.options.saveBatch ?? RUN_GIT_SAVE_BATCH;
    const until = performance.now() + budgetMs;

    while (batch.length < saveBatch && performance.now() < until) {
      if (!this.queue.length) {
        if (!this.hints.size && this.scanBefore === null) break;
        const ids = [...this.hints].slice(0, RUN_GIT_HINT_BATCH);
        for (const id of ids) this.hints.delete(id);
        const before = this.scanBefore;
        try {
          const loaded = readDb(db => readRunGitQueue(db, this.since, ids, before, pageSize));
          this.scanBefore = loaded.nextScanBefore;
          this.queue = loaded.queue;
        } catch (error) {
          // The next pass can reconstruct these hints from the Run rows.
          this.scanBefore = null;
          issues.push(`reading eligible Runs: ${String(error)}`);
          break;
        }
        if (!this.queue.length) continue;
      }
      const run = this.queue.shift()!;
      try {
        const item = observeRunGitCandidate(this.root, run, this.options.readEvidence, this.options.now);
        if (item) batch.push(item);
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) issues.push(`R${run.id}: ${String(error)}`);
      }
    }
    return { batch, issues };
  }
}
