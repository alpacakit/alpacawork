/** Runs the watcher of changed files (watcher.ts) on a thread of its own, and records what it finds. */
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { faultReason } from '@alpacawork/core';
import type { ChangeLog } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import type { ChangeBatch } from '../control/file-changes.js';
import type { PressedWrite } from './writers.js';

/** The least time between two looks at everything that a list being opened, or an agent's end, asks for. */
const OPENED_MS = 60_000, ENDED_MS = 5 * 60_000;

/** A watcher that ran this long did not fail at once; and the longest wait before the next one. */
const STEADY_MS = 60_000, LONGEST_WAIT_MS = 5 * 60_000;

export type ChangeWatchJob = {
  /** A list was opened: look at everything unless that was just done. */ opened: () => void;
  /** The groups changed. */ regrouped: () => void;
  /** The server begins to write at a path because a person pressed for it; call what it returns once that is over. */
  pressed: (path: string) => () => void;
  close: () => Promise<void>;
};

export function startChangeWatch(options: { root: string; home: string; changes: ChangeLog; save: (batch: ChangeBatch) => Promise<void>;
  /** The thread that looks; a test gives one that fails. */ thread?: () => Worker }): ChangeWatchJob {
  const thread = options.thread ?? (() => new Worker(backendEntry('changes/watch-worker'), { workerData: { root: options.root, home: options.home } }));
  let looking = true, again = false, looked = Date.now(), stopping = false, failures = 0;
  let worker: Worker | undefined, ended: Promise<void> = Promise.resolve();
  let saving: Promise<void> | undefined, later: ReturnType<typeof setTimeout> | undefined, restart: ReturnType<typeof setTimeout> | undefined;
  const sweep = () => {
    if (stopping) return;
    clearTimeout(later); later = undefined;
    // A thread that starts looks at everything by itself.
    if (!worker) return;
    if (looking) { again = true; return; }
    looking = true; looked = Date.now();
    worker.postMessage({ sweep: true });
  };
  /** All that the watcher goes on from is recorded, so one that ended is followed by a new one, later each time it fails at once. */
  const start = () => {
    const current = worker = thread(), started = Date.now();
    looking = true; again = false; looked = started;
    current.on('error', error => console.error('The watcher of changed files failed', error));
    current.on('message', ({ batch }: { batch?: ChangeBatch; swept?: true }) => {
      if (!batch) { looking = false; looked = Date.now(); if (again) { again = false; sweep(); } return; }
      if (stopping) return;
      saving = (async () => {
        let saved = false;
        try { await options.save(batch); saved = true; }
        catch (error) { if (!stopping) console.error('Changed files could not be recorded', faultReason(error)); }
        if (!stopping && worker === current) current.postMessage({ saved });
      })();
    });
    ended = new Promise(done => current.once('exit', () => {
      worker = undefined;
      done();
      if (stopping) return;
      if (Date.now() - started >= STEADY_MS) failures = 0;
      restart = setTimeout(() => void (saving ?? Promise.resolve()).then(() => { if (!stopping) start(); }), Math.min(LONGEST_WAIT_MS, 1_000 * 2 ** failures++));
    }));
  };
  start();
  const release = options.changes.register('change-watch');
  const unsubscribe = options.changes.subscribe(() => {
    const read = options.changes.read('change-watch');
    if (read.kind === 'overflow' || read.batches.some(batch => batch.keys.some(key => key.kind === 'run')))
      later ??= setTimeout(sweep, Math.max(0, looked + ENDED_MS - Date.now()));
    options.changes.acknowledge('change-watch', read.through);
  });
  return {
    opened: () => { if (Date.now() - looked >= OPENED_MS) sweep(); },
    regrouped: sweep,
    pressed: path => {
      const write: PressedWrite = { id: randomUUID(), path, from: Date.now(), to: null };
      worker?.postMessage({ pressed: write });
      return () => worker?.postMessage({ pressed: { ...write, to: Date.now() } });
    },
    close: async () => {
      stopping = true; clearTimeout(later); clearTimeout(restart); unsubscribe(); release();
      await worker?.terminate();
      await ended;
      await saving;
    },
  };
}
