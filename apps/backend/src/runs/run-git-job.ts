import { Worker } from 'node:worker_threads';
import { faultReason } from '@alpacawork/core';
import type { ChangeLog } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import type { RunGitHistoryBatch } from './run-git-history.js';

export function startRunGitHistoryJob(root: string, since: number, changes: ChangeLog,
  save: (batch: RunGitHistoryBatch) => Promise<void>, reconcileMs = 30_000) {
  const worker = new Worker(backendEntry('runs/run-git-worker'), { workerData: { root, since } });
  // Run changes are hints. A bounded sweep also finds files that arrive without a database write.
  const scan = () => worker.postMessage({ scan: true });
  const reconcile = setInterval(scan, reconcileMs);
  const release = changes.register('run-git-history');
  const unsubscribe = changes.subscribe(() => {
    const read = changes.read('run-git-history');
    if (read.kind === 'overflow') scan();
    else {
      const ids = [...new Set(read.batches.flatMap(batch => batch.keys.filter(key => key.kind === 'run').map(key => key.id)))];
      if (ids.length) worker.postMessage({ ids });
    }
    changes.acknowledge('run-git-history', read.through);
  });
  let stopping = false, exited = false;
  let saving: Promise<void> | undefined;
  const closed = new Promise<void>(resolve => worker.once('exit', () => {
    exited = true; clearInterval(reconcile); unsubscribe(); release(); resolve();
  }));
  worker.on('error', error => console.error('Run Git history worker failed', error));
  worker.on('message', ({ batch, issue }: { batch?: RunGitHistoryBatch; issue?: string }) => {
    if (issue) console.error('Run Git history could not read Run', issue);
    if (!batch?.length || stopping) return;
    saving = (async () => {
      try { await save(batch); }
      catch (error) {
        if (!stopping) console.error('Run Git history could not be saved', batch.map(item => item.runId).join(','), faultReason(error));
      }
      if (!stopping && !exited) worker.postMessage({ settled: true });
    })();
  });
  scan();
  return async () => {
    if (!stopping) {
      stopping = true;
      clearInterval(reconcile);
      // Observation has no writes of its own. The already-admitted receiver write settles below.
      if (!exited) await worker.terminate();
    }
    await closed;
    await saving;
  };
}
