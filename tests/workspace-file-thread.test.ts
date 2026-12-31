import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdtemp, mkdir, writeFile, rm, symlink, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { setImmediate as turn } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { RunId } from '@alpacawork/contract';
import { RUN_FILES } from '@alpacawork/contract/run';
import { taskProjectedFilesSchema } from '@alpacawork/contract/control';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { WorkspaceFileThread, type WorkspaceFileObservation, type TaskFileListing } from '@alpacawork/backend/test-dist/receiver/workspace-file-thread.js';
import { backendEntry } from '@alpacawork/backend/test-dist/app-paths.js';
import type { FileWorkerRequest, FileWorkerMessage } from '@alpacawork/backend/test-dist/receiver/workspace-file-thread.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { DatabaseWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

async function until(check: () => boolean, message: string) {
  const deadline = Date.now() + 5_000;
  while (!check() && Date.now() < deadline) await delay(10);
  assert(check(), message);
}
async function fixture(t: { after(callback: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'workspace-file-thread-'));
  const observations: WorkspaceFileObservation[] = [];
  await mkdir(join(root, '.alpacawork'));
  await mkdir(join(root, 'tasks', 'T1', 'work'), { recursive: true });
  const start = (createWorker?: Parameters<typeof WorkspaceFileThread.start>[2]) => {
    const worker = WorkspaceFileThread.start(root, value => observations.push(value), createWorker);
    t.after(async () => { await worker.close(); await rm(root, { recursive: true, force: true }); });
    return worker;
  };
  return { root, observations, start };
}
function latest(observations: readonly WorkspaceFileObservation[], task = 'T1') {
  return observations.flatMap(value => value.fileVersions).filter(value => value.task === task).at(-1)?.version;
}

const list = (listing: TaskFileListing): ReturnType<typeof taskProjectedFilesSchema.parse>['files'] =>
  JSON.parse(new TextDecoder().decode(listing.json));

test('initialization publishes file versions and reads preserve file classification', async t => {
  const { root, observations, start } = await fixture(t);
  await writeFile(join(root, 'tasks', 'T1', 'note.md'), 'notes');
  await writeFile(join(root, 'tasks', 'T1', 'work', 'bytes.bin'), Buffer.from([0, 1, 2]));
  await symlink(join(root, 'tasks', 'T1', 'note.md'), join(root, 'tasks', 'T1', 'link.md'));
  await symlink(join(root, 'tasks', 'T1'), join(root, 'tasks', 'T3'), 'dir');
  await mkdir(join(root, 'tasks', 'P2'));
  await writeFile(join(root, 'tasks', 'P2', 'plan.md'), 'plan');
  const worker = start();
  await worker.initialized;
  const first = await worker.readFiles('T1'), second = await worker.readFiles('P2');
  assert.equal(first.version, latest(observations));
  assert.equal(second.version, latest(observations, 'P2'));
  assert.deepEqual(list(first).map(file => file.name), ['note.md', 'work/bytes.bin']);
  assert.deepEqual(list(second).map(file => file.name), ['plan.md']);
  assert.deepEqual(list(await worker.readFiles('T3')), [], 'an explicit Task path must not follow a linked directory');
  assert.equal(list(first).find(file => file.name === 'work/bytes.bin')?.size, 3);
  assert(worker.healthy);
  assert(observations.some(value => value.keys.some(key => key.kind === 'files' && key.id === 'T1')));
});

test('a read tells the size of each picture it can, and lists the others all the same', async t => {
  const { root, start } = await fixture(t);
  await copyFile(new URL('../e2e/fixture/wide-report.png', import.meta.url), join(root, 'tasks', 'T1', 'work', 'wide.png'));
  await writeFile(join(root, 'tasks', 'T1', 'broken.png'), 'not a picture');
  await writeFile(join(root, 'tasks', 'T1', 'note.md'), 'notes');
  const worker = start();
  await worker.initialized;
  const files = taskProjectedFilesSchema.shape.files.parse(list(await worker.readFiles('T1')));
  assert.deepEqual(files.map(file => [file.name, file.pixels]), [['broken.png', undefined], ['note.md', undefined], ['work/wide.png', [1000, 100]]]);
});

