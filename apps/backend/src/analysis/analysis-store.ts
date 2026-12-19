import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { backendEntry } from '../app-paths.js';
import { ControlStore, openReadPointObserver, recordSequence, sameWriteMark, soundControlFile, type ChangeLog,
  type ReadPointObserver, type WriteMark } from '@alpacawork/db';
import { speaksForUser } from '@alpacawork/raw';
import { taskLogsOf } from '../control/task-history.js';
import { restoreId } from '../release/journal.js';
import { deliverablePrLinks, readNodes, ancestry, madeBefore, runFromRow, runRows, unitParts, unitSummary, assembleUnitFacts, taskWaste,
  type TaskNode, type Unit, type UnitSummary, type FactLaunch, type AnalysisFacts, type Waste } from './facts.js';
import { FailureDiagnostics } from './failure-diagnostics.js';
import { conversationKey, firstLaunch, modelRun, summarizeTaskLog, type ModelRun, type TaskHistorySummary } from './rules.js';
import { buildProcessFacts, type ProcessFacts } from './process-facts.js';
import { Slices, SLICE_MS } from './slices.js';
import { changeTargets, jsonIds, reconcileRuns, runStamp, taskStamps, targets } from './store-inputs.js';
import { createDerived, derivedFileMark, hasStoreSchema, isCorrupt, LOGIC_VERSION, SCHEMA_VERSION,
  readMeta, storedFacts, writeFacts, writeMeta, type AnalysisMeta } from './store-db.js';
import type { Activity } from './presence.js';

type TaskFact = { node: TaskNode; history?: TaskHistorySummary; actions?: number[]; prs?: string[] };
type RunFact = { created: string | null; launch: FactLaunch | null; unlaunchedOwner?: ModelRun & { task: string } };
const runTask = (fact: RunFact | undefined) => fact?.launch?.task ?? fact?.unlaunchedOwner?.task;
type Stamped<Fact> = { stamp: string; fact: Fact };
type Watermark = Pick<AnalysisMeta, 'record_schema_cookie' | 'last_record_seq'>;
type State = {
  meta: AnalysisMeta;
  tasks: Map<string, Stamped<TaskFact>>;
  runs: Map<string, Stamped<RunFact>>;
  groups: Map<string, Map<string, RunFact>>;
  sessions: Map<string, Set<FactLaunch>>;
  messages: Map<string, Activity[]>;
  tree: ReturnType<typeof ancestry>;
  data: AnalysisFacts;
};
const NO_ACTIONS = () => [];
// Fact loading is shared by every view. Its slice should not depend on which request arrived first.
const STORAGE_RESERVE_MS = SLICE_MS - 20;
type BuiltFacts = { rebuiltAt: string; tasks: number; units: number; runs: number };
const TASK_BATCH = 250;

async function coordinatorMessages(db: DatabaseSync, slices: Slices, ids?: Set<string>) {
  const messages = new Map<string, Activity[]>();
  if (ids && !ids.size) return messages;
  const sql = `SELECT q.id, q.submitted_at AS at, t.external_id AS task FROM requests q
    JOIN coordinator_conversations c ON c.id=q.conversation_id
    LEFT JOIN task_dialogues d ON d.request_id=q.id AND q.delivery_state <> 'aborted' LEFT JOIN tasks t ON t.id=d.task_uuid
    WHERE q.coordinator_turn_no IS NOT NULL AND q.body <> ''`;
  const rows = ids ? db.prepare(sql + ' AND q.id IN (SELECT value FROM json_each(?))').iterate(jsonIds(ids))
    : db.prepare(sql).iterate();
  for (const row of rows) {
    const id = String(row.id), actions = messages.get(id) ?? [];
    actions.push({ at: Date.parse(String(row.at)), task: row.task === null ? null : String(row.task) });
    messages.set(id, actions);
    if (slices.due) await slices.pause();
  }
  return messages;
}

