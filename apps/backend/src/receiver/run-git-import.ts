import { ControlStore, type ChangeLog } from '@alpacawork/db';
import { recordRunGitHistory } from '../runs/run-git-history.js';
import { startRunGitHistoryJob } from '../runs/run-git-job.js';
import type { Mutate } from './lifecycle.js';

/** Acknowledge an observation only after the receiver's ordered transaction commits. */
export function startRunGitImport(root: string, since: number, changes: ChangeLog, write: Mutate, reconcileMs?: number) {
  return startRunGitHistoryJob(root, since, changes, item => write(() => {
    const control = new ControlStore(root, { busyTimeoutMs: 0 });
    try { control.write(db => recordRunGitHistory(db, [item])); }
    finally { control.close(); }
  }), reconcileMs);
}