class FixtureWorker extends EventEmitter {
  readonly requests: FileWorkerRequest[] = [];
  postMessage(message: FileWorkerRequest) {
    this.requests.push(message);
    if ('id' in message) queueMicrotask(() => this.emit('message', { kind: 'reply', id: message.id,
      ...(message.kind === 'read' ? { listing: { version: '', json: new TextEncoder().encode('[]') } } : {}),
    } satisfies FileWorkerMessage));
  }
  async terminate() { this.emit('exit', 1); return 1; }
  ready() {
    this.emit('message', { kind: 'observation', observation: { fileVersions: [], runFileVersions: [], keys: [], paths: [],
      repair: true, healthy: true, faults: [] } } satisfies FileWorkerMessage);
    this.emit('message', { kind: 'ready' } satisfies FileWorkerMessage);
  }
}

test('the first file list for an empty Task succeeds when the worker is still starting', async t => {
  const area = await mkdtemp(join(tmpdir(), 'workspace-file-startup-'));
  const original = createOriginal({ tasks: 4, logs: 4, runs: 0, seed: 'worker-http-startup' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    try { await server?.close(); }
    finally { removeWorkspace(root); removeWorkspace(original.root); await rm(area, { recursive: true, force: true }); }
  });
  const worker = new FixtureWorker();
  let ready = false;
  const finishInitialization = () => {
    if (ready) return;
    ready = true;
    worker.ready();
  };
  const start = WorkspaceFileThread.start;
  t.mock.method(WorkspaceFileThread, 'start', (workspace: string, observed: Parameters<typeof start>[1]) => {
    const thread = start(workspace, observed, () => worker);
    queueMicrotask(() => worker.emit('message', { kind: 'observation', observation: {
      fileVersions: [{ task: 'T1', version: 'present' }], runFileVersions: [], keys: [{ kind: 'files', id: 'T1' }],
      paths: [], repair: false, healthy: true, faults: [],
    } } satisfies FileWorkerMessage));
    const timer = setTimeout(finishInitialization, 200);
    t.after(() => clearTimeout(timer));
    return thread;
  });
  const load = DatabaseWorkspaceRecords.prototype.load;
  t.mock.method(DatabaseWorkspaceRecords.prototype, 'load', function (this: DatabaseWorkspaceRecords, ...args: Parameters<typeof load>) {
    const records = load.apply(this, args);
    // If the initial observation started publication, finish initialization before that frame is published.
    finishInitialization();
    return records;
  });
  server = await startServer(root, 0);
  const response = await fetch(new URL('/api/task/files?task=T2', server.url), { signal: AbortSignal.timeout(5_000) });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(taskProjectedFilesSchema.parse(body).files, []);
});

test('worker failures reject file reads, back off, recover, and cannot restart after close', async t => {
  const observations: WorkspaceFileObservation[] = [], workers: FixtureWorker[] = [];
  let failing = true;
  const thread = WorkspaceFileThread.start('/fixture', value => observations.push(value), () => {
    const worker = new FixtureWorker(); workers.push(worker);
    queueMicrotask(() => workers.length > 1 && failing ? worker.emit('exit', 1) : worker.ready());
    return worker;
  });
  t.after(() => thread.close());
  await thread.initialized;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  workers[0]!.emit('exit', 1);
  await assert.rejects(thread.readFiles('T1'), /Task files could not be read/);
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await turn(); };
  await advance(249); assert.equal(workers.length, 1);
  await advance(1); assert.equal(workers.length, 2);
  await advance(499); assert.equal(workers.length, 2);
  await advance(1); assert.equal(workers.length, 3);
  assert.equal(thread.healthy, false);
  assert.ok(observations.some(value => !value.healthy && value.faults.some(fault => fault.message.includes('ended'))));
  failing = false;
  await advance(1000);
  assert.deepEqual(list(await thread.readFiles('T1')), []);
  assert.equal(thread.healthy, true);
  workers.at(-1)!.emit('exit', 1);
  await thread.close();
  const closed = workers.length;
  await advance(30_000);
  assert.equal(workers.length, closed, 'shutdown cancels the pending restart');
});