function collectActivity(tasks: State['tasks'], messages: State['messages']) {
  // Capture inputs now. Earlier reads can still be counting their own snapshot at the next commit.
  const actions = [...tasks].filter(([, { fact }]) => fact.actions?.length);
  const linked = [...messages.values()];
  let assembled: Activity[] | undefined;
  return () => assembled ??= [...linked.flat(), ...actions.flatMap(([task, { fact }]) =>
    fact.actions!.map(at => ({ at, task })))].sort((a, b) => a.at - b.at);
}

function newState(meta: AnalysisMeta): State {
  const nodes = new Map<string, TaskNode>(), tree = ancestry(nodes);
  return { meta, tasks: new Map(), runs: new Map(), groups: new Map(), sessions: new Map(), messages: new Map(), tree,
    data: { nodes, units: new Map(), rootOf: tree.rootOf, usageRootOf: tree.usageRootOf, first: new Set(),
      process: new Map(), activity: NO_ACTIONS } };
}

function changeRun(state: State, id: string, next: Stamped<RunFact> | undefined, sessions: Set<string>) {
  const previous = state.runs.get(id)?.fact;
  const before = previous?.launch, after = next?.fact.launch;
  const oldTask = runTask(previous), newTask = runTask(next?.fact);
  if (oldTask) {
    const group = state.groups.get(oldTask)!;
    group.delete(id);
    if (!group.size) state.groups.delete(oldTask);
  }
  if (newTask) {
    let group = state.groups.get(newTask);
    if (!group) state.groups.set(newTask, group = new Map());
    group.set(id, next!.fact);
  }
  const oldSession = before && conversationKey(before), newSession = after && conversationKey(after);
  if (oldSession) {
    state.sessions.get(oldSession)!.delete(before);
    sessions.add(oldSession);
  }
  if (newSession) {
    let group = state.sessions.get(newSession);
    if (!group) state.sessions.set(newSession, group = new Set());
    group.add(after);
    sessions.add(newSession);
  }
  if (next) state.runs.set(id, next);
  else state.runs.delete(id);
}

async function firstRuns(state: State, dirty: Set<string>, first: Set<string>, slices: Slices) {
  for (const key of dirty) {
    const group = state.sessions.get(key)!;
    const earlier = firstLaunch(group);
    if (!earlier) state.sessions.delete(key);
    else {
      for (const launch of group) first.delete(launch.id);
      first.add(earlier.id);
    }
    if (slices.due) await slices.pause();
  }
  return first;
}

function assembleUnit(state: State, node: TaskNode, members: string[], nodes: ReadonlyMap<string, TaskNode>,
  summary: UnitSummary | undefined, memberIds: readonly string[]) {
  const histories = new Map<string, TaskHistorySummary>(), prs = new Map<string, ReadonlySet<string>>();
  for (const task of members) {
    const fact = state.tasks.get(task)?.fact;
    if (fact?.history) histories.set(task, fact.history);
    if (fact?.prs?.length) prs.set(task, new Set(fact.prs));
  }
  const history = unitParts(node.id, members, histories, prs);
  const launches: FactLaunch[] = [], wasteByTask = new Map<string, Waste>();
  let firstOwner: (ModelRun & { created_at: string }) | null = null;
  for (const task of state.tree.usageMembers.get(node.id) ?? []) {
    const runs = state.groups.get(task);
    if (!runs?.size) continue;
    const waste = taskWaste(task, nodes);
    for (const { created, launch, unlaunchedOwner } of runs.values()) {
      const model = launch ?? unlaunchedOwner;
      if (!summary && task === node.id && model && created) {
        const { id, agent, effort, model: name } = model;
        const candidate = { id, agent, effort, model: name, created_at: created };
        if (!firstOwner || madeBefore(candidate, firstOwner)) firstOwner = candidate;
      }
      if (launch) {
        launches.push(launch);
        if (waste) wasteByTask.set(task, waste);
      }
    }
  }
  const owner = firstOwner && { id: firstOwner.id, agent: firstOwner.agent, effort: firstOwner.effort, model: firstOwner.model };
  const kept = summary ?? unitSummary(node, history, owner, memberIds);
  return { unit: assembleUnitFacts(node, members, history.parts, kept, launches, wasteByTask), summary: kept };
}

