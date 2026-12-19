import { Worker } from 'node:worker_threads';
import type { ChangeLog } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import type { RunGitHistoryBatch } from './run-git-history.js';

export function startRunGitHistoryJob(root: string, since: number, changes: ChangeLog,
  onBatch: (batch: RunGitHistoryBatch) => void) {
  const worker = new Worker(backendEntry('runs/run-git-worker'), { workerData: { root, since } });
  const release = changes.register('run-git-history');
  const unsubscribe = changes.subscribe(() => {
    const read = changes.read('run-git-history');
    if (read.kind === 'overflow') worker.postMessage({ rescan: true });
    else {
      const ids = [...new Set(read.batches.flatMap(batch => batch.keys.filter(key => key.kind === 'run').map(key => key.id)))];
      if (ids.length) worker.postMessage({ ids });
    }
    changes.acknowledge('run-git-history', read.through);
  });
  let exited = false;
  const closed = new Promise<void>(resolve => worker.once('exit', () => {
    exited = true; unsubscribe(); release(); resolve();
  }));
  worker.on('error', error => console.error('Run Git history worker failed', error));
  worker.on('message', ({ batch, issue }: { batch?: RunGitHistoryBatch; issue?: string }) => {
    if (batch?.length) onBatch(batch);
    if (issue) console.error('Run Git history could not read Run', issue);
  });
  worker.postMessage({ rescan: true });
  return async () => {
    if (!exited) worker.postMessage({ stop: true });
    await closed;
  };
}