test('an unexpected real worker exit restores watches and Task files through HTTP views', async t => {
  const area = await mkdtemp(join(tmpdir(), 'workspace-file-http-'));
  const original = createOriginal({ tasks: 4, logs: 4, runs: 0, seed: 'worker-http-recovery' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const observations: WorkspaceFileObservation[] = [];
  const workers: Worker[] = [];
  const captured: { thread?: WorkspaceFileThread } = {};
  let allowWorker = true;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    try { await server?.close(); }
    finally {
      try { await captured.thread?.close(); }
      finally { removeWorkspace(root); removeWorkspace(original.root); await rm(area, { recursive: true, force: true }); }
    }
  });
  const task = 'T2', removedTask = 'T3';
  await mkdir(join(root, 'tasks', task, 'work'), { recursive: true });
  await mkdir(join(root, 'tasks', removedTask), { recursive: true });
  await writeFile(join(root, 'tasks', task, 'work', 'initial.md'), 'known before the worker exits');
  await writeFile(join(root, 'tasks', removedTask, 'removed.md'), 'removed while the worker is down');
  const tail = '.alpacawork/runs/R2/protocol/00000000-0000-0000-0000-000000000000/events/000000000001.json';
  await mkdir(join(root, tail, '..'), { recursive: true });
  const realStart = WorkspaceFileThread.start;
  t.mock.method(WorkspaceFileThread, 'start', (workspace: string, observed: Parameters<typeof realStart>[1]) => captured.thread = realStart(workspace, observation => {
    observations.push(observation); observed(observation);
  }, () => {
    if (!allowWorker) throw new Error('Replacement worker is temporarily unavailable');
    const worker = new Worker(backendEntry('receiver/workspace-file-worker'), { workerData: { root: workspace } });
    workers.push(worker); return worker;
  }));
  server = await startServer(root, 0);
  const thread = captured.thread;
  assert.ok(thread);
  const readFiles = async (id = task) => {
    const response = await fetch(new URL(`/api/task/files?task=${id}`, server!.url), { signal: AbortSignal.timeout(10_000) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return taskProjectedFilesSchema.parse(body);
  };
  const initial = await readFiles();
  assert.ok(initial.files.some(file => file.name === 'work/initial.md'));
  thread.observeRuns([{ id: 'R1' as RunId, task, state: 'running' }]);
  await thread.repair();
  allowWorker = false;
  await workers[0]!.terminate();
  assert.equal(thread.healthy, false);
  const unavailable = await fetch(new URL(`/api/task/files?task=${task}`, server.url), { signal: AbortSignal.timeout(10_000) });
  assert.equal(unavailable.status, 503);
  const problem = await unavailable.json();
  assert.equal(problem.error.code, 'read_failed');
  assert.equal('files' in problem, false);
  await rm(join(root, 'tasks', removedTask), { recursive: true });
  await writeFile(join(root, 'tasks', task, 'work', 'recovered.md'), 'written while down');
  thread.updateRuns({ upsert: [{ id: 'R2' as RunId, task, state: 'running' }], remove: ['R1' as RunId] });
  thread.observeExecution([tail]);
  allowWorker = true;
  await until(() => thread.healthy, 'file worker did not recover');
  const recovered = await readFiles();
  assert.ok(recovered.files.some(file => file.name === 'work/initial.md'));
  assert.ok(recovered.files.some(file => file.name === 'work/recovered.md'), 'opening the Task over HTTP observes files after worker recovery');
  assert.equal(workers.length, 2);
  assert.equal(thread.healthy, true);
  assert.deepEqual((await readFiles(removedTask)).files, [], 'a folder deleted while down cannot retain its old file list');
  observations.length = 0;
  await writeFile(join(root, '.alpacawork', 'runs', 'R2', RUN_FILES.activity), '{}');
  await writeFile(join(root, tail), '{}');
  await writeFile(join(root, 'tasks', task, 'work', 'polled.md'), 'active work');
  await until(() => observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R2')
    && value.runFileVersions.some(entry => entry.run === 'R2' && typeof entry.version === 'string' && entry.version.length > 0)),
    'replacement worker lost its Run watches');
  await until(() => observations.some(value => value.paths.includes(tail)), 'replacement worker lost execution-tail watches');
  await until(() => !!latest(observations, task), 'replacement worker lost active Task polling');
  assert.ok((await readFiles()).files.some(file => file.name === 'work/polled.md'), 'the HTTP files read receives file observations from the replacement worker');
  const projection = server.feed()!;
  const originalRead = projection.read.bind(projection);
  let collisions = 0;
  const race = t.mock.method(projection, 'read', async (...args: Parameters<typeof originalRead>) => {
    if (args[1] && collisions < 2) {
      collisions++;
      await writeFile(join(root, 'tasks', task, 'work', `raced-${collisions}.md`), 'changed just after the walk');
      await thread.observeTask(task);
    }
    return originalRead(...args);
  });
  const first = await readFiles();
  const second = await readFiles();
  assert.equal(collisions, 2);
  assert.ok(!first.files.some(file => file.name === 'work/raced-1.md'));
  assert.ok(second.files.some(file => file.name === 'work/raced-1.md'));
  assert.ok(!second.files.some(file => file.name === 'work/raced-2.md'));
  race.mock.restore();
  const refreshed = await readFiles();
  assert.ok(refreshed.files.some(file => file.name === 'work/raced-2.md'));
  assert.ok(refreshed.sourcePv > second.sourcePv && second.sourcePv > first.sourcePv);
  await server.close();
  await thread.close();
  const closed = workers.length;
  await delay(300);
  assert.equal(workers.length, closed);
});

test('opened Tasks and repair publish worker results without enumerating on the calling thread', async t => {
  const { root, observations, start } = await fixture(t);
  const entries = FileWriter.prototype.entries;
  FileWriter.prototype.entries = () => { throw new Error('Task enumeration reached the serving thread'); };
  t.after(async () => { FileWriter.prototype.entries = entries; });
  const worker = start();
  await worker.initialized;
  await writeFile(join(root, 'tasks', 'T1', 'work', 'draft.md'), 'draft');
  assert.deepEqual(list(await worker.readFiles('T1')).map(file => file.name), ['work/draft.md']);
  await rm(join(root, 'tasks', 'T1', 'work', 'draft.md'));
  await worker.repair();
  assert.equal(latest(observations), '');
  await mkdir(join(root, 'tasks', 'T3'));
  await writeFile(join(root, 'tasks', 'T3', 'new.md'), 'new');
  await worker.repair();
  assert.ok(latest(observations, 'T3'));
  assert.deepEqual(list(await worker.readFiles('T3')).map(file => file.name), ['new.md']);
  await rm(join(root, 'tasks', 'T3'), { recursive: true });
  await worker.repair();
  assert.equal(latest(observations, 'T3'), '');
  await assert.rejects(worker.observeTask('../escape'), /Invalid Task identity/);
});

test('watch notifications carry file versions and config, person and local stop signals', async t => {
  const { root, observations, start } = await fixture(t);
  const worker = start(); await worker.initialized;
  observations.length = 0;
  await writeFile(join(root, 'tasks', 'T1', 'note.md'), 'new');
  await writeFile(join(root, 'config.yaml'), 'agents: {}');
  await writeFile(join(root, '.alpacawork', 'personal-settings.json.tmp'), '{}');
  await rename(join(root, '.alpacawork', 'personal-settings.json.tmp'), join(root, '.alpacawork', 'personal-settings.json'));
  await mkdir(join(root, '.alpacawork', 'local-stops'));
  await writeFile(join(root, '.alpacawork', 'local-stops', 'stop.json'), '{}');
  await until(() => !!latest(observations), 'watched file list was not published');
  await until(() => observations.some(value => value.keys.some(key => key.kind === 'config')), 'config change was not observed');
  await until(() => observations.some(value => value.keys.some(key => key.kind === 'person' && key.id === 'settings')), 'personal settings change was not observed');
  await until(() => observations.some(value => value.paths.some(path => path.startsWith('.alpacawork/local-stops'))), 'stop publication was not observed');
});

test('unreadable files retain their marker and a failed folder cannot return its old list', async t => {
  if (process.getuid?.() === 0) { t.skip('Permission denial requires an unprivileged user'); return; }
  const { root, observations, start } = await fixture(t);
  const denied = join(root, 'tasks', 'T1', 'work', 'denied.md');
  await writeFile(denied, 'private');
  await chmod(denied, 0);
  const worker = start(); await worker.initialized;
  const initial = list(await worker.readFiles('T1'));
  assert.equal(initial?.[0]?.readable, false);
  assert.equal(initial?.[0]?.revision, 'unreadable');
  const work = join(root, 'tasks', 'T1', 'work');
  await chmod(work, 0);
  try {
    await assert.rejects(worker.readFiles('T1'), /Task files could not be read/);
    assert.equal(latest(observations), null);
    assert(observations.some(value => value.faults.some(fault => fault.task === 'T1' && fault.code === 'EACCES')));
    assert.equal(worker.healthy, false);
  } finally { await chmod(work, 0o700); }
  await chmod(denied, 0o600);
  const recovered = list(await worker.readFiles('T1'));
  assert.equal(recovered[0]?.readable, undefined);
  assert.equal(recovered[0]?.size, 7);
});

test('active Run polling notices activity and unwatched work, execution tails and failed stdout repair', async t => {
  const { root, observations, start } = await fixture(t);
  const folder = join(root, '.alpacawork', 'runs', 'R1');
  const tail = '.alpacawork/runs/R1/protocol/00000000-0000-0000-0000-000000000000/events/000000000001.json';
  await mkdir(join(root, tail, '..'), { recursive: true });
  const worker = start(); await worker.initialized;
  worker.observeRuns([{ id: 'R1' as RunId, task: 'T1', state: 'running' }]);
  worker.observeExecution([tail]);
  await until(() => observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R1')), 'Run baseline was not observed');
  observations.length = 0;
  await writeFile(join(folder, RUN_FILES.activity), '{}');
  await writeFile(join(root, 'tasks', 'T1', 'work', 'live.md'), 'live');
  await writeFile(join(root, tail), '{}');
  await until(() => observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R1')), 'activity change was not observed');
  await until(() => !!latest(observations), 'active Task work was not observed');
  await until(() => observations.some(value => value.paths.includes(tail)), 'published event tail was not observed');
  worker.updateRuns({ upsert: [{ id: 'R1' as RunId, task: 'T1', state: 'failed' }], remove: [] });
  await worker.repair(); // Establish the failed stdout baseline at the same public boundary.
  observations.length = 0;
  await writeFile(join(folder, RUN_FILES.stdout), 'failure repaired');
  await worker.repair();
  assert(observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R1')));
  worker.updateRuns({ upsert: [{ id: 'R2' as RunId, task: null, state: 'running' }], remove: ['R1' as RunId] });
  await worker.repair();
  assert(observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R2')));
  observations.length = 0;
  await writeFile(join(folder, RUN_FILES.stdout), 'removed Run changed');
  await worker.repair();
  assert(!observations.some(value => value.keys.some(key => key.kind === 'activity' && key.id === 'R1')));
  await worker.close();
  worker.updateRuns({ upsert: [{ id: 'R1' as RunId, task: 'T1', state: 'running' }], remove: [] });
  assert.equal(worker.healthy, false);
  await assert.rejects(worker.observeTask('T1'), /closing/);
});

test('late observations for unwatched Runs drop their runFileVersions and activity keys at the thread boundary', async t => {
  const observations: WorkspaceFileObservation[] = [];
  const worker = new FixtureWorker();
  const thread = WorkspaceFileThread.start('/fixture', value => observations.push(value), () => {
    queueMicrotask(() => worker.ready());
    return worker;
  });
  t.after(() => thread.close());
  await thread.initialized;

  thread.observeRuns([
    { id: 'R1' as RunId, task: 'T1', state: 'running' },
    { id: 'R2' as RunId, task: 'T1', state: 'running' },
  ]);
  thread.updateRuns({ upsert: [], remove: ['R1' as RunId] });
  observations.length = 0;

  worker.emit('message', {
    kind: 'observation',
    observation: {
      fileVersions: [{ task: 'T1', version: 'task-v1' }],
      runFileVersions: [
        { run: 'R1' as RunId, version: 'late-r1' },
        { run: 'R2' as RunId, version: 'live-r2' },
      ],
      keys: [
        { kind: 'activity', id: 'R1' },
        { kind: 'activity', id: 'R2' },
        { kind: 'files', id: 'T1' },
      ],
      paths: [],
      repair: false,
      healthy: true,
      faults: [],
    },
  } satisfies FileWorkerMessage);

  assert.equal(observations.length, 1);
  assert.deepEqual(observations[0]!.runFileVersions, [{ run: 'R2' as RunId, version: 'live-r2' }]);
  assert.deepEqual(observations[0]!.keys, [{ kind: 'activity', id: 'R2' }, { kind: 'files', id: 'T1' }]);
  assert.deepEqual(observations[0]!.fileVersions, [{ task: 'T1', version: 'task-v1' }]);

  thread.observeRuns([]);
  observations.length = 0;
  worker.emit('message', {
    kind: 'observation',
    observation: {
      fileVersions: [],
      runFileVersions: [{ run: 'R2' as RunId, version: 'late-r2' }],
      keys: [{ kind: 'activity', id: 'R2' }],
      paths: [],
      repair: false,
      healthy: true,
      faults: [],
    },
  } satisfies FileWorkerMessage);

  assert.equal(observations.length, 1);
  assert.deepEqual(observations[0]!.runFileVersions, []);
  assert.deepEqual(observations[0]!.keys, []);
});
