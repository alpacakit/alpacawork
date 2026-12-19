import { ControlStore, type ChangeLog } from '@alpacawork/db';
import { recordRunGitHistory, type RunGitHistoryBatch } from '../runs/run-git-history.js';
import { startRunGitHistoryJob } from '../runs/run-git-job.js';
import type { Mutate } from './lifecycle.js';

function saveRunGitBatch(root: string, batch: RunGitHistoryBatch): void {
  const control = new ControlStore(root, { busyTimeoutMs: 0 });
  try {
    try {
      control.write(db => recordRunGitHistory(db, batch));
    } catch (error) {
      if (batch.length <= 1) throw error;
      let firstError: unknown;
      for (const item of batch) {
        try { control.write(db => recordRunGitHistory(db, [item])); }
        catch (itemError) { firstError ??= itemError; }
      }
      throw firstError ?? error;
    }
  } finally {
    control.close();
  }
}

/** Acknowledge observations only after the receiver's ordered transaction commits. */
export function startRunGitImport(root: string, since: number, changes: ChangeLog, write: Mutate, reconcileMs?: number) {
  return startRunGitHistoryJob(root, since, changes, batch => write(() => saveRunGitBatch(root, batch)), reconcileMs);
}
