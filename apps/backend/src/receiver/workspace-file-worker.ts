/** All Task walks, watch registration and missed-notification repair run off the serving event loop. */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { setImmediate as turn } from 'node:timers/promises';
import { TASK_ID_PATTERN, type RunId } from '@alpacawork/contract';
import { fileFormat } from '@alpacawork/contract/file-formats';
import { RUN_FILES } from '@alpacawork/contract/run';
import { CONFIG_FILE } from '@alpacawork/raw';
import { mediaFacts, type MediaFacts } from '../control/media-facts.js';
import { compareTaskFiles, visitTaskFiles, type TaskFile } from '../control/task-files.js';
import { FileWriter } from '../raw/storage.js';
import { POLL_INTERVAL_MS } from '../poll-interval.js';
import { WorkspaceWatch } from './workspace-watch.js';
import type { FileObservationFault, FileWorkerMessage, FileWorkerRequest, TaskFileListing, WatchedRun, WorkspaceFileObservation } from './workspace-file-thread.js';

const root = resolve((workerData as { root: string }).root);
const validTask = new RegExp(`^${TASK_ID_PATTERN}$`);
const taskPath = new RegExp(`^tasks/(${TASK_ID_PATTERN})(?:/|$)`);
const personFiles = new Map([
  ['.alpacawork/personal-settings.json', 'settings'], ['.alpacawork/notice-state.json', 'notices'],
  ['.alpacawork/snippets.json', 'snippets'], ['.alpacawork/coordinator-read.json', 'coordinator'],
]);
const post = (message: FileWorkerMessage, transfer: ArrayBuffer[] = []) => parentPort!.postMessage(message, transfer);
const faultOf = (error: unknown, detail: { task?: string; path?: string } = {}): FileObservationFault => {
  const fault = error as NodeJS.ErrnoException;
  return { ...detail, message: fault?.message ?? String(error), ...fault?.code ? { code: fault.code } : {} };
};
const versions = new Map<string, string>();
const unreadable = new Set<string>();
const observedStamps = new Map<string, string>();
const pendingPaths = new Set<string>();
let fullRepair = false, stopped = false, pollQueued = false, nextTask = 0, nextFolderProbe = 0;
const runs = new Map<RunId, WatchedRun>();
let execution: readonly string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let work: Promise<void> = Promise.resolve();
let repairing: Promise<void> | undefined;
let nextRepair: Promise<void> | undefined;
let registered = false;

function batch(repair = false): { fileVersions: WorkspaceFileObservation['fileVersions'][number][];
  runFileVersions: WorkspaceFileObservation['runFileVersions'][number][];
  keys: WorkspaceFileObservation['keys'][number][]; paths: string[]; faults: FileObservationFault[]; repair: boolean } {
  return { fileVersions: [], runFileVersions: [], keys: [], paths: [], faults: [], repair };
}
type Batch = ReturnType<typeof batch>;
function emit(value: Batch) {
  const keys = [...new Map(value.keys.map(key => [`${key.kind}:${key.id}`, key])).values()];
  post({ kind: 'observation', observation: { ...value, keys, paths: [...new Set(value.paths)],
    healthy: watcher.healthy && unreadable.size === 0 && value.faults.length === 0 } });
}
function enqueue(operation: () => Promise<void>) {
  work = work.then(async () => { if (!stopped) await operation(); }).catch(fail);
}
function fail(error: unknown) {
  if (stopped) return;
  post({ kind: 'failed', fault: faultOf(error) });
  stopped = true;
  clearInterval(pollTimer); clearInterval(repairTimer); clearTimeout(flushTimer);
  void watcher.close().finally(() => parentPort!.close());
}
function changed(path?: string) {
  if (stopped || !registered) return; // The first repair covers notifications during registration.
  if (path === undefined) fullRepair = true;
  else pendingPaths.add(path);
  if (!flushTimer) flushTimer = setTimeout(() => {
    flushTimer = undefined;
    void flush().catch(fail);
  }, 25);
}
const watcher = new WorkspaceWatch(root, changed, {
  covers(path) {
    const [top, second, third] = path.split('/');
    if (top === '.alpacawork') return second === undefined || second === 'local-stops' && third === undefined;
    return top === 'tasks' && third !== 'work';
  },
  diagnostic(entry) {
    if (entry.state === 'degraded') post({ kind: 'observation', observation: {
      ...batch(), healthy: false, faults: [{ message: String(entry.message ?? 'Workspace watch degraded'),
        ...typeof entry.code === 'string' ? { code: entry.code } : {} }],
    } });
  },
});

function publishVersion(task: string, version: string | null, value: Batch) {
  const previous = unreadable.has(task) ? null : versions.get(task) ?? '';
  if (version !== previous) {
    value.fileVersions.push({ task, version });
    value.keys.push({ kind: 'files', id: task });
  }
  if (version === null) unreadable.add(task);
  else {
    unreadable.delete(task);
    if (version) versions.set(task, version);
    else versions.delete(task);
  }
}