function acceptedAt(unit: Unit | undefined) {
  return unit?.outcome.acceptedAt ? Date.parse(unit.outcome.acceptedAt) : null;
}

async function hydrate(db: DatabaseSync, meta: AnalysisMeta, slices: Slices) {
  const state = newState(meta), nodes = new Map<string, TaskNode>(), sessions = new Set<string>();
  for (const row of storedFacts(db, 'analysis_tasks')) {
    const fact = JSON.parse(String(row.fact)) as TaskFact;
    nodes.set(fact.node.id, fact.node);
    state.tasks.set(String(row.id), { fact, stamp: String(row.stamp) });
    if (slices.due) await slices.pause();
  }
  for (const row of storedFacts(db, 'analysis_runs')) {
    changeRun(state, String(row.id), { stamp: String(row.stamp), fact: JSON.parse(String(row.fact)) as RunFact }, sessions);
    if (slices.due) await slices.pause();
  }
  const tree = state.tree = ancestry(nodes), units = new Map<string, Unit>();
  for (const row of storedFacts(db, 'analysis_units')) {
    const id = String(row.id);
    const { unit } = assembleUnit(state, nodes.get(id)!, tree.members.get(id)!, nodes, JSON.parse(String(row.fact)) as UnitSummary, []);
    units.set(id, unit);
    if (slices.due) await slices.pause();
  }
  const process = new Map<string, ProcessFacts>();
  for (const row of storedFacts(db, 'analysis_process')) {
    process.set(String(row.id), JSON.parse(String(row.fact)) as ProcessFacts);
    if (slices.due) await slices.pause();
  }
  for (const row of storedFacts(db, 'analysis_messages')) {
    state.messages.set(String(row.id), JSON.parse(String(row.fact)) as Activity[]);
    if (slices.due) await slices.pause();
  }
  state.data = { nodes, units, rootOf: tree.rootOf, usageRootOf: tree.usageRootOf, process,
    first: await firstRuns(state, sessions, new Set(), slices), activity: collectActivity(state.tasks, state.messages) };
  return state;
}

function sourcePosition(db: DatabaseSync) {
  const workspace = String(db.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id);
  // A recreated watch advances the schema cookie and starts a new sequence.
  const watermark: Watermark = { record_schema_cookie: Number(db.prepare('PRAGMA schema_version').get()!.schema_version),
    last_record_seq: recordSequence(db) };
  return { workspace, watermark };
}

/**
 * The server's single owner of durable analysis facts. The facts published to readers are immutable.
 * Catch-up and rebuild prepare new facts from one control WAL snapshot, then publish only after the derived commit.
 */
export class AnalysisStore {
  private readonly directory: string;
  private readonly path: string;
  private readonly restore: string;
  private readonly diagnostics: FailureDiagnostics;
  private readonly release?: () => void;
  private state?: State;
  private mark: ReturnType<typeof derivedFileMark> = null;
  private observer?: ReadPointObserver;
  private external?: WriteMark;
  private turn: Promise<unknown> = Promise.resolve();
  private rebuilding?: Promise<BuiltFacts & { durationMs: number }>;
  private closed = false;

  constructor(private readonly root: string, private readonly tallySince: number, private readonly journal?: ChangeLog) {
    this.directory = join(root, '.alpacawork');
    this.path = join(this.directory, 'analysis.sqlite');
    this.restore = restoreId(root);
    this.diagnostics = new FailureDiagnostics(root);
    this.release = journal?.register('analysis');
  }

