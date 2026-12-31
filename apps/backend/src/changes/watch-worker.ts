import { parentPort, workerData } from 'node:worker_threads';
import { lendControlConnections } from '@alpacawork/db';
import { readGroupDefinitions } from '../control/change-groups.js';
import { readWatchedState, unresolvedReferences, type ChangeBatch } from '../control/file-changes.js';
import { publishedProjectLocations } from '../control/project-settings.js';
import { readControl } from '../control/task-store.js';
import { ChangeWatcher } from './watcher.js';
import type { PressedWrite } from './writers.js';

const { root, home } = workerData as { root: string; home: string };
lendControlConnections(root);
const port = parentPort!;
let settled: ((saved: boolean) => void) | undefined;

const watcher = new ChangeWatcher({
  root, home,
  setup: () => ({
    groups: readControl(root, readGroupDefinitions),
    projects: Object.entries(publishedProjectLocations(root)).flatMap(([id, path]) => path ? [{ id, path }] : []),
  }),
  state: readControl(root, readWatchedState),
  unresolved: () => readControl(root, unresolvedReferences),
  save: (batch: ChangeBatch) => new Promise(done => { settled = done; port.postMessage({ batch }); }),
});

port.on('message', (message: { saved?: boolean; sweep?: true; pressed?: PressedWrite }) => {
  if (message.pressed) watcher.pressed(message.pressed);
  if (message.saved !== undefined) { settled?.(message.saved); settled = undefined; }
  if (message.sweep) void watcher.sweep().finally(() => port.postMessage({ swept: true }));
});
void watcher.sweep().finally(() => port.postMessage({ swept: true }));