/** Repairs and opens fingerprint the same walk. Only an open collects and sorts the files. */
function scan(task: string, value: Batch, files?: TaskFile[]): string | undefined {
  const folder = `tasks/${task}`;
  try {
    const writer = new FileWriter(root);
    try {
      const hash = createHash('sha256');
      let found = false;
      visitTaskFiles(writer, [folder], {}, (_folder, file) => {
        found = true;
        // The revision includes size and the unreadable marker. None of these fields contains a NUL.
        hash.update(`${file.name}\0${file.revision}\0${file.at}\0`);
        files?.push(file);
      });
      const version = found ? hash.digest('base64url') : '';
      publishVersion(task, version, value);
      return version;
    } finally { writer.close(); }
  } catch (error) {
    publishVersion(task, null, value);
    value.faults.push(faultOf(error, { task, path: folder }));
    return undefined;
  }
}
/** How many of a folder's pictures and videos, the newest first, are opened for their size: the screen waits for the list to draw a report. */
const SIZED_MEDIA = 2000;
/** The list an open sends also tells the sizes of its pictures and videos, so the screen gives each its room before it has loaded. */
function withMediaFacts(task: string, files: TaskFile[]): (TaskFile & MediaFacts)[] {
  const newest = files.filter(file => ['image', 'video'].includes(fileFormat(file.name)?.kind ?? '')).sort((a, b) => b.at.localeCompare(a.at)).slice(0, SIZED_MEDIA);
  const facts = new Map(newest.map(file => [file, mediaFacts(join(root, 'tasks', task, file.name))]));
  return files.map(file => ({ ...file, ...facts.get(file) }));
}
async function scanAll() {
  let discovered: string[];
  const value = batch(true);
  try {
    discovered = readdirSync(join(root, 'tasks'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validTask.test(entry.name)).map(entry => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') discovered = [];
    else { unreadable.add('tasks'); value.faults.push(faultOf(error, { path: 'tasks' })); emit(value); return; }
  }
  unreadable.delete('tasks');
  // Previously observed folders remain included so deletion advances their version to empty.
  for (const task of new Set([...versions.keys(), ...unreadable].filter(id => validTask.test(id)).concat(discovered))) {
    await turn();
    if (stopped) return;
    const changed = batch(true);
    scan(task, changed);
    if (changed.fileVersions.length || changed.faults.length) emit(changed);
  }
}
function stamp(path: string, value: Batch): string {
  try {
    const info = lstatSync(join(root, path), { bigint: true });
    return `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return '';
    value.faults.push(faultOf(error, { path }));
    return `fault:${(error as Error).message}`;
  }
}
function observe(path: string, value: Batch): boolean {
  const next = stamp(path, value);
  if (observedStamps.has(path) && observedStamps.get(path) === next) return false;
  observedStamps.set(path, next);
  value.paths.push(path);
  return true;
}
function observePersonal(value: Batch) {
  if (observe(CONFIG_FILE, value)) value.keys.push({ kind: 'config', id: CONFIG_FILE });
  for (const [path, id] of personFiles) if (observe(path, value)) value.keys.push({ kind: 'person', id });
  // Directory membership and each existing file cover both atomic replacement and in-place stop publication.
  const directory = '.alpacawork/local-stops';
  observe(directory, value);
  try {
    for (const entry of readdirSync(join(root, directory))) observe(`${directory}/${entry}`, value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') value.faults.push(faultOf(error, { path: directory }));
  }
}
function probeRuns(value: Batch, every = false) {
  for (const run of runs.values()) {
    if (!every && run.state !== undefined && run.state !== 'running') continue;
    const files: readonly string[] = run.state === 'failed' ? [RUN_FILES.activity, RUN_FILES.recentWork, RUN_FILES.stdout]
      : [RUN_FILES.activity, RUN_FILES.recentWork];
    let differs = false;
    const stamps: string[] = [];
    for (const file of files) {
      const path = `.alpacawork/runs/${run.id}/${file}`;
      if (observe(path, value)) differs = true;
      stamps.push(observedStamps.get(path) ?? '');
    }
    if (differs) {
      value.runFileVersions.push({ run: run.id, version: stamps.join('\0') });
      value.keys.push({ kind: 'activity', id: run.id });
    }
  }
  for (const path of execution) observe(path, value);
}
function validRun(run: WatchedRun): boolean {
  return /^R[1-9][0-9]*$/.test(run.id) && (run.task === null || validTask.test(run.task));
}
function removeRun(id: RunId) {
  runs.delete(id);
  for (const file of [RUN_FILES.activity, RUN_FILES.recentWork, RUN_FILES.stdout])
    observedStamps.delete(`.alpacawork/runs/${id}/${file}`);
}
function repair(): Promise<void> {
  if (nextRepair) return nextRepair;
  if (repairing) {
    // A newer request can concern a folder this pass has already visited.
    nextRepair = repairing.then(() => {
      nextRepair = undefined;
      return repair();
    }, error => {
      nextRepair = undefined;
      throw error;
    });
    return nextRepair;
  }
  // Each synchronous scan publishes before yielding. A foreground open cannot wait behind an entire repair
  // or be followed by an older observation collected earlier in the sweep.
  repairing = (async () => {
    await scanAll();
    if (stopped) return;
    const value = batch(true);
    observePersonal(value);
    probeRuns(value, true);
    emit(value);
  })().finally(() => { repairing = undefined; });
  return repairing;
}
async function flush() {
  const paths = [...pendingPaths]; pendingPaths.clear();
  const all = fullRepair || paths.some(path => path === 'tasks'); fullRepair = false;
  if (all) void repair().catch(fail);
  const value = batch();
  for (const task of new Set(paths.flatMap(path => taskPath.exec(path)?.[1] ?? []))) {
    scan(task, value);
    if (value.fileVersions.length || value.faults.length) emit(value);
    value.fileVersions.length = value.keys.length = value.faults.length = 0;
    await turn();
    if (stopped) return;
  }
  for (const path of paths) {
    if (path === CONFIG_FILE) {
      if (observe(path, value)) value.keys.push({ kind: 'config', id: path });
    } else if (personFiles.has(path)) {
      if (observe(path, value)) value.keys.push({ kind: 'person', id: personFiles.get(path)! });
    } else if (path === '.alpacawork/local-stops' || path.startsWith('.alpacawork/local-stops/')) value.paths.push(path);
  }
  if (value.fileVersions.length || value.keys.length || value.paths.length || value.faults.length) emit(value);
}

const pollTimer = setInterval(() => {
  if (pollQueued || stopped) return;
  pollQueued = true;
  enqueue(async () => {
    try {
      const value = batch();
      probeRuns(value);
      const active = [...new Set([...runs.values()].filter(run => run.state === undefined || run.state === 'running')
        .flatMap(run => run.task === null ? [] : [run.task]))];
      if (active.length && Date.now() >= nextFolderProbe) {
        const started = performance.now();
        scan(active[nextTask++ % active.length]!, value);
        nextFolderProbe = Date.now() + Math.max(POLL_INTERVAL_MS, (performance.now() - started) * 20);
      }
      if (value.fileVersions.length || value.runFileVersions.length || value.keys.length || value.paths.length || value.faults.length) emit(value);
    } finally { pollQueued = false; }
  });
}, POLL_INTERVAL_MS);
const repairTimer = setInterval(() => { void repair().catch(fail); }, 300_000);

enqueue(async () => {
  await watcher.initialized;
  registered = true;
  await repair();
  if (!stopped) post({ kind: 'ready' }); // The initial versions are delivered before initialized resolves.
});
parentPort!.on('message', (message: FileWorkerRequest) => {
  if (message.kind === 'repair') {
    void repair().then(() => { if (!stopped) post({ kind: 'reply', id: message.id }); },
      error => { if (!stopped) post({ kind: 'reply', id: message.id, fault: faultOf(error) }); });
    return;
  }
  enqueue(async () => {
    if (message.kind === 'runs') {
      const initial = message.runs.filter(validRun);
      const retained = new Set(initial.map(run => run.id));
      for (const id of runs.keys()) if (!retained.has(id)) removeRun(id);
      for (const run of initial) runs.set(run.id, run);
      return;
    }
    if (message.kind === 'update-runs') {
      for (const id of message.update.remove) removeRun(id);
      for (const run of message.update.upsert) if (validRun(run)) runs.set(run.id, run);
      return;
    }
    if (message.kind === 'execution') {
      const next = message.paths.filter(path => /^\.alpacawork\/runs\/R[1-9][0-9]*\/protocol\/[a-f0-9-]{36}\/events\/[0-9]{12}\.json$/.test(path));
      for (const path of execution) if (!next.includes(path)) observedStamps.delete(path);
      execution = next;
      return;
    }
    try {
      if (message.kind === 'close') {
        stopped = true;
        clearInterval(pollTimer); clearInterval(repairTimer); clearTimeout(flushTimer);
        await watcher.close();
        post({ kind: 'reply', id: message.id });
        parentPort!.close();
        return;
      }
      const task = message.task;
      if (!validTask.test(task)) throw new Error('Invalid Task identity for file observation');
      const files = message.kind === 'read' ? [] as TaskFile[] : undefined;
      const value = batch(), version = scan(task, value, files);
      if (value.fileVersions.length || value.faults.length) emit(value);
      if (version === undefined) { post({ kind: 'reply', id: message.id, fault: value.faults[0]! }); return; }
      if (files) {
        const listing: TaskFileListing = { version, json: new TextEncoder().encode(JSON.stringify(withMediaFacts(task, files).sort(compareTaskFiles))) };
        post({ kind: 'reply', id: message.id, listing }, [listing.json.buffer]);
        return;
      }
      post({ kind: 'reply', id: message.id });
    } catch (error) { post({ kind: 'reply', id: message.id, fault: faultOf(error) }); }
  });
});