  close() {
    this.closed = true;
    this.release?.();
    this.observer?.close();
    this.diagnostics.close();
  }

  private enqueue<T>(work: () => Promise<T>) {
    const next = this.turn.then(() => {
      if (this.closed) throw new Error('Analysis store is closed');
      return work();
    });
    this.turn = next.catch(() => {});
    return next;
  }

  read<T>(before: (db: DatabaseSync) => T) {
    return this.enqueue(() => this.readControl(async (db, external) => {
      const extra = before(db);
      const { data: facts } = await this.sync(db, external, new Slices(STORAGE_RESERVE_MS));
      return { facts, extra };
    }));
  }

  rebuild() {
    if (this.rebuilding) return this.rebuilding;
    const start = performance.now();
    this.rebuilding = this.enqueue(() => this.publishReplacement(async path => {
      const worker = new Worker(backendEntry('analysis/rebuild-worker'), {
        workerData: { root: this.root, tallySince: this.tallySince, path, soundFile: soundControlFile(this.root) },
      });
      const result = await new Promise<BuiltFacts>((resolve, reject) => {
        let built: BuiltFacts | undefined, failure: Error | undefined;
        worker.once('message', (reply: BuiltFacts) => { built = reply; });
        worker.once('error', error => { failure = error; });
        worker.once('exit', code => {
          if (code === 0 && built) resolve(built);
          else reject(failure ?? new Error(`Analysis rebuild worker exited: ${code}`));
        });
      });
      return { ...result, durationMs: Math.round(performance.now() - start) };
    })).then(result => {
      this.state = undefined;
      return result;
    }).catch(error => { throw new Error('Could not rebuild analysis', { cause: error }); })
      .finally(() => { this.rebuilding = undefined; });
    return this.rebuilding;
  }

  private async readControl<T>(work: (db: DatabaseSync, external: WriteMark) => Promise<T>) {
    const observer = this.observer ??= openReadPointObserver(this.root);
    const store = new ControlStore(this.root, { busyTimeoutMs: 10_000 }, true);
    try {
      const { external } = observer.marks();
      return await store.readAsync(() => work(store.connection, external));
    } finally { store.close(); }
  }

  private async load(workspace: string, slices: Slices) {
    try {
      const db = new DatabaseSync(this.path, { readOnly: true });
      try {
        if (!hasStoreSchema(db)) return;
        const meta = readMeta(db);
        if (!meta || meta.workspace_id !== workspace || meta.restore_id !== this.restore || meta.schema_version !== SCHEMA_VERSION ||
          meta.logic_version !== LOGIC_VERSION || meta.tally_since !== this.tallySince) return;
        // Structural checks run once per opened file, across restarts or external replacement.
        if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') return;
        return await hydrate(db, meta, slices);
      } finally { db.close(); }
    } catch (error) {
      if (!isCorrupt(error)) throw error;
    }
  }

  private async sync(db: DatabaseSync, external: WriteMark, slices: Slices) {
    const live = this.journal?.read('analysis');
    const { workspace, watermark } = sourcePosition(db);
    const file = derivedFileMark(this.path);
    const previous = this.state;
    const held = file && (file === this.mark && previous?.meta.workspace_id === workspace
      ? previous : await this.load(workspace, slices));
    const changedOutside = this.external && !sameWriteMark(this.external, external);
    try {
      const next = held ? await this.catchUp(db, held, watermark, live, held === previous && !changedOutside, changedOutside === true, slices)
        : await this.publishReplacement(path => this.writeReplacement(db, path, workspace, watermark, slices));
      if (this.closed) throw new Error('Analysis store is closed');
      if (live) this.journal!.acknowledge('analysis', live.through);
      this.external = external;
      this.mark = derivedFileMark(this.path);
      return this.state = next;
    } catch (error) {
      this.state = undefined;
      throw new Error('Could not synchronize analysis', { cause: error });
    }
  }

