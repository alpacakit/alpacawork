import { parentPort, workerData } from 'node:worker_threads';
import { lendControlConnections } from '@alpacawork/db';
import { readControl } from '../control/task-store.js';
import { RunGitScanner } from './run-git-scan.js';

const { root, since } = workerData as { root: string; since: number };
// A pass reads page after page, so the connection is kept between them; terminating the thread closes it.
lendControlConnections(root);
const port = parentPort!;
const scanner = new RunGitScanner(root, since);
let awaiting = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function schedule() {
  if (timer || awaiting || !scanner.hasPendingWork()) return;
  timer = setTimeout(work, 20);
}

function work() {
  timer = undefined;
  const { batch, issues } = scanner.step(read => readControl(root, read), 20);
  for (const issue of issues) port.postMessage({ issue });
  if (batch.length) {
    awaiting = true;
    port.postMessage({ batch });
  }
  schedule();
}

port.on('message', (message: { scan?: true; ids?: string[]; settled?: true }) => {
  if (message.settled) awaiting = false;
  if (message.scan) scanner.requestScan();
  if (message.ids?.length) scanner.addHints(message.ids);
  schedule();
});
