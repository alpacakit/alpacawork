/** Runs the watcher of changed files (watcher.ts) on a thread of its own, and records what it finds. */
import { Worker } from 'node:worker_threads';
import { faultReason } from '@alpacawork/core';
import type { ChangeLog } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import type { ChangeBatch } from '../control/file-changes.js';

/** The least time between two looks at everything that a list being opened, or an agent's end, asks for. */
const OPENED_MS = 60_000, ENDED_MS = 5 * 60_000;

export type ChangeWatchJob = {
  /** A list was opened: look at everything unless that was just done. */ opened: () => void;
  /** The groups changed. */ regrouped: () => void;
  close: () => Promise<void>;
};

export function startChangeWatch(options: { root: string; home: string; changes: ChangeLog; save: (batch: ChangeBatch) => Promise<void> }): ChangeWatchJob {
  const worker = new Worker(backendEntry('changes/watch-worker'), { workerData: { root: options.root, home: options.home } });
  let looking = true, again = false, looked = Date.now(), stopping = false, exited = false;
  let saving: Promise<void> | undefined, later: ReturnType<typeof setTimeout> | undefined;
  const sweep = () => {
    if (stopping || exited) return;
    clearTimeout(later); later = undefined;
    if (looking) { again = true; return; }
    looking = true; looked = Date.now();
    worker.postMessage({ sweep: true });
  };
  const release = options.changes.register('change-watch');
  const unsubscribe = options.changes.subscribe(() => {
    const read = options.changes.read('change-watch');
    if (read.kind === 'overflow' || read.batches.some(batch => batch.keys.some(key => key.kind === 'run')))
      later ??= setTimeout(sweep, Math.max(0, looked + ENDED_MS - Date.now()));
    options.changes.acknowledge('change-watch', read.through);
  });
  const closed = new Promise<void>(done => worker.once('exit', () => { exited = true; clearTimeout(later); unsubscribe(); release(); done(); }));
  worker.on('error', error => console.error('The watcher of changed files failed', error));
  worker.on('message', ({ batch }: { batch?: ChangeBatch; swept?: true }) => {
    if (!batch) { looking = false; looked = Date.now(); if (again) { again = false; sweep(); } return; }
    if (stopping) return;
    saving = (async () => {
      let saved = false;
      try { await options.save(batch); saved = true; }
      catch (error) { if (!stopping) console.error('Changed files could not be recorded', faultReason(error)); }
      if (!stopping && !exited) worker.postMessage({ saved });
    })();
  });
  return {
    opened: () => { if (Date.now() - looked >= OPENED_MS) sweep(); },
    regrouped: sweep,
    close: async () => {
      stopping = true; clearTimeout(later);
      if (!exited) await worker.terminate();
      await closed;
      await saving;
    },
  };
}