  private async publishReplacement<T>(build: (path: string) => Promise<T>) {
    const temporary = mkdtempSync(join(this.directory, 'analysis-build-'));
    const path = join(temporary, 'analysis.sqlite');
    try {
      const result = await build(path);
      if (this.closed) throw new Error('Analysis store is closed');
      renameSync(path, this.path);
      return result;
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  }

  private async writeReplacement(db: DatabaseSync, path: string, workspace: string, watermark: Watermark, slices: Slices) {
    const derived = createDerived(path);
    try {
      const state = newState({ workspace_id: workspace, restore_id: this.restore, schema_version: SCHEMA_VERSION, logic_version: LOGIC_VERSION,
        tally_since: this.tallySince, ...watermark, last_rebuilt_at: '', last_synced_at: '' });
      await this.refresh(db, derived, state, watermark, null, slices);
      return state;
    } finally { derived.close(); }
  }

  /** Build an unpublished replacement in the caller's temporary directory. */
  buildFile(path: string): Promise<BuiltFacts> {
    return this.readControl(async db => {
      const { workspace, watermark } = sourcePosition(db);
      const { meta, data, runs } = await this.writeReplacement(db, path, workspace, watermark, new Slices());
      let tasks = 0;
      for (const node of data.nodes.values()) if (node.kind === 'task') tasks++;
      return { rebuiltAt: meta.last_rebuilt_at, tasks, units: data.units.size, runs: runs.size };
    });
  }

  private async catchUp(db: DatabaseSync, state: State, watermark: Watermark, live: ReturnType<ChangeLog['read']> | undefined,
    sameProcess: boolean, changedOutside: boolean, slices: Slices) {
    const through = watermark.last_record_seq, reset = watermark.record_schema_cookie !== state.meta.record_schema_cookie;
    const keys = reset || changedOutside && through === state.meta.last_record_seq ? null
      : await changeTargets(db, state.meta.last_record_seq, through, live, sameProcess, slices);
    if (keys && !keys.tasks.size && !keys.runs.size && !keys.messages.size && through === state.meta.last_record_seq) return state;
    const derived = new DatabaseSync(this.path);
    try {
      await this.refresh(db, derived, state, watermark, keys ?? targets(), slices, keys === null);
      return state;
    } finally { derived.close(); }
  }

  private async refresh(db: DatabaseSync, derived: DatabaseSync, state: State, watermark: Watermark,
    keys: ReturnType<typeof targets> | null, slices: Slices, reconcile = false) {
    const full = keys === null;
    const { tasks, runs, messages } = keys ?? targets();
    const stamps = await taskStamps(db, slices, full || reconcile ? undefined : tasks);
    const readMessages = await coordinatorMessages(db, slices, full || reconcile ? undefined : messages);
    if (reconcile) {
      for (const [id, stamp] of stamps) if (state.tasks.get(id)?.stamp !== stamp) tasks.add(id);
      for (const id of state.tasks.keys()) if (!stamps.has(id)) tasks.add(id);
      await reconcileRuns(db, slices, new Map([...state.runs].map(([id, { stamp }]) => [id, stamp])), runs);
      for (const [id, entries] of readMessages) {
        if (JSON.stringify(entries) !== JSON.stringify(state.messages.get(id))) messages.add(id);
      }
      for (const id of state.messages.keys()) if (!readMessages.has(id)) messages.add(id);
    }
    const previous = state.data;
    const updatedNodes = tasks.size || full ? new Map(previous.nodes) : undefined;
    const nodes = updatedNodes ?? previous.nodes;
    const read = full || tasks.size ? await readNodes(db, slices, full ? undefined : tasks) : [];
    const readIds = new Set(read.map(node => node.id));
    if (updatedNodes) {
      for (const id of tasks) if (!readIds.has(id)) updatedNodes.delete(id);
      for (const node of read) updatedNodes.set(node.id, node);
    }
    if (full) for (const node of read) tasks.add(node.id);

    derived.exec('BEGIN');
    try {
      const writeTask = writeFacts(derived, 'analysis_tasks', true);
      const readTasks = read.filter(node => node.kind === 'task');
      const links = await deliverablePrLinks(db, readTasks, slices, full);
      let activityChanged = full;
      for (const id of tasks) if (!readIds.has(id)) {
        activityChanged ||= !!state.tasks.get(id)?.fact.actions?.length;
        state.tasks.delete(id);
        writeTask(id, undefined);
      }
      for (const node of read) {
        if (node.kind === 'project') {
          const fact = { node }, stamp = stamps.get(node.id)!;
          state.tasks.set(node.id, { fact, stamp });
          writeTask(node.id, fact, stamp);
        }
        if (slices.due) await slices.pause();
      }
      for (let at = 0; at < readTasks.length; at += TASK_BATCH) {
        const batch = readTasks.slice(at, at + TASK_BATCH), logs = taskLogsOf(db, batch.map(node => node.internal));
        for (const node of batch) {
          const log = logs.get(node.internal) ?? [];
          const actions = log.flatMap(entry => speaksForUser(entry.actor) ? [Date.parse(entry.at)] : []);
          const oldActions = state.tasks.get(node.id)?.fact.actions ?? [];
          if (!activityChanged) activityChanged = oldActions.length !== actions.length || oldActions.some((value, index) => actions[index] !== value);
          const fact = { node, history: summarizeTaskLog(log), actions, prs: [...links.get(node.id) ?? []] };
          const stamp = stamps.get(node.id)!;
          state.tasks.set(node.id, { fact, stamp });
          writeTask(node.id, fact, stamp);
          if (slices.due) await slices.pause();
        }
      }

      const writeMessage = writeFacts(derived, 'analysis_messages');
      for (const id of full ? readMessages.keys() : messages) {
        const entry = readMessages.get(id);
        if (entry) state.messages.set(id, entry);
        else state.messages.delete(id);
        writeMessage(id, entry);
        activityChanged = true;
        if (slices.due) await slices.pause();
      }

      const affected = new Set(tasks), sessions = new Set<string>();
      const updatedFirst = full || runs.size ? new Set(previous.first) : undefined;
      const writeRun = writeFacts(derived, 'analysis_runs', true);
      const missing = new Set(runs);
      const applyRun = (id: string, next?: Stamped<RunFact>) => {
        const before = runTask(state.runs.get(id)?.fact), after = runTask(next?.fact);
        if (before) affected.add(before);
        if (after) affected.add(after);
        updatedFirst?.delete(id);
        changeRun(state, id, next, sessions);
        writeRun(id, next?.fact, next?.stamp);
      };
      let batch: { id: string; fact: RunFact; stamp: string; failure: ReturnType<typeof runFromRow>['failure'] }[] = [];
      const flushRuns = async () => {
        if (!batch.length) return;
        const causes = await this.diagnostics.causes(batch.flatMap(entry => entry.failure ? [entry.failure] : []), slices);
        for (const { id, fact, stamp } of batch) {
          if (fact.launch) fact.launch.failure = causes.get(id) ?? null;
          applyRun(id, { fact, stamp });
          if (slices.due) await slices.pause();
        }
        batch = [];
      };
      for (const row of runRows(db, this.tallySince, full ? undefined : runs)) {
        const { run, launch, failure } = runFromRow(row);
        missing.delete(run.id);
        const created = run.role === 'owner' ? run.created_at : null;
        const fact: RunFact = { created, launch, ...created && !launch && { unlaunchedOwner: { ...modelRun(run), task: run.task } } };
        batch.push({ id: run.id, fact, stamp: runStamp(String(row.record)), failure });
        if (batch.length >= TASK_BATCH) await flushRuns();
        if (slices.due) await slices.pause();
      }
      await flushRuns();
      for (const id of missing) {
        applyRun(id);
        if (slices.due) await slices.pause();
      }
      const first = updatedFirst ? await firstRuns(state, sessions, updatedFirst, slices) : previous.first;

      const moved = full || read.some(node => {
        const old = previous.nodes.get(node.id);
        return !old || old.parent !== node.parent || old.project !== node.project || old.lifecycle !== node.lifecycle;
      }) || tasks.size > readIds.size;
      const tree = state.tree = moved ? ancestry(nodes) : state.tree;
      const dirty = new Set(full ? tree.members.keys() : []);
      const scopes = [[previous.rootOf, tree.rootOf], [previous.usageRootOf, tree.usageRootOf]] as const;
      if (!full) for (const [before, after] of scopes) {
        for (const id of affected) {
          const oldRoot = before.get(id), root = after.get(id);
          if (oldRoot) dirty.add(oldRoot);
          if (root) dirty.add(root);
        }
        if (moved) for (const [id, root] of before) {
          const next = after.get(id);
          if (root !== next) { dirty.add(root); if (next) dirty.add(next); }
          if (slices.due) await slices.pause();
        }
      }
      const units = new Map(previous.units);
      const writeUnit = writeFacts(derived, 'analysis_units');
      const workers = new Map<string, string[]>();
      if (dirty.size) {
        const statement = 'SELECT task_id,id FROM placements WHERE responsible=0';
        const rows = full ? db.prepare(statement).iterate()
          : db.prepare(statement + ' AND task_id IN (SELECT value FROM json_each(?))').iterate(jsonIds(dirty));
        for (const row of rows) {
          const id = String(row.task_id), group = workers.get(id) ?? [];
          group.push(String(row.id));
          workers.set(id, group);
          if (slices.due) await slices.pause();
        }
      }
      for (const id of dirty) {
        const node = nodes.get(id), group = tree.members.get(id), old = previous.units.get(id);
        const made = node && group ? assembleUnit(state, node, group, nodes, undefined, workers.get(id) ?? []) : undefined;
        if (made) units.set(id, made.unit);
        else units.delete(id);
        writeUnit(id, made?.summary);
        if (full || acceptedAt(old) !== acceptedAt(made?.unit) || old?.taskIds !== group) {
          for (const task of old?.taskIds ?? []) tasks.add(task);
          for (const task of group ?? []) tasks.add(task);
        }
        if (slices.due) await slices.pause();
      }

      const process = new Map(previous.process);
      const selected = [];
      for (const id of tasks) {
        const node = nodes.get(id), root = tree.rootOf.get(id), unit = root && units.get(root);
        const at = unit ? acceptedAt(unit) : null;
        if (node && unit && at !== null && Date.parse(node.created) <= at) selected.push({ node, accepted: { unit, at } });
        if (slices.due) await slices.pause();
      }
      const made = selected.length ? await buildProcessFacts(db, selected, slices) : new Map<string, ProcessFacts>();
      const writeProcess = writeFacts(derived, 'analysis_process');
      for (const id of tasks) {
        const fact = made.get(id);
        if (fact) process.set(id, fact);
        else if (!process.delete(id)) continue;
        writeProcess(id, fact);
        if (slices.due) await slices.pause();
      }

      const now = new Date().toISOString();
      const meta = { ...state.meta, ...watermark, last_synced_at: now, last_rebuilt_at: full ? now : state.meta.last_rebuilt_at };
      const activity = activityChanged ? collectActivity(state.tasks, state.messages) : previous.activity;
      if (this.closed) throw new Error('Analysis store is closed');
      writeMeta(derived, meta);
      derived.exec('COMMIT');
      state.meta = meta;
      state.data = { nodes, units, rootOf: tree.rootOf, usageRootOf: tree.usageRootOf, first, process, activity };
    } catch (error) {
      derived.exec('ROLLBACK');
      throw error;
    }
  }
}
