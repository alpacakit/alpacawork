/**
 * Task reads that go through every Run, History or Task file. They are synchronous (SQLite, files) and take seconds on a
 * large workspace, so on serve's main thread every other request would wait as long: they run on a thread of their own.
 */
import { Worker } from 'node:worker_threads';
import { Problem } from '@alpacawork/core';
import { soundControlFile } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import { readTaskListView, readTaskView } from './task-views.js';

type ListArgs = Parameters<typeof readTaskListView>;
type ViewArgs = Parameters<typeof readTaskView>;
type LongRead = { kind: 'list'; options: ListArgs[1]; scope: ListArgs[2] }
  | { kind: 'view'; task: ViewArgs[1]; options: ViewArgs[2]; scope: ViewArgs[3] };
export type LongReadRequest = { root: string; soundFile: string | null; read: LongRead };
type ProblemParts = Pick<Problem, 'code' | 'message' | 'detail' | 'issues' | 'reason'>;
export type LongReadReply = { value: unknown } | { problem: ProblemParts };

export const runLongRead = (root: string, read: LongRead) => read.kind === 'list'
  ? readTaskListView(root, read.options, read.scope) : readTaskView(root, read.task, read.options, read.scope);

/** The thread is kept between reads, since what it has checked and decoded halves the next one, and ended once unused this long. */
const KEPT_MS = 10 * 60_000;
let thread: Worker | undefined;
let unused: NodeJS.Timeout | undefined;

function startThread(): Worker {
  const worker = new Worker(backendEntry('control/long-read-worker'), { name: 'long-read' });
  worker.on('error', () => leave(worker)).on('exit', () => leave(worker));
  return worker;
}
/** The next read starts another. */
function leave(worker: Worker): void { if (thread === worker) thread = undefined; }

async function onOwnThread(root: string, read: LongRead): Promise<unknown> {
  clearTimeout(unused);
  const worker = thread ??= startThread();
  worker.ref();
  try {
    const reply = await new Promise<LongReadReply>((resolve, reject) => {
      const exited = (code: number) => settle(() => reject(new Error(`Long read worker exited without an answer: ${code}`)));
      const failed = (error: Error) => settle(() => reject(error));
      const answered = (reply: LongReadReply) => settle(() => resolve(reply));
      const settle = (end: () => void) => {
        worker.off('message', answered).off('error', failed).off('exit', exited);
        end();
      };
      worker.on('message', answered).on('error', failed).on('exit', exited);
      // The file was checked when serve opened it: a second integrity check would read the whole database.
      worker.postMessage({ root, soundFile: soundControlFile(root), read } satisfies LongReadRequest);
    });
    if ('value' in reply) return reply.value;
    const { code, message, detail, issues, reason } = reply.problem;
    throw new Problem(code, message, detail, { issues, reason });
  } finally {
    worker.unref();
    unused = setTimeout(() => { leave(worker); void worker.terminate(); }, KEPT_MS).unref();
  }
}

/** One at a time: each may hold every Run record in memory. */
let last: Promise<unknown> = Promise.resolve();
function inTurn(root: string, read: LongRead): Promise<unknown> {
  const next = last.then(() => onOwnThread(root, read));
  last = next.catch(() => {});
  return next;
}

/** `task list`: a search of more than the Tasks' own words goes through their History, Run results or files. */
export const taskList = (root: string, options: ListArgs[1], scope: ListArgs[2]) => options.text && options.in?.length
  ? inTurn(root, { kind: 'list', options, scope }) as ReturnType<typeof readTaskListView> : readTaskListView(root, options, scope);

/** `task get`: these go through other Tasks' Runs, Requests or History. */
const THROUGH_OTHERS: ReadonlySet<string> = new Set(['usage', 'openObligations', 'estimateExamples']);
export const taskGet = (root: string, task: ViewArgs[1], options: ViewArgs[2], scope: ViewArgs[3]) =>
  options.include?.some(key => THROUGH_OTHERS.has(key))
    ? inTurn(root, { kind: 'view', task, options, scope }) as ReturnType<typeof readTaskView> : readTaskView(root, task, options, scope);
