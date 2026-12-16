import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Problem } from '@alpacawork/core';
import type { AnalysisTurnDetail, AnalysisTurnsInput, AnalysisTurnsList } from '@alpacawork/contract/analysis';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { coordinatorRunRecordSchema, runNumber, runRecordSchema, type RunRecord } from '@alpacawork/contract/run';
import { openControlDatabase, openReadPointObserver, taskHash, type ChangeKey } from '@alpacawork/db';
import { resultDecisionSchema } from '@alpacawork/raw';
import { storedTaskLogSchema, type TaskActor, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { TALLY_VERSION, type Tally } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { AnalysisTurnReader, readFullAnalysisTurns, type AnalysisTurnReaderHooks } from '@alpacawork/backend/test-dist/analysis/turn-reads.js';
import { turnIndex, turnMaterial, type Turn, type TurnIndex } from '@alpacawork/backend/test-dist/analysis/turns.js';
import { insertDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';
import type { PublishedFrame, RecordsReader } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { messageRowOf } from '@alpacawork/backend/test-dist/receiver/record-queries.js';
import { DatabaseWorkspaceRecords, emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import type { RecordChangeRow } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { noOutputs, noProduced } from '@alpacawork/backend/test-dist/runs/step-evidence.js';
import { createAnalysisTraceScene } from '../scripts/dev-fixtures/analysis-trace-scene.ts';
import { removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { coordinatorRecord, record } from './runs-fixtures.ts';

const pv = (n: number) => n as ProjectionVersion;
const human: TaskActor = { kind: 'human' };
const GENERATION = 'cluster-equivalence-gen';
const TIME_ZONE = 'UTC';
const BY_AXES = ['model', 'agent', 'effort', 'role', 'project', 'decision', 'skill', 'mcp'] as const;
const ORDER_VALUES = ['tokens', 'output', 'runMs', 'wall', 'launches'] as const;

function makeFrame(records: RecordsReader, generation = GENERATION): PublishedFrame {
  return {
    records,
    index: {} as PublishedFrame['index'],
    generation,
    revision: records.pv,
  };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type CapturedError = { code: string; message: string };
async function captureOutcome<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: CapturedError }> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    assert.ok(error instanceof Problem, `Expected Problem, got ${String(error)}`);
    return { ok: false, error: { code: error.code, message: error.message } };
  }
}

function createHarness(t: TestContext) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'analysis-turns-cluster-')));
  const root = join(area, 'workspace');
  const scene = createAnalysisTraceScene(root);
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  const observer = openReadPointObserver(root);

  t.after(() => {
    observer.close();
    db.close();
    removeWorkspace(root);
    rmSync(area, { recursive: true, force: true });
  });

  const queuedKeys: ChangeKey[] = [];
  const recordKey = (key: ChangeKey) => { queuedKeys.push(key); };

  // Base timestamps after the scene's records so new mutations sort deterministically.
  const baseMs = Date.parse(scene.overnightAt) + 60 * 60_000;
  let tick = 0;
  const nextAt = () => new Date(baseMs + (++tick) * 60_000).toISOString();
  let taskNumber = Number(db.prepare('SELECT next_number FROM task_sequence').get()!.next_number) + 10;
  let nextRunNo = Number(db.prepare('SELECT next_number FROM run_sequence').get()!.next_number) + 10;
  let version = 0;

  // Build synthetic tallies for a few runs so `skill` and `mcp` axes have concrete groups.
  const tallies = new Map<string, Tally>();
  const models = new Map<string, string>([['codex', 'gpt-6.1-terra']]);
  const existingRuns = db.prepare('SELECT id FROM runs ORDER BY id LIMIT 6').all() as { id: number }[];
  for (const [idx, row] of existingRuns.entries()) {
    tallies.set(`R${row.id}`, {
      v: TALLY_VERSION,
      provider: 'fixture',
      model: idx % 2 === 0 ? 'gpt-6.2-sol' : 'gpt-6.1-terra',
      tools: {},
      mcp: idx % 2 === 0 ? { 'alpacawork:task_get': 2 } : { 'alpacawork:task_list': 1 },
      skills: idx % 3 === 0 ? { 'billing-review': 1 } : { 'release-check': 1 },
      subagentTools: 0,
      outputs: noOutputs(),
      produced: noProduced(),
      basis: [],
      state: 'complete',
    });
  }

  const getTaskUuid = (externalId: string): string =>
    String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(externalId)!.id);

  const nextOrdinal = (taskUuid: string): number =>
    Number(db.prepare('SELECT coalesce(max(ordinal), -1) + 1 AS next FROM task_log WHERE task_id=?').get(taskUuid)!.next);

  const createProject = (title: string, parentExternalId: string | null = null) => {
    const num = taskNumber++;
    const id = `P${num}`;
    const uuid = `cluster-proj-${num}`;
    const parentUuid = parentExternalId ? getTaskUuid(parentExternalId) : null;
    const at = nextAt();
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,settings,created_at,updated_at)
      VALUES(?,'project',?,?,NULL,?,'active','todo',0,0,1,'{"color":"#4f46e5"}',?,?)`).run(uuid, num, parentUuid, title, at, at);
    recordKey({ kind: 'task', id });
    return { id, uuid };
  };

  const createTask = (title: string, projectExternalId: string, parentExternalId?: string, state: 'todo' | 'doing' | 'waiting' | 'done' = 'done', forcedNumber?: number) => {
    const num = forcedNumber ?? taskNumber++;
    if (forcedNumber !== undefined && forcedNumber >= taskNumber) taskNumber = forcedNumber + 1;
    const id = `T${num}`;
    const uuid = `cluster-task-${num}`;
    const projectUuid = getTaskUuid(projectExternalId);
    const parentUuid = parentExternalId ? getTaskUuid(parentExternalId) : projectUuid;
    const owner = `${uuid}-owner`;
    const at = nextAt();
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
      VALUES(?,'task',?,?,?,?,'active',?,0,?,1,?,?)`)
      .run(uuid, num, parentUuid, projectUuid, title, state, parentExternalId ? 0 : 1, at, at);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
      VALUES(?,?,'fixture-agent','codex',1,1,?)`).run(owner, id, at);
    const logId = `${uuid}-created`;
    const entry = storedTaskLogSchema.parse({
      id: logId, at, kind: 'created', actor: human, title: 'Created', description: null,
      fromState: null, toState: 'todo', userRequested: !parentExternalId,
    });
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES(?,?,0,?,NULL)')
      .run(logId, uuid, JSON.stringify(entry));
    recordKey({ kind: 'task', id });
    recordKey({ kind: 'placement', id: owner });
    recordKey({ kind: 'log', id: logId });
    return { id, uuid, owner };
  };

  const insertLog = (taskId: string, kind: TaskLog['kind'], fields: Partial<TaskLog> = {}, id?: string) => {
    const uuid = getTaskUuid(taskId);
    const ord = nextOrdinal(uuid);
    const logId = id ?? `${uuid}-log-${ord}`;
    const at = fields.at ?? nextAt();
    const entry = storedTaskLogSchema.parse({
      id: logId, at, kind, actor: human, title: null, description: null, fromState: null, toState: null, ...fields,
    });
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES(?,?,?,?,NULL)')
      .run(logId, uuid, ord, JSON.stringify(entry));
    recordKey({ kind: 'task', id: taskId });
    recordKey({ kind: 'log', id: logId });
    return { logId, at };
  };

  const insertTaskRequestAndRun = (opts: {
    taskId: string;
    placementId: string;
    words: string;
    author?: TaskActor;
    purpose?: 'instruction' | 'return_continuation' | 'review_send_back';
    callerRunId?: string;
    model?: string;
    effort?: string;
    live?: boolean;
    into?: string | null;
    state?: RunRecord['state'];
    requestId?: string;
    reason?: Record<string, unknown>;
  }) => {
    const uuid = getTaskUuid(opts.taskId);
    const rNum = ++nextRunNo;
    const runId = `R${rNum}`;
    const reqId = opts.requestId ?? `${uuid}-req-${rNum}`;
    const createdAt = nextAt();
    const startedAt = nextAt();
    const endedAt = opts.live ? null : nextAt();
    const author = opts.author ?? human;
    const purpose = opts.purpose ?? 'instruction';
    let waitCycleId: string | null = null;
    if (purpose !== 'return_continuation' && author.kind === 'placement') {
      const authorTaskRow = db.prepare('SELECT task_id FROM placements WHERE id=?').get(author.placementId) as { task_id: string } | undefined;
      const cycleTaskId = authorTaskRow?.task_id ?? opts.taskId;
      const openCycle = db.prepare('SELECT id FROM wait_cycles WHERE task_id=? AND closed_at IS NULL').get(cycleTaskId) as { id: string } | undefined;
      if (openCycle) {
        waitCycleId = openCycle.id;
      } else {
        waitCycleId = `cycle-${reqId}`;
        db.prepare('INSERT INTO wait_cycles(id,task_id,opened_at) VALUES(?,?,?)')
          .run(waitCycleId, cycleTaskId, createdAt);
      }
    }
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id,reason)
      VALUES(?,?,?,1,?,'new',?,?,?,?,'queued',?,?)`)
      .run(reqId, opts.taskId, opts.placementId, taskHash(uuid, 1), opts.words, purpose, JSON.stringify(author), createdAt, waitCycleId,
        opts.reason ? JSON.stringify(opts.reason) : null);
    const saved = runRecordSchema.parse(record(runId, {
      task: opts.taskId,
      placementId: opts.placementId,
      requestId: reqId,
      agent: 'codex',
      role: 'owner',
      cwd: root,
      caller: opts.callerRunId ? { run: opts.callerRunId } : null,
      state: opts.state ?? (opts.live ? 'running' : 'succeeded'),
      into: opts.into ?? null,
      created_at: createdAt,
      started_at: startedAt,
      ended_at: endedAt,
      exit: opts.live ? null : { code: 0, signal: null },
      pids: { manager: 2_100_000_000 + rNum * 2, agent: 2_100_000_001 + rNum * 2 },
      launch: inertFixtureLaunch('codex', { model: opts.model ?? 'gpt-6.2-sol', effort: opts.effort ?? 'high' }),
      usage: opts.live ? null : {
        includesEarlier: false,
        conversation: null,
        run: { input: 2_000 + rNum, output: 300 + (rNum % 50), cacheRead: 100, cacheWrite: 50 },
      },
    }));
    db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,'present')")
      .run(rNum, JSON.stringify(saved), opts.words, 'Done.');
    if (purpose === 'instruction') {
      const ord = nextOrdinal(uuid);
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry,request_id) VALUES(?,?,?,NULL,?)')
        .run(reqId, uuid, ord, reqId);
    }
    recordKey({ kind: 'task', id: opts.taskId });
    recordKey({ kind: 'request', id: reqId });
    recordKey({ kind: 'run', id: runId });
    return { reqId, runId, createdAt, startedAt, endedAt };
  };

  let convCounter = 1;
  const createConversation = () => {
    const id = `00000000-0000-4000-8000-${String(convCounter++).padStart(12, '0')}`;
    const at = nextAt();
    db.prepare('UPDATE coordinator_conversations SET cleared_at=? WHERE cleared_at IS NULL').run(at);
    db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES(?,?)').run(id, at);
    return id;
  };

  let turnNo = 0;
  const insertCoordinatorRun = (opts: {
    conversationId: string;
    messageId: string;
    body: string;
    result?: string;
    state?: 'succeeded' | 'joined' | 'failed' | 'running';
    into?: string | null;
    supersededBy?: string | null;
    live?: boolean;
    endedAt?: string | null;
  }) => {
    const createdAt = nextAt();
    const startedAt = nextAt();
    const live = opts.live ?? opts.state === 'running';
    const endedAt = live ? null : (opts.endedAt ?? nextAt());
    const rNum = ++nextRunNo;
    const runId = `R${rNum}`;
    const prior = db.prepare('SELECT id FROM runs WHERE request_id=? ORDER BY id ASC').all(opts.messageId) as { id: number }[];
    const state = opts.state ?? (live ? 'running' : 'succeeded');
    const saved = coordinatorRecord(runId, {
      conversationId: opts.conversationId,
      requestId: opts.messageId,
      ...(prior.length > 0 ? { attempt: prior.length, firstRunId: `R${prior[0]!.id}` as const } : {}),
      agent: 'codex',
      cwd: root,
      state,
      reason: state === 'failed' ? 'exit' : null,
      into: opts.into ?? null,
      ...(opts.supersededBy ? { supersededBy: opts.supersededBy } : {}),
      created_at: createdAt,
      started_at: startedAt,
      ended_at: endedAt,
      exit: live ? null : { code: state === 'failed' ? 1 : 0, signal: null },
      pids: { manager: 2_200_000_000 + rNum * 2, agent: 2_200_000_001 + rNum * 2 },
      launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'high' }),
      usage: live ? null : {
        includesEarlier: false,
        conversation: null,
        run: { input: 1_500 + rNum, output: 200, cacheRead: 0, cacheWrite: 0 },
      },
    });
    db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,'present')")
      .run(rNum, JSON.stringify(saved), opts.body, opts.result ?? `Coordinator reply to ${opts.messageId}`);
    recordKey({ kind: 'conversation', id: opts.conversationId });
    recordKey({ kind: 'request', id: opts.messageId });
    recordKey({ kind: 'run', id: runId });
    return { runId, createdAt, startedAt, endedAt };
  };

  const insertCoordinatorMessage = (opts: {
    conversationId: string;
    messageId: string;
    body: string;
    result?: string;
    state?: 'succeeded' | 'joined' | 'failed' | 'running';
    into?: string | null;
    supersededBy?: string | null;
    live?: boolean;
    skipRun?: boolean;
    linkedTasks?: readonly string[];
  }) => {
    const createdAt = nextAt();
    db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES(?,?,'new',?,'instruction','{"kind":"human"}',?,'queued',?)`)
      .run(opts.messageId, opts.conversationId, opts.body, createdAt, ++turnNo);
    const run = opts.skipRun ? null : insertCoordinatorRun({
      conversationId: opts.conversationId,
      messageId: opts.messageId,
      body: opts.body,
      result: opts.result,
      state: opts.state,
      into: opts.into,
      supersededBy: opts.supersededBy,
      live: opts.live,
    });
    for (const taskId of opts.linkedTasks ?? []) {
      db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(getTaskUuid(taskId), opts.messageId);
      recordKey({ kind: 'task', id: taskId });
      recordKey({ kind: 'dialogue', id: JSON.stringify([getTaskUuid(taskId), opts.messageId]) });
    }
    recordKey({ kind: 'conversation', id: opts.conversationId });
    recordKey({ kind: 'request', id: opts.messageId });
    return { messageId: opts.messageId, runId: run?.runId ?? '', createdAt, endedAt: run?.endedAt ?? null };
  };

  const updateCoordinatorRun = (runId: string, patch: (current: Record<string, unknown>) => Record<string, unknown>, extraKeys: readonly ChangeKey[] = []) => {
    const num = runNumber(runId as `R${number}`);
    const row = db.prepare('SELECT record FROM runs WHERE id=?').get(num) as { record: string };
    const updated = coordinatorRunRecordSchema.parse(patch(JSON.parse(row.record) as Record<string, unknown>));
    db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(updated), num);
    recordKey({ kind: 'run', id: runId });
    for (const key of extraKeys) recordKey(key);
    return updated;
  };

  // Seed two extra projects (P2 and child P3 under P2) plus baseline tasks before initial load.
  const proj2 = createProject('Second project');
  const proj3 = createProject('Child project under P2', proj2.id);
  const taskP2A = createTask('P2 anchor task', proj2.id);
  const taskP2AFirst = insertTaskRequestAndRun({
    taskId: taskP2A.id, placementId: taskP2A.owner, words: 'Initial work in P2.',
    reason: { placed: { code: 'lighter' } },
  });
  const taskP3A = createTask('P3 nested task', proj3.id);
  insertTaskRequestAndRun({ taskId: taskP3A.id, placementId: taskP3A.owner, words: 'Initial work in P3.' });
  const independentTask = createTask('Completely independent cluster task', 'P1');
  const independentFirst = insertTaskRequestAndRun({
    taskId: independentTask.id, placementId: independentTask.owner, words: 'Independent cluster task work.',
  });
  // Add one live running Run so fixed `Date.now()` exercises `runMs`/`live` parity.
  const liveTask = createTask('Live running task', 'P1', undefined, 'doing');
  insertTaskRequestAndRun({ taskId: liveTask.id, placementId: liveTask.owner, words: 'Still running work.', live: true });

  // Update sequence tables.
  db.prepare('UPDATE task_sequence SET next_number=?').run(taskNumber);
  db.prepare('UPDATE run_sequence SET next_number=?').run(nextRunNo + 1);

  queuedKeys.length = 0;
  let records: DatabaseWorkspaceRecords = emptyWorkspaceRecords(root).load(db, pv(++version), observer.marks());

  const publish = (keys: readonly ChangeKey[], write: () => void, reload: readonly string[] = []) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      write();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      queuedKeys.length = 0;
      throw error;
    }
    const collected: ChangeKey[] = [...queuedKeys, ...keys];
    queuedKeys.length = 0;
    const next = records.advance(db, collected, pv(++version), reload, { marks: observer.marks() }).next;
    records = next;
    return makeFrame(records);
  };

  const publishReload = (tasks: readonly string[], write: () => void, extraKeys: readonly ChangeKey[] = []) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      write();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      queuedKeys.length = 0;
      throw error;
    }
    const collected: ChangeKey[] = [...queuedKeys, ...extraKeys];
    queuedKeys.length = 0;
    const next = records.reloadBundles(db, tasks, pv(++version), collected, { marks: observer.marks() }).next;
    records = next;
    return makeFrame(records);
  };

  const publishUndeclared = (write: () => void) => {
    const beforeSeq = Number((db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM record_changes').get() as { seq: number }).seq);
    db.exec('BEGIN IMMEDIATE');
    try {
      write();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      queuedKeys.length = 0;
      throw error;
    }
    queuedKeys.length = 0;
    const rows = db.prepare(
      'SELECT seq, tbl, op, old_pk, new_pk, old_link, new_link FROM record_changes WHERE seq > ? ORDER BY seq',
    ).all(beforeSeq) as unknown as RecordChangeRow[];
    const sequence = Number((db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM record_changes').get() as { seq: number }).seq);
    assert.ok(rows.length > 0, 'Expected undeclared DB mutation to emit record_changes rows');
    const next = records.advance(db, [], pv(++version), [], {
      changes: { rows, sequence },
      marks: observer.marks(),
    }).next;
    records = next;
    return makeFrame(records);
  };

  const reloadGeneration = (generation: string) => {
    queuedKeys.length = 0;
    const next = emptyWorkspaceRecords(root).load(db, pv(++version), observer.marks());
    records = next;
    return makeFrame(records, generation);
  };

  return {
    root,
    db,
    observer,
    scene,
    tallies,
    models,
    proj2,
    proj3,
    taskP2A,
    taskP2AFirst,
    taskP3A,
    independentTask,
    independentFirst,
    liveTask,
    get records() { return records; },
    currentFrame: (generation = GENERATION) => makeFrame(records, generation),
    nextAt,
    getTaskUuid,
    createProject,
    createTask,
    insertLog,
    insertTaskRequestAndRun,
    createConversation,
    insertCoordinatorRun,
    insertCoordinatorMessage,
    updateCoordinatorRun,
    publish,
    publishReload,
    publishUndeclared,
    reloadGeneration,
    fixedNow: baseMs + 200 * 60_000,
  };
}

async function assertEquivalent(
  reader: AnalysisTurnReader,
  frame: PublishedFrame,
  input: AnalysisTurnsInput,
  ownProject: string | null,
  models: ReadonlyMap<string, string>,
  tallies: ReadonlyMap<string, Tally>,
  label: string,
) {
  const [actual, expected] = await withFrozenReads(() => Promise.all([
    captureOutcome(() => reader.read(frame, input, ownProject, TIME_ZONE, models, tallies)),
    captureOutcome(() => readFullAnalysisTurns(frame, input, ownProject, TIME_ZONE, models, tallies)),
  ]));
  if (expected.ok) {
    assert.equal(actual.ok, true, `${label}: expected success, got error ${!actual.ok ? JSON.stringify(actual.error) : ''}`);
    assert.equal(JSON.stringify(actual.value), JSON.stringify(expected.value), `${label}: JSON output mismatch`);
    return expected.value;
  }
  assert.equal(actual.ok, false, `${label}: expected Problem ${JSON.stringify(expected.error)}, got success`);
  assert.deepEqual(actual.error, expected.error, `${label}: Problem code/message mismatch`);
  return null;
}

async function verifyAllInputs(
  reader: AnalysisTurnReader,
  frame: PublishedFrame,
  opts: {
    models: ReadonlyMap<string, string>;
    tallies: ReadonlyMap<string, Tally>;
    projects: readonly string[];
    subtreeTask: string;
    singleTask: string;
    otherProjectTask: string;
    deletedTask?: string;
    stage: string;
  },
) {
  const scopes: readonly { label: string; project?: string; ownProject: string | null }[] = [
    { label: 'all', ownProject: null },
    ...opts.projects.map(project => ({ label: `project:${project}`, project, ownProject: null })),
    ...opts.projects.map(project => ({ label: `run:${project}`, ownProject: project })),
  ];

  // 1. All scopes: default list, task filter, subtree filter, pagination, invalid cursor.
  for (const scope of scopes) {
    const base: AnalysisTurnsInput = { period: 'all', ...(scope.project ? { project: scope.project } : {}) };
    const listed = await assertEquivalent(reader, frame, { ...base, limit: 100 }, scope.ownProject, opts.models, opts.tallies,
      `${opts.stage}/${scope.label}/list`) as AnalysisTurnsList;

    // Cursor pagination across pages.
    let cursor: string | undefined;
    let pages = 0;
    const seen = new Set<string>();
    do {
      const page = await assertEquivalent(reader, frame, { ...base, limit: 2, ...(cursor ? { cursor } : {}) },
        scope.ownProject, opts.models, opts.tallies, `${opts.stage}/${scope.label}/page-${pages}`) as AnalysisTurnsList;
      for (const row of page.rows ?? []) seen.add(row.turn);
      cursor = page.cursor ?? undefined;
      pages++;
    } while (cursor && pages < 5);
    assert.ok(seen.size <= listed.total);

    // Invalid cursor error.
    await assertEquivalent(reader, frame, { ...base, cursor: 'not-a-valid-cursor' },
      scope.ownProject, opts.models, opts.tallies, `${opts.stage}/${scope.label}/bad-cursor`);

    // Missing turn error.
    await assertEquivalent(reader, frame, { ...base, turn: 'missing-turn-id' },
      scope.ownProject, opts.models, opts.tallies, `${opts.stage}/${scope.label}/missing-turn`);
  }

  // 2. All `by` axes (plus key drill-down), `decision` / `reason` filters, and `value` sorts in full scope.
  for (const by of BY_AXES) {
    const view = await assertEquivalent(reader, frame, { period: 'all', by, limit: 100 }, null, opts.models, opts.tallies,
      `${opts.stage}/by:${by}`) as AnalysisTurnsList;
    const firstKey = view.breakdown?.rows[0]?.key;
    if (firstKey) {
      await assertEquivalent(reader, frame, { period: 'all', by, key: firstKey, limit: 100 }, null, opts.models, opts.tallies,
        `${opts.stage}/by:${by}/key:${firstKey}`);
    }
  }
  for (const decision of ['fix', 'adopted', 'continue', 'none', 'unknown'] as const) {
    await assertEquivalent(reader, frame, { period: 'all', decision, limit: 100 }, null, opts.models, opts.tallies,
      `${opts.stage}/decision:${decision}`);
  }
  for (const reason of ['decision:shortfall', 'placed:lighter'] as const) {
    await assertEquivalent(reader, frame, { period: 'all', reason, limit: 100 }, null, opts.models, opts.tallies,
      `${opts.stage}/reason:${reason}`);
  }
  for (const value of ORDER_VALUES) {
    await assertEquivalent(reader, frame, { period: 'all', value, limit: 100 }, null, opts.models, opts.tallies,
      `${opts.stage}/value:${value}`);
  }

  // 3. Task and subtree scope.
  await assertEquivalent(reader, frame, { period: 'all', task: opts.singleTask, limit: 100 }, null, opts.models, opts.tallies,
    `${opts.stage}/task:${opts.singleTask}`);
  await assertEquivalent(reader, frame, { period: 'all', task: opts.subtreeTask, scope: 'subtree', limit: 100 }, null, opts.models, opts.tallies,
    `${opts.stage}/subtree:${opts.subtreeTask}`);

  // 4. Out-of-scope errors (task, project, deleted task, out-of-scope turn).
  await assertEquivalent(reader, frame, { period: 'all', task: opts.otherProjectTask }, 'P1', opts.models, opts.tallies,
    `${opts.stage}/out-of-scope-task`);
  await assertEquivalent(reader, frame, { period: 'all', project: opts.projects[1] }, 'P1', opts.models, opts.tallies,
    `${opts.stage}/out-of-scope-project`);
  if (opts.deletedTask) {
    await assertEquivalent(reader, frame, { period: 'all', task: opts.deletedTask }, null, opts.models, opts.tallies,
      `${opts.stage}/deleted-task`);
  }

  // 5. Detail for EVERY turn in full scope + job lookup (origin, request, missing job) + detail pagination.
  const allTurns = await assertEquivalent(reader, frame, { period: 'all', limit: 500 }, null, opts.models, opts.tallies,
    `${opts.stage}/all-turns`) as AnalysisTurnsList;
  for (const row of allTurns.rows ?? []) {
    const turnDetail = await assertEquivalent(reader, frame, { turn: row.turn, limit: 100 }, null, opts.models, opts.tallies,
      `${opts.stage}/detail:${row.turn}`) as AnalysisTurnDetail;
    // Origin job text.
    await assertEquivalent(reader, frame, { turn: row.turn, job: row.turn }, null, opts.models, opts.tallies,
      `${opts.stage}/detail-job-origin:${row.turn}`);
    // First request job text (if present).
    const firstReq = turnDetail.records.find(entry => entry.type === 'request');
    if (firstReq && firstReq.type === 'request') {
      await assertEquivalent(reader, frame, { turn: row.turn, job: firstReq.request.id }, null, opts.models, opts.tallies,
        `${opts.stage}/detail-job-req:${row.turn}`);
    }
    // Missing job error.
    await assertEquivalent(reader, frame, { turn: row.turn, job: 'no-such-job' }, null, opts.models, opts.tallies,
      `${opts.stage}/detail-job-missing:${row.turn}`);
    // Detail cursor pagination when multiple records exist.
    if (turnDetail.total > 2) {
      const page1 = await assertEquivalent(reader, frame, { turn: row.turn, limit: 2 }, null, opts.models, opts.tallies,
        `${opts.stage}/detail-page1:${row.turn}`) as AnalysisTurnDetail;
      if (page1.cursor) {
        await assertEquivalent(reader, frame, { turn: row.turn, limit: 2, cursor: page1.cursor }, null, opts.models, opts.tallies,
          `${opts.stage}/detail-page2:${row.turn}`);
      }
    }
  }

  // 6. Out-of-scope turn error (a P2 turn requested from P1 Run scope).
  const p2List = await assertEquivalent(reader, frame, { period: 'all', project: opts.projects[1], limit: 50 }, null, opts.models, opts.tallies,
    `${opts.stage}/p2-list`) as AnalysisTurnsList;
  const p2Turn = p2List.rows?.[0]?.turn;
  if (p2Turn) {
    await assertEquivalent(reader, frame, { turn: p2Turn }, 'P1', opts.models, opts.tallies, `${opts.stage}/out-of-scope-turn`);
  }
}

test('cluster AnalysisTurnReader matches full-scope turnIndex across mutations, freezing, scopes, and visibility flips', async t => {
  const h = createHarness(t);
  t.mock.method(Date, 'now', () => h.fixedNow);

  const resolvedLog: { pv: number; tasks: readonly string[]; runs: readonly string[]; index: TurnIndex; reused: boolean }[] = [];
  const reader = new AnalysisTurnReader({
    onUnitResolved: (pubPv, tasks, runs, index, reused) => {
      resolvedLog.push({ pv: pubPv, tasks, runs, index, reused });
    },
  });

  const findCluster = (pubPv: number, taskId: string) =>
    resolvedLog.find(entry => entry.pv === pubPv && entry.tasks.includes(taskId));
  const findRunUnit = (pubPv: number, runId: string) =>
    resolvedLog.find(entry => entry.pv === pubPv && entry.runs.includes(runId));

  const commonOpts = (stage: string, deletedTask?: string) => ({
    models: h.models,
    tallies: h.tallies,
    projects: ['P1', h.proj2.id, h.proj3.id],
    subtreeTask: h.scene.showcaseTask,
    singleTask: h.independentTask.id,
    otherProjectTask: h.taskP2A.id,
    deletedTask,
    stage,
  });

  // Initial load (pv=1): verify every input matches the full-scope oracle.
  await verifyAllInputs(reader, h.currentFrame(), commonOpts('0-initial'));
  const indepV1 = findCluster(h.records.pv, h.independentTask.id)!;
  assert.ok(indepV1 && !indepV1.reused);

  // Mutation 1: Comment on another task (showcase) -> independent cluster MUST be reused by exact object identity.
  resolvedLog.length = 0;
  let frame = h.publish([{ kind: 'task', id: h.scene.showcaseTask }], () => {
    h.insertLog(h.scene.showcaseTask, 'reported', { title: 'Progress note', description: 'Checked mobile layout.' });
  });
  await verifyAllInputs(reader, frame, commonOpts('1-comment'));
  const indepV2 = findCluster(frame.records.pv, h.independentTask.id)!;
  assert.equal(indepV2.reused, true, 'untouched independent cluster should be reused');
  assert.equal(indepV2.index, indepV1.index, 'reused cluster must return exact same TurnIndex object');

  // Mutation 2: Child request & child Run with `caller` referencing parent's Run.
  const childTask = h.createTask('Child task for caller link', 'P1', h.scene.showcaseTask, 'doing');
  const parentRunRow = h.db.prepare("SELECT id FROM runs WHERE json_extract(record,'$.task')=? ORDER BY id LIMIT 1")
    .get(h.scene.showcaseTask) as { id: number };
  const parentRunId = `R${parentRunRow.id}`;
  let childReqId = '';
  let childRunId = '';
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: childTask.id }], () => {
    const created = h.insertTaskRequestAndRun({
      taskId: childTask.id, placementId: childTask.owner, words: 'Inspect child details.',
      author: { kind: 'placement', placementId: `${h.getTaskUuid(h.scene.showcaseTask)}-owner` },
      callerRunId: parentRunId,
    });
    childReqId = created.reqId;
    childRunId = created.runId;
  }, [childTask.id]);
  await verifyAllInputs(reader, frame, commonOpts('2-child-caller'));
  assert.equal(findCluster(frame.records.pv, h.independentTask.id)!.index, indepV1.index);

  // Mutation 3: Return receipt (`returns` + `return_deliveries` + `return_continuation` request & Run).
  let returnCauseLogId = '';
  const returnId = 'cluster-return-1';
  let wakeReqId = '';
  let wakeRunId = '';
  frame = h.publish([
    { kind: 'task', id: childTask.id },
    { kind: 'task', id: h.scene.showcaseTask },
    { kind: 'return', id: returnId },
  ], () => {
    returnCauseLogId = h.insertLog(childTask.id, 'reported', {
      actor: { kind: 'placement', placementId: childTask.owner },
      title: 'Child finished', fromState: 'doing', toState: 'done', runId: childRunId,
    }).logId;
    const at = h.nextAt();
    h.db.prepare('INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(returnId, childReqId, h.scene.showcaseTask, 'succeeded', runNumber(childRunId), returnCauseLogId, at);
    const wake = h.insertTaskRequestAndRun({
      taskId: h.scene.showcaseTask,
      placementId: `${h.getTaskUuid(h.scene.showcaseTask)}-owner`,
      words: 'Resume after child return.',
      author: { kind: 'placement', placementId: `${h.getTaskUuid(h.scene.showcaseTask)}-owner` },
      purpose: 'return_continuation',
    });
    wakeReqId = wake.reqId;
    wakeRunId = wake.runId;
    h.db.prepare('INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at) VALUES(?,?,?,?)')
      .run(returnId, wakeReqId, at, h.nextAt());
  }, [childTask.id, h.scene.showcaseTask]);
  await verifyAllInputs(reader, frame, commonOpts('3-return-receipt'));

  // Mutation 4: Answer & decision on showcase task.
  frame = h.publish([{ kind: 'task', id: h.scene.showcaseTask }], () => {
    const qId = h.insertLog(h.scene.showcaseTask, 'asked', {
      actor: { kind: 'placement', placementId: `${h.getTaskUuid(h.scene.showcaseTask)}-owner` },
      askedTo: null, title: 'Ship the update?', description: 'Confirm release.',
      decide: [{ decide_kind: 'accept', decide_question: 'Ship?' }],
      runId: wakeRunId,
    }).logId;
    const ans = h.insertLog(h.scene.showcaseTask, 'answered', {
      questionId: qId, actor: human,
    });
    h.db.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run(ans.logId, qId);
    h.db.prepare('INSERT INTO log_texts(log_id,text) VALUES(?,?)').run(ans.logId, 'Yes, ship it.');
    insertDecision(h.db, resultDecisionSchema.parse({
      id: 'cluster-decision-1', task: h.scene.showcaseTask, source: ans.logId, at: ans.at,
      origin: 'answer', actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
      subjectRequest: wakeReqId, subjectRun: wakeRunId, subjectLog: null, question: qId,
      taken: { code: 'adopted', cause: null, aspects: [] },
    }));
  }, [h.scene.showcaseTask]);
  await verifyAllInputs(reader, frame, commonOpts('4-answer-decision'));

  // Mutation 5: Move a task under another parent within its project (changing subtree membership) and delete another task.
  const movableTask = h.createTask('Movable task', 'P1');
  h.insertTaskRequestAndRun({ taskId: movableTask.id, placementId: movableTask.owner, words: 'Work before parent move.' });
  const deletableTask = h.createTask('Deletable task', 'P1');
  h.insertTaskRequestAndRun({ taskId: deletableTask.id, placementId: deletableTask.owner, words: 'Work before delete.' });
  frame = h.publish([{ kind: 'task', id: movableTask.id }, { kind: 'task', id: deletableTask.id }], () => {}, [movableTask.id, deletableTask.id]);
  await verifyAllInputs(reader, frame, commonOpts('5a-before-move-delete'));

  frame = h.publish([{ kind: 'task', id: movableTask.id }, { kind: 'task', id: deletableTask.id }], () => {
    const showcaseUuid = h.getTaskUuid(h.scene.showcaseTask);
    h.db.prepare('UPDATE tasks SET parent_id=?, user_requested=0, revision=revision+1 WHERE external_id=?')
      .run(showcaseUuid, movableTask.id);
    h.db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE external_id=?").run(deletableTask.id);
  }, [movableTask.id, deletableTask.id]);
  await verifyAllInputs(reader, frame, commonOpts('5b-after-move-delete', deletableTask.id));

  // Mutation 6: ID referenced by an EARLIER task in `records.taskIds()` order than its owner.
  const laterOwnerTask = h.createTask('Later owner task in taskIds order', 'P1');
  const laterWork = h.insertTaskRequestAndRun({
    taskId: laterOwnerTask.id, placementId: laterOwnerTask.owner, words: 'Later owner root work.',
  });
  // `independentTask` has a smaller task number than `laterOwnerTask`, so it precedes `laterOwnerTask` in `records.taskIds()`.
  const allIds = [...h.records.taskIds(), laterOwnerTask.id];
  assert.ok(allIds.indexOf(h.independentTask.id) < allIds.indexOf(laterOwnerTask.id));
  frame = h.publish([{ kind: 'task', id: h.independentTask.id }, { kind: 'task', id: laterOwnerTask.id }], () => {
    h.insertTaskRequestAndRun({
      taskId: h.independentTask.id, placementId: h.independentTask.owner,
      words: 'Earlier task referencing later owner run.',
      author: { kind: 'placement', placementId: laterOwnerTask.owner },
      callerRunId: laterWork.runId,
    });
  }, [h.independentTask.id, laterOwnerTask.id]);
  await verifyAllInputs(reader, frame, commonOpts('6-forward-ref', deletableTask.id));

  // Mutation 7: Coordinator message join (`joinedMessages` & `into`) WITHOUT any shared message between A and B.
  // With message-split fragments:
  // - Task units msgTaskA and msgTaskB are SEPARATE.
  // - Joined coordinator Runs (hostRunId and joinedRunId) share ONE coordinator unit.
  // - Merged turn details show hostRunId once with `merged` attribution and no duplicate Runs.
  const convId = h.createConversation();
  const msgTaskA = h.createTask('Coordinator message task A', 'P1');
  const msgTaskB = h.createTask('Coordinator message task B', 'P1');
  const hostMsgId = 'coord-msg-host';
  const joinedMsgId = 'coord-msg-joined';
  let hostRunId = '';
  let joinedRunId = '';
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: msgTaskA.id }, { kind: 'task', id: msgTaskB.id }, { kind: 'conversation', id: convId }], () => {
    const host = h.insertCoordinatorMessage({
      conversationId: convId, messageId: hostMsgId, body: 'Host coordinator message',
      result: 'Host coordinator reply', linkedTasks: [msgTaskA.id],
    });
    hostRunId = host.runId;
    joinedRunId = h.insertCoordinatorMessage({
      conversationId: convId, messageId: joinedMsgId, body: 'Joined coordinator message',
      state: 'joined', into: host.runId, linkedTasks: [msgTaskB.id],
    }).runId;
    h.insertTaskRequestAndRun({
      taskId: msgTaskA.id, placementId: msgTaskA.owner, words: 'Work triggered by host message.',
      author: { kind: 'main', provider: 'codex', conversationId: convId, message: hostMsgId },
    });
    h.insertTaskRequestAndRun({
      taskId: msgTaskB.id, placementId: msgTaskB.owner, words: 'Work triggered by joined message.',
      author: { kind: 'main', provider: 'codex', conversationId: convId, message: joinedMsgId },
    });
  }, [msgTaskA.id, msgTaskB.id]);
  await verifyAllInputs(reader, frame, commonOpts('7a-coordinator-join', deletableTask.id));
  const coordUnitA = findCluster(frame.records.pv, msgTaskA.id)!;
  const coordUnitB = findCluster(frame.records.pv, msgTaskB.id)!;
  const coordRunUnit = findRunUnit(frame.records.pv, hostRunId)!;
  assert.equal(coordUnitA.tasks.includes(msgTaskB.id), false, 'msgTaskA and msgTaskB must stay in separate task units');
  assert.equal(coordUnitB.tasks.includes(msgTaskA.id), false, 'msgTaskB and msgTaskA must stay in separate task units');
  assert.ok(coordRunUnit && coordRunUnit.runs.includes(joinedRunId), 'joined coordinator runs must share one coordinator unit');
  for (const turnId of [hostMsgId, joinedMsgId]) {
    const d = await assertEquivalent(reader, frame, { turn: turnId, limit: 100 }, null, h.models, h.tallies,
      `7a-join-detail:${turnId}`) as AnalysisTurnDetail;
    const runEntries = d.records.filter(r => r.type === 'run').map(r => r.run);
    assert.equal(new Set(runEntries.map(r => r.id)).size, runEntries.length, `${turnId}: runs must not duplicate`);
    const carrierRuns = runEntries.filter(r => r.id === hostRunId);
    assert.equal(carrierRuns.length, 1, `${turnId}: carrier run ${hostRunId} must appear exactly once`);
    assert.equal(carrierRuns[0]!.attribution, 'merged',
      `${turnId}: carrier run ${hostRunId} must be attributed as merged`);
  }

  // Unrelated comment on another task -> task & coordinator units MUST be reused (verifying `screenMessage` identity stability).
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: h.taskP2A.id }], () => {
    h.insertLog(h.taskP2A.id, 'reported', { title: 'Unrelated P2 comment' });
  });
  await verifyAllInputs(reader, frame, commonOpts('7b-coordinator-reuse', deletableTask.id));
  const coordUnitAAfter = findCluster(frame.records.pv, msgTaskA.id)!;
  const coordRunUnitAfter = findRunUnit(frame.records.pv, hostRunId)!;
  assert.equal(coordUnitAAfter.reused, true, 'coordinator task unit should be reused across unrelated write');
  assert.equal(coordUnitAAfter.index, coordUnitA.index, 'coordinator task unit should reuse exact TurnIndex object');
  assert.equal(coordRunUnitAfter.reused, true, 'coordinator run unit should be reused across unrelated write');
  assert.equal(coordRunUnitAfter.index, coordRunUnit.index, 'coordinator run unit should reuse exact TurnIndex object');

  // Mutation 8: Multiple distinct paths converging on the same joined carrier.
  // Phase 8a checks convergence via coordinator joins ALONE (before any returns exist between tasks).
  // Task units remain separate while all three converged coordinator Runs share one coordinator unit.
  const diamondA = h.createTask('Diamond path A', 'P1');
  const diamondB = h.createTask('Diamond path B', 'P1');
  const diamondJoin = h.createTask('Diamond sink', 'P1');
  const diamondConv = h.createConversation();
  let diamondCarrierRunId = '';
  let diamondLeftRunId = '';
  let diamondRightRunId = '';
  let diamondReqARunId = '';
  let diamondReqBRunId = '';
  resolvedLog.length = 0;
  frame = h.publish([
    { kind: 'task', id: diamondA.id },
    { kind: 'task', id: diamondB.id },
    { kind: 'task', id: diamondJoin.id },
    { kind: 'conversation', id: diamondConv },
  ], () => {
    const carrier = h.insertCoordinatorMessage({
      conversationId: diamondConv, messageId: 'diamond-carrier', body: 'Diamond carrier',
      linkedTasks: [diamondJoin.id],
    });
    diamondCarrierRunId = carrier.runId;
    diamondLeftRunId = h.insertCoordinatorMessage({
      conversationId: diamondConv, messageId: 'diamond-left', body: 'Diamond left branch',
      state: 'joined', into: carrier.runId, linkedTasks: [diamondA.id],
    }).runId;
    diamondRightRunId = h.insertCoordinatorMessage({
      conversationId: diamondConv, messageId: 'diamond-right', body: 'Diamond right branch',
      state: 'joined', into: carrier.runId, linkedTasks: [diamondB.id],
    }).runId;
    diamondReqARunId = h.insertTaskRequestAndRun({
      taskId: diamondA.id, placementId: diamondA.owner, words: 'Left branch work.',
      author: { kind: 'main', provider: 'codex', conversationId: diamondConv, message: 'diamond-left' },
    }).runId;
    diamondReqBRunId = h.insertTaskRequestAndRun({
      taskId: diamondB.id, placementId: diamondB.owner, words: 'Right branch work.',
      author: { kind: 'main', provider: 'codex', conversationId: diamondConv, message: 'diamond-right' },
    }).runId;
  }, [diamondA.id, diamondB.id, diamondJoin.id]);
  await verifyAllInputs(reader, frame, commonOpts('8a-diamond-join-only', deletableTask.id));
  const diamondUnitA = findCluster(frame.records.pv, diamondA.id)!;
  const diamondUnitB = findCluster(frame.records.pv, diamondB.id)!;
  const diamondUnitJoin = findCluster(frame.records.pv, diamondJoin.id)!;
  const diamondCoordUnit = findRunUnit(frame.records.pv, diamondCarrierRunId)!;
  assert.equal(diamondUnitA.tasks.includes(diamondB.id) || diamondUnitA.tasks.includes(diamondJoin.id), false,
    'diamondA must be separate from diamondB and diamondJoin before returns exist');
  assert.equal(diamondUnitB.tasks.includes(diamondJoin.id), false,
    'diamondB must be separate from diamondJoin before returns exist');
  assert.ok(diamondUnitJoin && !diamondUnitJoin.tasks.includes(diamondA.id));
  assert.ok(diamondCoordUnit.runs.includes(diamondLeftRunId) && diamondCoordUnit.runs.includes(diamondRightRunId),
    'converged coordinator runs must share one coordinator unit');
  for (const turnId of ['diamond-carrier', 'diamond-left', 'diamond-right']) {
    const d = await assertEquivalent(reader, frame, { turn: turnId, limit: 100 }, null, h.models, h.tallies,
      `8a-diamond-detail:${turnId}`) as AnalysisTurnDetail;
    const runEntries = d.records.filter(r => r.type === 'run').map(r => r.run);
    assert.equal(new Set(runEntries.map(r => r.id)).size, runEntries.length, `${turnId}: runs must not duplicate`);
    const carrierEntries = runEntries.filter(r => r.id === diamondCarrierRunId);
    assert.equal(carrierEntries.length, 1, `${turnId}: carrier run ${diamondCarrierRunId} must appear exactly once`);
    assert.equal(carrierEntries[0]!.attribution, 'merged', `${turnId}: carrier run ${diamondCarrierRunId} must be merged`);
  }

  // Phase 8b: Also converge diamondA and diamondB via returns into diamondJoin's single return_continuation request.
  let diamondMergedRunId = '';
  frame = h.publish([
    { kind: 'task', id: diamondA.id },
    { kind: 'task', id: diamondB.id },
    { kind: 'task', id: diamondJoin.id },
    { kind: 'return', id: 'diamond-ret-a' },
    { kind: 'return', id: 'diamond-ret-b' },
  ], () => {
    const logA = h.insertLog(diamondA.id, 'reported', {
      actor: { kind: 'placement', placementId: diamondA.owner }, title: 'Left done', fromState: 'doing', toState: 'done', runId: diamondReqARunId,
    }).logId;
    const logB = h.insertLog(diamondB.id, 'reported', {
      actor: { kind: 'placement', placementId: diamondB.owner }, title: 'Right done', fromState: 'doing', toState: 'done', runId: diamondReqBRunId,
    }).logId;
    const at = h.nextAt();
    h.db.prepare('INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at) VALUES(?,?,?,?,?)')
      .run('diamond-ret-a', diamondJoin.id, 'work_changed', logA, at);
    h.db.prepare('INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at) VALUES(?,?,?,?,?)')
      .run('diamond-ret-b', diamondJoin.id, 'work_changed', logB, at);
    const mergedWake = h.insertTaskRequestAndRun({
      taskId: diamondJoin.id, placementId: diamondJoin.owner, words: 'Converged continuation.',
      author: { kind: 'placement', placementId: diamondJoin.owner }, purpose: 'return_continuation',
    });
    diamondMergedRunId = mergedWake.runId;
    h.db.prepare('INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at) VALUES(?,?,?,?)')
      .run('diamond-ret-a', mergedWake.reqId, at, h.nextAt());
    h.db.prepare('INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at) VALUES(?,?,?,?)')
      .run('diamond-ret-b', mergedWake.reqId, at, h.nextAt());
  }, [diamondA.id, diamondB.id, diamondJoin.id]);
  await verifyAllInputs(reader, frame, commonOpts('8b-diamond-with-returns', deletableTask.id));
  for (const turnId of ['diamond-carrier', 'diamond-left', 'diamond-right']) {
    const d = await assertEquivalent(reader, frame, { turn: turnId, limit: 100 }, null, h.models, h.tallies,
      `8b-diamond-detail:${turnId}`) as AnalysisTurnDetail;
    const runEntries = d.records.filter(r => r.type === 'run').map(r => r.run);
    assert.equal(new Set(runEntries.map(r => r.id)).size, runEntries.length, `${turnId}: runs must not duplicate`);
    const carrierEntries = runEntries.filter(r => r.id === diamondCarrierRunId);
    assert.equal(carrierEntries.length, 1, `${turnId}: carrier run ${diamondCarrierRunId} must appear exactly once`);
    assert.equal(carrierEntries[0]!.attribution, 'merged', `${turnId}: carrier run ${diamondCarrierRunId} must be merged`);
    if (turnId !== 'diamond-carrier') {
      const mergedEntries = runEntries.filter(r => r.id === diamondMergedRunId);
      assert.equal(mergedEntries.length, 1, `${turnId}: converged run must appear exactly once`);
      assert.equal(mergedEntries[0]!.attribution, 'merged', `${turnId}: converged run must be merged`);
      assert.deepEqual([...mergedEntries[0]!.returns].sort(), ['diamond-ret-a', 'diamond-ret-b']);
    }
  }

  // Mutation 9: Freeze finished task -> read -> thaw/reopen & edit -> read -> re-freeze -> read (no stale material).
  const freezeTarget = h.createTask('Freeze cycle task', 'P1', undefined, 'done');
  const freezeFirst = h.insertTaskRequestAndRun({
    taskId: freezeTarget.id, placementId: freezeTarget.owner, words: 'First frozen turn.',
  });
  frame = h.publish([{ kind: 'task', id: freezeTarget.id }], () => {}, [freezeTarget.id]);
  withFrozenReads(() => h.records.freezeTask(freezeTarget.id));
  assert.equal(h.records.isFrozen(freezeTarget.id), true);
  await verifyAllInputs(reader, frame, commonOpts('9a-frozen', deletableTask.id));

  // Thaw / reopen and add a second turn.
  let freezeSecondReq = '';
  frame = h.publish([{ kind: 'task', id: freezeTarget.id }], () => {
    h.db.prepare("UPDATE tasks SET base_state='doing', revision=revision+1 WHERE external_id=?").run(freezeTarget.id);
    freezeSecondReq = h.insertTaskRequestAndRun({
      taskId: freezeTarget.id, placementId: freezeTarget.owner, words: 'Reopened after freeze.',
    }).reqId;
  }, [freezeTarget.id]);
  assert.equal(h.records.isFrozen(freezeTarget.id), false);
  await verifyAllInputs(reader, frame, commonOpts('9b-reopened', deletableTask.id));
  const reopenedList = await assertEquivalent(reader, frame, { period: 'all', task: freezeTarget.id, limit: 50 }, null, h.models, h.tallies,
    '9b-reopened-list') as AnalysisTurnsList;
  assert.ok(reopenedList.rows!.some(row => row.turn === freezeFirst.reqId));
  assert.ok(reopenedList.rows!.some(row => row.turn === freezeSecondReq));

  // Re-freeze after adding a third turn and closing.
  let freezeThirdReq = '';
  frame = h.publish([{ kind: 'task', id: freezeTarget.id }], () => {
    h.db.prepare("UPDATE tasks SET base_state='done', revision=revision+1 WHERE external_id=?").run(freezeTarget.id);
    freezeThirdReq = h.insertTaskRequestAndRun({
      taskId: freezeTarget.id, placementId: freezeTarget.owner, words: 'Final work before re-freeze.',
    }).reqId;
  }, [freezeTarget.id]);
  withFrozenReads(() => h.records.freezeTask(freezeTarget.id));
  assert.equal(h.records.isFrozen(freezeTarget.id), true);
  await verifyAllInputs(reader, frame, commonOpts('9c-refrozen', deletableTask.id));
  const refrozenList = await assertEquivalent(reader, frame, { period: 'all', task: freezeTarget.id, limit: 50 }, null, h.models, h.tallies,
    '9c-refrozen-list') as AnalysisTurnsList;
  assert.ok(refrozenList.rows!.some(row => row.turn === freezeThirdReq));

  // Mutation 10 & 11: Message visibility flips via another task's project move, parent project change, and scope switching.
  const visConv = h.createConversation();
  const visMsgId = 'coord-msg-visibility';
  const visBody = 'Confidential multi-project coordinator prompt';
  const visReply = 'Confidential multi-project coordinator answer';
  const visTaskP2 = h.createTask('Visibility task in P2', h.proj2.id);
  const visTaskP3 = h.createTask('Visibility task in P3', h.proj3.id);
  frame = h.publish([
    { kind: 'task', id: visTaskP2.id },
    { kind: 'task', id: visTaskP3.id },
    { kind: 'conversation', id: visConv },
  ], () => {
    h.insertCoordinatorMessage({
      conversationId: visConv, messageId: visMsgId, body: visBody, result: visReply,
      linkedTasks: [visTaskP2.id, visTaskP3.id],
    });
    h.insertTaskRequestAndRun({
      taskId: visTaskP2.id, placementId: visTaskP2.owner, words: 'P2 work from shared message.',
      author: { kind: 'main', provider: 'codex', conversationId: visConv, message: visMsgId },
    });
  }, [visTaskP2.id, visTaskP3.id]);

  // 11. Scope switches on the SAME frame (All -> Project P2 -> Run scope P2 -> All):
  // `P3` is a child of `P2`, so `project: P2` allows P2+P3 (text visible), while `ownProject: P2` allows ONLY P2 (text hidden!).
  const visAll = await assertEquivalent(reader, frame, { turn: visMsgId }, null, h.models, h.tallies, '11-scope-all') as AnalysisTurnDetail;
  assert.equal(visAll.text, visBody);
  assert.ok(visAll.records.some(r => r.type === 'reply' && r.reply.kind === 'message'));

  const visProjP2 = await assertEquivalent(reader, frame, { turn: visMsgId, project: h.proj2.id }, null, h.models, h.tallies,
    '11-scope-project-p2') as AnalysisTurnDetail;
  assert.equal(visProjP2.text, visBody);

  const visRunP2 = await assertEquivalent(reader, frame, { turn: visMsgId }, h.proj2.id, h.models, h.tallies,
    '11-scope-run-p2') as AnalysisTurnDetail;
  assert.equal(visRunP2.text, null, 'Run scope must hide message text when another linked task is outside ownProject');
  assert.equal(visRunP2.records.some(r => r.type === 'reply' && r.reply.kind === 'message'), false,
    'Run scope must hide message reply when another linked task is outside ownProject');

  const visBackAll = await assertEquivalent(reader, frame, { turn: visMsgId }, null, h.models, h.tallies,
    '11-scope-back-to-all') as AnalysisTurnDetail;
  assert.equal(visBackAll.text, visBody);

  // 10a. Another task outside P2 (`P1`) quotes the same coordinator message while `visTaskP2` is untouched.
  // In `project: P2` scope, `visMsgId` must flip from visible -> hidden and back when unlinked.
  const visTaskP1 = h.createTask('Outside quoting task in P1', 'P1');
  frame = h.publish([
    { kind: 'task', id: visTaskP1.id },
    { kind: 'dialogue', id: JSON.stringify([visTaskP1.uuid, visMsgId]) },
  ], () => {
    h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(visTaskP1.uuid, visMsgId);
  }, [visTaskP1.id]);
  const afterOutsideQuote = await assertEquivalent(reader, frame, { turn: visMsgId, project: h.proj2.id }, null, h.models, h.tallies,
    '10a-outside-task-quotes-message') as AnalysisTurnDetail;
  assert.equal(afterOutsideQuote.text, null, 'a P1 task quoting the shared message must hide it in P2 scope');
  assert.equal(afterOutsideQuote.records.some(r => r.type === 'reply' && r.reply.kind === 'message'), false);
  await verifyAllInputs(reader, frame, commonOpts('10a-all', deletableTask.id));

  // Remove the P1 quote -> P2 sees `visMsgId` again.
  frame = h.publish([
    { kind: 'task', id: visTaskP1.id },
    { kind: 'dialogue', id: JSON.stringify([visTaskP1.uuid, visMsgId]) },
  ], () => {
    h.db.prepare('DELETE FROM task_dialogues WHERE task_uuid=? AND request_id=?').run(visTaskP1.uuid, visMsgId);
  }, [visTaskP1.id]);
  const restoredInP2 = await assertEquivalent(reader, frame, { turn: visMsgId, project: h.proj2.id }, null, h.models, h.tallies,
    '10a-restored-after-unquote') as AnalysisTurnDetail;
  assert.equal(restoredInP2.text, visBody);

  // 10b. Mark child project `P3` as deleted (changing `allows(P3)` without touching `visTaskP2` or `visTaskP3`).
  frame = h.publish([{ kind: 'task', id: h.proj3.id }], () => {
    h.db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE external_id=?").run(h.proj3.id);
  }, [h.proj3.id]);
  const afterChildProjDeleted = await assertEquivalent(reader, frame, { turn: visMsgId, project: h.proj2.id }, null, h.models, h.tallies,
    '10b-child-project-deleted') as AnalysisTurnDetail;
  assert.equal(afterChildProjDeleted.text, null, 'deleting child project P3 must flip visibility to hidden in P2 scope');
  // Restore P3 to active so subsequent checks see it normally.
  frame = h.publish([{ kind: 'task', id: h.proj3.id }], () => {
    h.db.prepare("UPDATE tasks SET lifecycle='active', revision=revision+1 WHERE external_id=?").run(h.proj3.id);
  }, [h.proj3.id]);
  const restoredProj3 = await assertEquivalent(reader, frame, { turn: visMsgId, project: h.proj2.id }, null, h.models, h.tallies,
    '10b-child-project-restored') as AnalysisTurnDetail;
  assert.equal(restoredProj3.text, visBody);

  // 11b. Scope lifecycle and pruning without any arbitrary scope count cap:
  // - Readable scopes keep their latest clusters across arbitrarily many scope switches.
  // - When a scope becomes unreadable (project deleted), its clusters are pruned from `completed`.
  // - When a readable scope's partition changes, superseded cluster keys are pruned so only the latest clusters remain.
  const proj4 = h.createProject('Fourth project');
  const taskP4 = h.createTask('Task in fourth project', proj4.id);
  h.insertTaskRequestAndRun({ taskId: taskP4.id, placementId: taskP4.owner, words: 'Work in fourth project.' });
  const proj5 = h.createProject('Fifth project');
  const taskP5A = h.createTask('Fifth project task A', proj5.id);
  const taskP5AFirst = h.insertTaskRequestAndRun({ taskId: taskP5A.id, placementId: taskP5A.owner, words: 'Work in fifth project A.' });
  const taskP5B = h.createTask('Fifth project task B', proj5.id);
  h.insertTaskRequestAndRun({ taskId: taskP5B.id, placementId: taskP5B.owner, words: 'Work in fifth project B.' });
  frame = h.publish([
    { kind: 'task', id: proj4.id },
    { kind: 'task', id: taskP4.id },
    { kind: 'task', id: proj5.id },
    { kind: 'task', id: taskP5A.id },
    { kind: 'task', id: taskP5B.id },
  ], () => {}, [proj4.id, taskP4.id, proj5.id, taskP5A.id, taskP5B.id]);

  // Warm many distinct readable scopes on the same frame (All, P1, P2, P3, P4, ownProject:P4, P5).
  resolvedLog.length = 0;
  for (const [label, input, own] of [
    ['11b-warm-p4', { period: 'all' as const, project: proj4.id }, null],
    ['11b-warm-own-p4', { period: 'all' as const }, proj4.id],
    ['11b-warm-all', { period: 'all' as const }, null],
    ['11b-warm-p1', { period: 'all' as const, project: 'P1' }, null],
    ['11b-warm-p2', { period: 'all' as const, project: h.proj2.id }, null],
    ['11b-warm-p3', { period: 'all' as const, project: h.proj3.id }, null],
    ['11b-warm-p5', { period: 'all' as const, project: proj5.id }, null],
  ] as const) {
    await assertEquivalent(reader, frame, input, own, h.models, h.tallies, label);
  }
  const p4Before = findCluster(frame.records.pv, taskP4.id)!;
  const p5ABefore = findCluster(frame.records.pv, taskP5A.id)!;

  // Unrelated update on P2: previously warmed readable scopes (including P4 and P5) still reuse their clusters without eviction.
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: h.taskP2A.id }], () => {
    h.insertLog(h.taskP2A.id, 'reported', { title: 'Unrelated update checking multi-scope retention' });
  });
  await assertEquivalent(reader, frame, { period: 'all', project: proj4.id }, null, h.models, h.tallies, '11b-retain-p4');
  await assertEquivalent(reader, frame, { period: 'all', project: proj5.id }, null, h.models, h.tallies, '11b-retain-p5');
  const p4Retained = findCluster(frame.records.pv, taskP4.id)!;
  const p5ARetained = findCluster(frame.records.pv, taskP5A.id)!;
  assert.equal(p4Retained.reused, true, 'readable scope P4 must retain its cluster across many scope switches');
  assert.equal(p4Retained.index, p4Before.index);
  assert.equal(p5ARetained.reused, true, 'readable scope P5 must retain its cluster across many scope switches');
  assert.equal(p5ARetained.index, p5ABefore.index);

  // Delete proj4 (leaving taskP4 untouched) -> proj4 and ownProject:proj4 become unreadable and their cluster is pruned.
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: proj4.id }], () => {
    h.db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE external_id=?").run(proj4.id);
  }, [proj4.id]);
  await assertEquivalent(reader, frame, { period: 'all', project: proj4.id }, null, h.models, h.tallies, '11b-deleted-p4-notfound');
  await assertEquivalent(reader, frame, { period: 'all' }, proj4.id, h.models, h.tallies, '11b-deleted-own-p4-notfound');
  await assertEquivalent(reader, frame, { period: 'all' }, null, h.models, h.tallies, '11b-all-after-p4-deleted');
  await assertEquivalent(reader, frame, { period: 'all', project: proj5.id }, null, h.models, h.tallies, '11b-p5-after-p4-deleted');
  const p5AAfterP4Delete = findCluster(frame.records.pv, taskP5A.id)!;
  assert.equal(p5AAfterP4Delete.reused, true, 'unrelated readable scope P5 must keep its cached cluster when P4 is deleted');
  assert.equal(p5AAfterP4Delete.index, p5ABefore.index);

  // Restore proj4 without modifying taskP4 -> because taskP4's cluster was pruned when P4 became unreadable, it MUST rebuild (`reused === false`).
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: proj4.id }], () => {
    h.db.prepare("UPDATE tasks SET lifecycle='active', revision=revision+1 WHERE external_id=?").run(proj4.id);
  }, [proj4.id]);
  await assertEquivalent(reader, frame, { period: 'all', project: proj4.id }, null, h.models, h.tallies, '11b-restored-p4');
  const p4AfterRestore = findCluster(frame.records.pv, taskP4.id)!;
  assert.equal(p4AfterRestore.reused, false, 'cluster of an unreadable scope must have been pruned rather than reused on restore');

  // Superseded cluster keys inside a readable scope: join P5A+P5B in both All and P5, then delete P5B without touching P5A.
  // Because P5A's old singleton cluster was pruned once every readable scope moved to [P5A, P5B], P5A must rebuild instead of reusing the stale singleton.
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: taskP5B.id }], () => {
    h.insertTaskRequestAndRun({
      taskId: taskP5B.id, placementId: taskP5B.owner, words: 'Link P5B to P5A.',
      author: { kind: 'placement', placementId: taskP5A.owner }, callerRunId: taskP5AFirst.runId,
    });
  }, [taskP5B.id]);
  await assertEquivalent(reader, frame, { period: 'all', project: proj5.id }, null, h.models, h.tallies, '11b-p5-joined');
  await assertEquivalent(reader, frame, { period: 'all' }, null, h.models, h.tallies, '11b-all-joined');
  const p5Joined = findCluster(frame.records.pv, taskP5A.id)!;
  assert.ok(p5Joined.tasks.includes(taskP5B.id));

  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: taskP5B.id }], () => {
    h.db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE external_id=?").run(taskP5B.id);
  }, [taskP5B.id]);
  await assertEquivalent(reader, frame, { period: 'all', project: proj5.id }, null, h.models, h.tallies, '11b-p5-after-p5b-deleted');
  const p5ASingletonAgain = findCluster(frame.records.pv, taskP5A.id)!;
  assert.equal(p5ASingletonAgain.reused, false, 'superseded singleton cluster must have been pruned when scopes moved to the joined cluster');

  // 10c. At the RecordsReader contract boundary, verify cross-project task move (`projectOf` change)
  // and parent project change (`summary(proj3).parentId` change) both invalidate visibility and cluster placement.
  const baseRecords = frame.records;
  const wrapRecords = (overrides: {
    pv: number;
    projectOf?: (id: string) => string;
    summary?: (id: string) => ReturnType<RecordsReader['summary']>;
  }): PublishedFrame => {
    const proxy = new Proxy(baseRecords, {
      get(target, prop, receiver) {
        if (prop === 'pv') return overrides.pv;
        if (prop === 'projectOf' && overrides.projectOf) return overrides.projectOf;
        if (prop === 'summary' && overrides.summary) return overrides.summary;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return makeFrame(proxy);
  };

  // (i) Move `visTaskP3` to P1 via `projectOf` override -> visibility flips to hidden in `project: P2`.
  const movedOtherTaskFrame = wrapRecords({
    pv: baseRecords.pv + 100,
    projectOf: id => id === visTaskP3.id ? 'P1' : baseRecords.projectOf(id),
  });
  const afterVirtualMoveOther = await assertEquivalent(reader, movedOtherTaskFrame, { turn: visMsgId, project: h.proj2.id },
    null, h.models, h.tallies, '10c-virtual-other-task-moved-project') as AnalysisTurnDetail;
  assert.equal(afterVirtualMoveOther.text, null);

  // (ii) Reparent `P3` out of `P2` via `summary` override -> visibility flips to hidden in `project: P2`.
  const reparentedProjFrame = wrapRecords({
    pv: baseRecords.pv + 101,
    summary: id => {
      const meta = baseRecords.summary(id);
      return id === h.proj3.id && meta ? { ...meta, parentId: null } : meta;
    },
  });
  const afterVirtualReparent = await assertEquivalent(reader, reparentedProjFrame, { turn: visMsgId, project: h.proj2.id },
    null, h.models, h.tallies, '10c-virtual-parent-project-changed') as AnalysisTurnDetail;
  assert.equal(afterVirtualReparent.text, null);

  // (iii) Move `movableTask` itself to P2 via `projectOf` override -> moves out of P1 list and into P2 list.
  const movedSelfFrame = wrapRecords({
    pv: baseRecords.pv + 102,
    projectOf: id => id === movableTask.id ? h.proj2.id : baseRecords.projectOf(id),
  });
  await assertEquivalent(reader, movedSelfFrame, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies,
    '10c-virtual-self-moved-p1');
  await assertEquivalent(reader, movedSelfFrame, { period: 'all', project: h.proj2.id, limit: 200 }, null, h.models, h.tallies,
    '10c-virtual-self-moved-p2');
});

test('concurrent out-of-order reads never let an older version overwrite a newer cluster index (same key and joining key)', async t => {
  const h = createHarness(t);
  t.mock.method(Date, 'now', () => h.fixedNow);

  // Prepare two pairs:
  // - Pair 1 (alreadyJoinedA, alreadyJoinedB): ALREADY joined in v1, and v2 adds another reference between them
  //   so v1 and v2 share the EXACT same cluster key.
  // - Pair 2 (newlyJoinedA, newlyJoinedB): SEPARATE in v1, and v2 joins them via a new `caller` reference.
  // - Unrelated task C for v3 comment.
  const alreadyA = h.createTask('Already joined A', 'P1');
  const alreadyB = h.createTask('Already joined B', 'P1');
  const alreadyAFirst = h.insertTaskRequestAndRun({
    taskId: alreadyA.id, placementId: alreadyA.owner, words: 'Already joined A initial.',
  });
  h.insertTaskRequestAndRun({
    taskId: alreadyB.id, placementId: alreadyB.owner, words: 'Already joined B initial link.',
    author: { kind: 'placement', placementId: alreadyA.owner }, callerRunId: alreadyAFirst.runId,
  });

  const newlyA = h.createTask('Newly joined A', 'P1');
  const newlyB = h.createTask('Newly joined B', 'P1');
  const newlyAFirst = h.insertTaskRequestAndRun({
    taskId: newlyA.id, placementId: newlyA.owner, words: 'Newly joined A initial.',
  });
  h.insertTaskRequestAndRun({
    taskId: newlyB.id, placementId: newlyB.owner, words: 'Newly joined B standalone.',
  });

  const unrelatedC = h.createTask('Unrelated task C', 'P1');
  h.insertTaskRequestAndRun({ taskId: unrelatedC.id, placementId: unrelatedC.owner, words: 'Unrelated C work.' });

  // Publish baseline v1.
  const frame1 = h.publish([
    { kind: 'task', id: alreadyA.id },
    { kind: 'task', id: alreadyB.id },
    { kind: 'task', id: newlyA.id },
    { kind: 'task', id: newlyB.id },
    { kind: 'task', id: unrelatedC.id },
  ], () => {}, [alreadyA.id, alreadyB.id, newlyA.id, newlyB.id, unrelatedC.id]);
  const v1Pv = frame1.records.pv;

  // Case 12a: Same cluster key across v1 and v2 — pause ONLY v1 during cluster build of [alreadyA, alreadyB].
  await t.test('same cluster key: v1 paused during build completes after v2 without overwriting completed cache', async () => {
    const v1Paused = deferred();
    const releaseV1 = deferred();
    const resolved: { pv: number; tasks: readonly string[]; index: TurnIndex; reused: boolean }[] = [];
    const hooks: AnalysisTurnReaderHooks = {
      onUnitBuild: async (pubPv, tasks) => {
        if (pubPv === v1Pv && tasks.includes(alreadyA.id) && tasks.includes(alreadyB.id)) {
          v1Paused.resolve();
          await releaseV1.promise;
        }
      },
      onUnitResolved: (pubPv, tasks, _runs, index, reused) => {
        resolved.push({ pv: pubPv, tasks, index, reused });
      },
    };
    const reader = new AnalysisTurnReader(hooks);
    const input: AnalysisTurnsInput = { period: 'all', limit: 200 };

    const v1Promise = withFrozenReads(() => reader.read(frame1, input, null, TIME_ZONE, h.models, h.tallies));
    let v1Result: unknown;
    let v2Result: unknown;
    let frame2!: PublishedFrame;
    try {
      await v1Paused.promise;

      // Publish v2 adding a second reference between alreadyA and alreadyB (preserving their exact cluster key).
      frame2 = h.publish([{ kind: 'task', id: alreadyB.id }], () => {
        h.insertTaskRequestAndRun({
          taskId: alreadyB.id, placementId: alreadyB.owner, words: 'Second reference in same cluster.',
          author: { kind: 'placement', placementId: alreadyA.owner }, callerRunId: alreadyAFirst.runId,
        });
      }, [alreadyB.id]);

      // Complete v2 while v1 is still paused.
      v2Result = await withFrozenReads(() => reader.read(frame2, input, null, TIME_ZONE, h.models, h.tallies));
    } finally {
      releaseV1.resolve();
    }
    v1Result = await v1Promise;

    // Verify both v1 and v2 match their own version's full-scope oracle.
    const [oracle1, oracle2] = await withFrozenReads(() => Promise.all([
      readFullAnalysisTurns(frame1, input, null, TIME_ZONE, h.models, h.tallies),
      readFullAnalysisTurns(frame2, input, null, TIME_ZONE, h.models, h.tallies),
    ]));
    assert.equal(JSON.stringify(v1Result), JSON.stringify(oracle1), 'v1 must match v1 oracle');
    assert.equal(JSON.stringify(v2Result), JSON.stringify(oracle2), 'v2 must match v2 oracle');

    const v2Cluster = resolved.find(entry => entry.pv === frame2.records.pv && entry.tasks.includes(alreadyA.id))!;
    assert.ok(v2Cluster && !v2Cluster.reused && v2Cluster.tasks.includes(alreadyB.id));

    // Publish v3 with an unrelated comment on C -> v3 MUST reuse v2's exact TurnIndex object for [alreadyA, alreadyB].
    const frame3 = h.publish([{ kind: 'task', id: unrelatedC.id }], () => {
      h.insertLog(unrelatedC.id, 'reported', { title: 'Unrelated v3 note (same-key test)' });
    });
    const v3Result = await assertEquivalent(reader, frame3, input, null, h.models, h.tallies, '12a-v3');
    assert.ok(v3Result);
    const v3Cluster = resolved.find(entry => entry.pv === frame3.records.pv && entry.tasks.includes(alreadyA.id))!;
    assert.equal(v3Cluster.reused, true, 'v3 must reuse v2 cluster index rather than rebuilding after stale v1 finish');
    assert.equal(v3Cluster.index, v2Cluster.index, 'v3 must receive the exact TurnIndex instance produced by v2');
  });

  // Case 12b: Separate in base version, newly joined in next version — pause ONLY earlier version during `owners` partition.
  await t.test('newly joined cluster: earlier version paused in partition completes after later version', async () => {
    const baseFrame = h.currentFrame();
    const basePv = baseFrame.records.pv;
    const paused = deferred();
    const release = deferred();
    const resolved: { pv: number; tasks: readonly string[]; index: TurnIndex; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onPartition: async (pubPv, stage) => {
        if (pubPv === basePv && stage === 'owners') {
          paused.resolve();
          await release.promise;
        }
      },
      onUnitResolved: (pubPv, tasks, _runs, index, reused) => {
        resolved.push({ pv: pubPv, tasks, index, reused });
      },
    });
    const input: AnalysisTurnsInput = { period: 'all', limit: 200 };

    const earlierPromise = withFrozenReads(() => reader.read(baseFrame, input, null, TIME_ZONE, h.models, h.tallies));
    let laterFrame!: PublishedFrame;
    let laterResult: unknown;
    try {
      await paused.promise;
      laterFrame = h.publish([{ kind: 'task', id: newlyB.id }], () => {
        h.insertTaskRequestAndRun({
          taskId: newlyB.id, placementId: newlyB.owner, words: 'Cross-task link joining newlyA and newlyB.',
          author: { kind: 'placement', placementId: newlyA.owner }, callerRunId: newlyAFirst.runId,
        });
      }, [newlyB.id]);
      laterResult = await withFrozenReads(() => reader.read(laterFrame, input, null, TIME_ZONE, h.models, h.tallies));
    } finally {
      release.resolve();
    }
    const earlierResult = await earlierPromise;

    const [oracleEarlier, oracleLater] = await withFrozenReads(() => Promise.all([
      readFullAnalysisTurns(baseFrame, input, null, TIME_ZONE, h.models, h.tallies),
      readFullAnalysisTurns(laterFrame, input, null, TIME_ZONE, h.models, h.tallies),
    ]));
    assert.equal(JSON.stringify(earlierResult), JSON.stringify(oracleEarlier), 'earlier read must match its own oracle');
    assert.equal(JSON.stringify(laterResult), JSON.stringify(oracleLater), 'later read must match its own oracle');

    const joinedLater = resolved.find(entry => entry.pv === laterFrame.records.pv && entry.tasks.includes(newlyA.id))!;
    assert.ok(joinedLater && joinedLater.tasks.includes(newlyB.id));

    // Publish next version with unrelated comment on C -> joined [newlyA, newlyB] cluster MUST be reused.
    const nextFrame = h.publish([{ kind: 'task', id: unrelatedC.id }], () => {
      h.insertLog(unrelatedC.id, 'reported', { title: 'Unrelated v3 note (joining-key test)' });
    });
    await assertEquivalent(reader, nextFrame, input, null, h.models, h.tallies, '12b-v3');
    const joinedNext = resolved.find(entry => entry.pv === nextFrame.records.pv && entry.tasks.includes(newlyA.id))!;
    assert.equal(joinedNext.reused, true, 'joined cluster from v2 must be reused in v3');
    assert.equal(joinedNext.index, joinedLater.index, 'v3 must reuse exact TurnIndex instance from v2');
  });

  // Case 12c: A failed cluster build does not poison `completed` or `snapshots`; retrying on the same frame succeeds.
  await t.test('failed cluster build does not cache partial state and clears snapshot promise for retry', async () => {
    let failOnce = true;
    const reader = new AnalysisTurnReader({
      onUnitBuild: () => {
        if (failOnce) {
          failOnce = false;
          throw new Error('simulated cluster build fault');
        }
      },
    });
    const current = h.currentFrame();
    const input: AnalysisTurnsInput = { period: 'all', limit: 200 };
    await assert.rejects(
      () => withFrozenReads(() => reader.read(current, input, null, TIME_ZONE, h.models, h.tallies)),
      /simulated cluster build fault/,
    );
    await assertEquivalent(reader, current, input, null, h.models, h.tallies, '12c-retry-after-fault');
  });
});

test('fragment scenarios S1-S7: retries, per-link-kind isolation, state updates, hub reuse, outside-message log, message-fact invalidation, and merge-pause concurrency', async t => {
  await t.test('S1: coordinator retry after joined trial keeps merged attribution and counts across both turns', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const resolved: { pv: number; tasks: readonly string[]; runs: readonly string[]; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onUnitResolved: (pubPv, tasks, runs, _index, reused) => resolved.push({ pv: pubPv, tasks, runs, reused }),
    });

    const conv = h.createConversation();
    const taskA = h.createTask('S1 task M', 'P1');
    const taskB = h.createTask('S1 task N', 'P1');
    let r1Id = '';
    let jId = '';
    let r2Id = '';
    const frame = h.publish([
      { kind: 'task', id: taskA.id },
      { kind: 'task', id: taskB.id },
      { kind: 'conversation', id: conv },
    ], () => {
      const m1 = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's1-msg-m', body: 'S1 message M', state: 'failed', linkedTasks: [taskA.id],
      });
      r1Id = m1.runId;
      jId = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's1-msg-n', body: 'S1 message N', state: 'joined', into: r1Id, linkedTasks: [taskB.id],
      }).runId;
      r2Id = h.insertCoordinatorRun({
        conversationId: conv, messageId: 's1-msg-m', body: 'S1 message M', result: 'S1 retry succeeded', state: 'succeeded',
      }).runId;
      h.updateCoordinatorRun(r1Id, cur => ({ ...cur, supersededBy: r2Id }));
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'Work for M.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's1-msg-m' },
      });
      h.insertTaskRequestAndRun({
        taskId: taskB.id, placementId: taskB.owner, words: 'Work for N.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's1-msg-n' },
      });
    }, [taskA.id, taskB.id]);

    const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S1-list') as AnalysisTurnsList;
    assert.ok(list.counts.merged && list.counts.merged.launches >= 1);
    for (const turnId of ['s1-msg-m', 's1-msg-n']) {
      const d = await assertEquivalent(reader, frame, { turn: turnId, limit: 100 }, null, h.models, h.tallies, `S1-detail:${turnId}`) as AnalysisTurnDetail;
      const r2Entries = d.records.filter(r => r.type === 'run' && r.run.id === r2Id);
      assert.equal(r2Entries.length, 1, `${turnId}: retry run ${r2Id} must appear once`);
      assert.equal(r2Entries[0]!.type === 'run' && r2Entries[0]!.run.attribution, 'merged', `${turnId}: retry run must be merged`);
    }
    const coordUnit = resolved.find(e => e.pv === frame.records.pv && e.runs.includes(r2Id))!;
    assert.ok(coordUnit && coordUnit.runs.includes(r1Id) && coordUnit.runs.includes(jId), 'retry and joined runs must share one coordinator unit');
  });

  await t.test('S2: each attribution-affecting link kind independently links two tasks', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    // 1. Run.caller
    {
      const a = h.createTask('S2 caller A', 'P1');
      const b = h.createTask('S2 caller B', 'P1');
      let rootReq = '';
      let bRun = '';
      const frame = h.publish([{ kind: 'task', id: a.id }, { kind: 'task', id: b.id }], () => {
        const ra = h.insertTaskRequestAndRun({ taskId: a.id, placementId: a.owner, words: 'S2 caller root.' });
        rootReq = ra.reqId;
        bRun = h.insertTaskRequestAndRun({
          taskId: b.id, placementId: b.owner, words: 'S2 caller child.',
          author: { kind: 'placement', placementId: a.owner }, callerRunId: ra.runId,
        }).runId;
      }, [a.id, b.id]);
      await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S2-caller-list');
      const d = await assertEquivalent(reader, frame, { turn: rootReq, limit: 100 }, null, h.models, h.tallies, 'S2-caller-detail') as AnalysisTurnDetail;
      assert.ok(d.records.some(r => r.type === 'run' && r.run.id === bRun));
    }

    // 2. log.runId
    {
      const a = h.createTask('S2 log.runId A', 'P1');
      const b = h.createTask('S2 log.runId B', 'P1');
      let rootReq = '';
      const frame = h.publish([{ kind: 'task', id: a.id }, { kind: 'task', id: b.id }], () => {
        const ra = h.insertTaskRequestAndRun({ taskId: a.id, placementId: a.owner, words: 'S2 log.runId root.' });
        rootReq = ra.reqId;
        h.insertLog(b.id, 'reported', {
          runId: ra.runId, title: 'Cross-task log referencing Ra',
          reason: { trigger: { code: 'found', fields: ['context'] } },
        });
      }, [a.id, b.id]);
      const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S2-log-runId-list') as AnalysisTurnsList;
      await assertEquivalent(reader, frame, { turn: rootReq, limit: 100 }, null, h.models, h.tallies, 'S2-log-runId-detail');
      const row = list.rows!.find(r => r.turn === rootReq)!;
      assert.ok(row.reasons.includes('trigger:found'), 'log.runId must link cross-task trigger note to A turn');
    }

    // 3. return.causeLogId
    // Note: Under the control database schema triggers and foreign keys, the following link kinds kept in `turnLinks`
    // cannot independently connect two tasks without another edge (or are always intra-task), so they cannot be
    // isolated as sole cross-task links on a valid database:
    // - `return.requestId`: `returns_insert` + `requests_open_cycle` + `runs_witness_insert` require a closed request
    //   to have a wait cycle on `to_task_id` (placement author, never human/main), so any Run on that request already
    //   links the two tasks via `Run.caller` (and without a Run, `traceRequest` resolves to `unknown`).
    // - `return.boundaryRunId`: `returns_insert` requires `request_id` on the same task whenever `boundary_run_id` is
    //   non-null, and `returnEdge` follows `requestId` before `boundaryRunId`.
    // - `return.receivedBy`: `return_delivery_insert` requires `wake_request_id` to belong to `returns.to_task_id`,
    //   so it is always in the receiving task's `ownDefines`.
    // - `decision.fact.subjectRun`: `FOREIGN KEY(task_id, subject_run_id) REFERENCES runs(task_id, id)` restricts
    //   `subject_run_id` to the decision's own task (`ownDefines`).
    {
      const a = h.createTask('S2 return.causeLogId A', 'P1');
      const b = h.createTask('S2 return.causeLogId B', 'P1');
      let rootReq = '';
      let wakeRun = '';
      const frame = h.publish([{ kind: 'task', id: a.id }, { kind: 'task', id: b.id }, { kind: 'return', id: 's2-ret-log' }], () => {
        const ra = h.insertTaskRequestAndRun({ taskId: a.id, placementId: a.owner, words: 'S2 return.causeLogId root.' });
        rootReq = ra.reqId;
        const logA = h.insertLog(a.id, 'reported', {
          actor: { kind: 'placement', placementId: a.owner }, runId: ra.runId, title: 'A reported',
        }).logId;
        const at = h.nextAt();
        h.db.prepare('INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at) VALUES(?,NULL,?,?,NULL,?,?)')
          .run('s2-ret-log', b.id, 'work_changed', logA, at);
        const wake = h.insertTaskRequestAndRun({
          taskId: b.id, placementId: b.owner, words: 'Wake via return.causeLogId.',
          author: { kind: 'placement', placementId: b.owner }, purpose: 'return_continuation',
        });
        wakeRun = wake.runId;
        h.db.prepare('INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at) VALUES(?,?,?,?)')
          .run('s2-ret-log', wake.reqId, at, h.nextAt());
      }, [a.id, b.id]);
      await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S2-ret-log-list');
      const d = await assertEquivalent(reader, frame, { turn: rootReq, limit: 100 }, null, h.models, h.tallies, 'S2-ret-log-detail') as AnalysisTurnDetail;
      assert.ok(d.records.some(r => r.type === 'run' && r.run.id === wakeRun));
    }

    // 4. decision.fact.subjectRequest (via closing -> causeLogId -> runId):
    // Parent P delegates reqA to child A (closed by a return on P with boundary_run_id=NULL and cause_log_id=logA).
    // Unrelated task B records a decision with ONLY `subjectRequest: reqA` (origin: 'request', subjectRun: null).
    // The sole link connecting B to {P, A} is `decision.fact.subjectRequest`.
    {
      const p = h.createTask('S2 subjectRequest parent P', 'P1');
      const a = h.createTask('S2 subjectRequest child A', 'P1', p.id);
      const b = h.createTask('S2 subjectRequest judge B', 'P1');
      let rootReq = '';
      const frame = h.publish([
        { kind: 'task', id: p.id },
        { kind: 'task', id: a.id },
        { kind: 'task', id: b.id },
        { kind: 'return', id: 's2-ret-subreq' },
      ], () => {
        const rp = h.insertTaskRequestAndRun({ taskId: p.id, placementId: p.owner, words: 'S2 subjectRequest root on P.' });
        rootReq = rp.reqId;
        const ra = h.insertTaskRequestAndRun({
          taskId: a.id, placementId: a.owner, words: 'S2 delegated work on A.',
          author: { kind: 'placement', placementId: p.owner }, callerRunId: rp.runId,
        });
        const logA = h.insertLog(a.id, 'reported', {
          actor: { kind: 'placement', placementId: a.owner }, runId: ra.runId, title: 'A finished work',
        }).logId;
        h.db.prepare('INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at) VALUES(?,?,?,?,NULL,?,?)')
          .run('s2-ret-subreq', ra.reqId, p.id, 'succeeded', logA, h.nextAt());
        const src = h.insertLog(b.id, 'reported', { title: 'B judges A request' });
        insertDecision(h.db, resultDecisionSchema.parse({
          id: 's2-dec-subreq', task: b.id, source: src.logId, at: src.at, origin: 'request',
          actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
          subjectRequest: ra.reqId, subjectRun: null, subjectLog: null, question: null,
          taken: { code: 'fix', cause: 'shortfall', aspects: [] },
        }));
      }, [p.id, a.id, b.id]);
      const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S2-subreq-list') as AnalysisTurnsList;
      await assertEquivalent(reader, frame, { turn: rootReq, limit: 100 }, null, h.models, h.tallies, 'S2-subreq-detail');
      const row = list.rows!.find(r => r.turn === rootReq)!;
      assert.deepEqual(row.verdicts, [{ code: 'fix', cause: 'shortfall' }]);
    }
  });

  await t.test('S3: coordinator Run state/ended_at transition in-place rebuilds unit and updates output', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskA = h.createTask('S3 task', 'P1');
    let coordRunId = '';
    const frame1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      coordRunId = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's3-msg', body: 'S3 message', state: 'running', live: true, linkedTasks: [taskA.id],
      }).runId;
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'S3 work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's3-msg' },
      });
    }, [taskA.id]);

    await assertEquivalent(reader, frame1, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S3-running-list');
    const d1 = await assertEquivalent(reader, frame1, { turn: 's3-msg', limit: 100 }, null, h.models, h.tallies, 'S3-running-detail') as AnalysisTurnDetail;
    const r1 = d1.records.find(r => r.type === 'run' && r.run.id === coordRunId)!;
    assert.ok(r1.type === 'run' && r1.run.state === 'running' && r1.run.endedAt === null);

    const endedAt = h.nextAt();
    const frame2 = h.publish([{ kind: 'run', id: coordRunId }], () => {
      h.updateCoordinatorRun(coordRunId, cur => ({
        ...cur,
        state: 'succeeded',
        ended_at: endedAt,
        exit: { code: 0, signal: null },
        usage: { includesEarlier: false, conversation: null, run: { input: 2500, output: 400, cacheRead: 0, cacheWrite: 0 } },
      }));
    });

    await assertEquivalent(reader, frame2, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S3-ended-list');
    const d2 = await assertEquivalent(reader, frame2, { turn: 's3-msg', limit: 100 }, null, h.models, h.tallies, 'S3-ended-detail') as AnalysisTurnDetail;
    const r2 = d2.records.find(r => r.type === 'run' && r.run.id === coordRunId)!;
    assert.ok(r2.type === 'run' && r2.run.state === 'succeeded' && r2.run.endedAt === endedAt);
  });

  await t.test('S4: hub message separates task units so editing one side reuses the other', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const resolved: { pv: number; tasks: readonly string[]; index: TurnIndex; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onUnitResolved: (pubPv, tasks, _runs, index, reused) => resolved.push({ pv: pubPv, tasks, index, reused }),
    });

    const conv = h.createConversation();
    const hubA = h.createTask('S4 hub A', 'P1');
    const hubB = h.createTask('S4 hub B', 'P1');
    const frame1 = h.publish([{ kind: 'task', id: hubA.id }, { kind: 'task', id: hubB.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's4-hub-msg', body: 'Shared hub message', linkedTasks: [hubA.id, hubB.id],
      });
      const rA = h.insertTaskRequestAndRun({
        taskId: hubA.id, placementId: hubA.owner, words: 'Hub A work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's4-hub-msg' },
      });
      // Hub A reports done while Hub B has not yet replied, so `resultAt` stays null only if both tasks stay in `direct`.
      h.insertLog(hubA.id, 'reported', {
        actor: { kind: 'placement', placementId: hubA.owner }, runId: rA.runId, toState: 'done', title: 'Hub A done',
      });
      h.insertTaskRequestAndRun({
        taskId: hubB.id, placementId: hubB.owner, words: 'Hub B work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's4-hub-msg' },
      });
    }, [hubA.id, hubB.id]);

    await assertEquivalent(reader, frame1, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S4-v1-list');
    await assertEquivalent(reader, frame1, { turn: 's4-hub-msg', limit: 100 }, null, h.models, h.tallies, 'S4-v1-detail');
    const unitB1 = resolved.find(e => e.pv === frame1.records.pv && e.tasks.includes(hubB.id))!;
    assert.equal(unitB1.tasks.includes(hubA.id), false, 'hubA and hubB must be in separate units');

    resolved.length = 0;
    const frame2 = h.publish([{ kind: 'task', id: hubA.id }], () => {
      h.insertLog(hubA.id, 'reported', {
        title: 'Hub A update', reason: { trigger: { code: 'refine', fields: ['title'] } },
      });
      h.insertTaskRequestAndRun({
        taskId: hubA.id, placementId: hubA.owner, words: 'Hub A follow-up.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's4-hub-msg' },
      });
    }, [hubA.id]);

    await assertEquivalent(reader, frame2, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S4-v2-list');
    await assertEquivalent(reader, frame2, { turn: 's4-hub-msg', limit: 100 }, null, h.models, h.tallies, 'S4-v2-detail');
    const unitA2 = resolved.find(e => e.pv === frame2.records.pv && e.tasks.includes(hubA.id))!;
    const unitB2 = resolved.find(e => e.pv === frame2.records.pv && e.tasks.includes(hubB.id))!;
    assert.equal(unitA2.reused, false, 'edited hubA unit must rebuild');
    assert.equal(unitB2.reused, true, 'untouched hubB unit must be reused');
    assert.equal(unitB2.index, unitB1.index, 'hubB unit must reuse exact TurnIndex object');
  });

  await t.test('S5: non-answer log citing message referenced only by another unit matches full scope', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskA = h.createTask('S5 direct citer A', 'P1');
    const taskB = h.createTask('S5 non-answer log B', 'P1');
    let wakeRunB = '';
    const frame = h.publish([
      { kind: 'task', id: taskA.id },
      { kind: 'task', id: taskB.id },
      { kind: 'conversation', id: conv },
      { kind: 'return', id: 's5-ret' },
    ], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's5-msg', body: 'S5 screen message', linkedTasks: [taskA.id],
      });
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'A work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's5-msg' },
      });
      // B has NO request/answered/dialogue citing `s5-msg`, only a non-answer log with actor.message + a return citing it.
      const logB = h.insertLog(taskB.id, 'reported', {
        actor: { kind: 'main', provider: 'codex', conversationId: conv, message: 's5-msg' },
        title: 'B non-answer note',
        reason: { trigger: { code: 'instruction', fields: ['context'] } },
      }).logId;
      const at = h.nextAt();
      h.db.prepare('INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,cause_log_id,created_at) VALUES(?,NULL,?,?,NULL,?,?)')
        .run('s5-ret', taskB.id, 'work_changed', logB, at);
      const wake = h.insertTaskRequestAndRun({
        taskId: taskB.id, placementId: taskB.owner, words: 'B continuation from non-answer message log.',
        author: { kind: 'placement', placementId: taskB.owner }, purpose: 'return_continuation',
      });
      wakeRunB = wake.runId;
      h.db.prepare('INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at) VALUES(?,?,?,?)')
        .run('s5-ret', wake.reqId, at, h.nextAt());
    }, [taskA.id, taskB.id]);

    const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S5-list') as AnalysisTurnsList;
    const d = await assertEquivalent(reader, frame, { turn: 's5-msg', limit: 100 }, null, h.models, h.tallies, 'S5-detail') as AnalysisTurnDetail;
    await assertEquivalent(reader, frame, { period: 'all', task: taskB.id, limit: 200 }, null, h.models, h.tallies, 'S5-taskB-list');
    assert.ok(list.rows!.find(r => r.turn === 's5-msg')!.reasons.includes('trigger:instruction'));
    assert.ok(d.records.some(r => r.type === 'run' && r.run.id === wakeRunB));
  });

  await t.test('S6a: origin-only invalidation when message has no dialogue in P1 task', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const resolved: { pv: number; tasks: readonly string[]; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onUnitResolved: (pubPv, tasks, _runs, _index, reused) => resolved.push({ pv: pubPv, tasks, reused }),
    });

    const conv = h.createConversation();
    const taskA = h.createTask('S6a P1 request-only task', 'P1');
    const taskB = h.createTask('S6a P2 outside task', h.proj2.id);
    const body = 'S6a secret origin text';
    const frame1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'task', id: taskB.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({ conversationId: conv, messageId: 's6a-msg', body });
      // Request cites s6a-msg, NO dialogue on taskA -> taskA records only `origin(s6a-msg)`, not `visible(s6a-msg)`.
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'S6a work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's6a-msg' },
      });
    }, [taskA.id, taskB.id]);

    const d1 = await assertEquivalent(reader, frame1, { turn: 's6a-msg', project: 'P1' }, null, h.models, h.tallies, 'S6a-v1') as AnalysisTurnDetail;
    assert.equal(d1.text, body);

    // P2 task cites s6a-msg -> P1 view flips text to null; taskA unit must rebuild (`reused === false`).
    resolved.length = 0;
    const frame2 = h.publish([
      { kind: 'task', id: taskB.id },
      { kind: 'dialogue', id: JSON.stringify([taskB.uuid, 's6a-msg']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskB.uuid, 's6a-msg');
    }, [taskB.id]);
    const d2 = await assertEquivalent(reader, frame2, { turn: 's6a-msg', project: 'P1' }, null, h.models, h.tallies, 'S6a-v2') as AnalysisTurnDetail;
    assert.equal(d2.text, null);
    assert.equal(resolved.find(e => e.pv === frame2.records.pv && e.tasks.includes(taskA.id))!.reused, false);

    // Remove P2 citation -> P1 view flips text back to body; taskA unit must rebuild again.
    resolved.length = 0;
    const frame3 = h.publish([
      { kind: 'task', id: taskB.id },
      { kind: 'dialogue', id: JSON.stringify([taskB.uuid, 's6a-msg']) },
    ], () => {
      h.db.prepare('DELETE FROM task_dialogues WHERE task_uuid=? AND request_id=?').run(taskB.uuid, 's6a-msg');
    }, [taskB.id]);
    const d3 = await assertEquivalent(reader, frame3, { turn: 's6a-msg', project: 'P1' }, null, h.models, h.tallies, 'S6a-v3') as AnalysisTurnDetail;
    assert.equal(d3.text, body);
    assert.equal(resolved.find(e => e.pv === frame3.records.pv && e.tasks.includes(taskA.id))!.reused, false);
  });

  await t.test('S6b: text and screen reply both flip when outside citation is added and removed', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const resolved: { pv: number; tasks: readonly string[]; runs: readonly string[]; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onUnitResolved: (pubPv, tasks, runs, _index, reused) => resolved.push({ pv: pubPv, tasks, runs, reused }),
    });

    const conv = h.createConversation();
    const taskA = h.createTask('S6b P1 task', 'P1');
    const taskB = h.createTask('S6b P2 task', h.proj2.id);
    const body = 'S6b body text';
    let coordRunId = '';
    const frame1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'task', id: taskB.id }, { kind: 'conversation', id: conv }], () => {
      coordRunId = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's6b-msg', body, result: 'S6b coordinator answer', linkedTasks: [taskA.id],
      }).runId;
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'S6b work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's6b-msg' },
      });
    }, [taskA.id, taskB.id]);

    const d1 = await assertEquivalent(reader, frame1, { turn: 's6b-msg', project: 'P1' }, null, h.models, h.tallies, 'S6b-v1-detail') as AnalysisTurnDetail;
    await assertEquivalent(reader, frame1, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies, 'S6b-v1-list');
    assert.equal(d1.text, body);
    assert.ok(d1.records.some(r => r.type === 'reply' && r.reply.kind === 'message'));

    resolved.length = 0;
    const frame2 = h.publish([
      { kind: 'task', id: taskB.id },
      { kind: 'dialogue', id: JSON.stringify([taskB.uuid, 's6b-msg']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskB.uuid, 's6b-msg');
    }, [taskB.id]);
    const d2 = await assertEquivalent(reader, frame2, { turn: 's6b-msg', project: 'P1' }, null, h.models, h.tallies, 'S6b-v2-detail') as AnalysisTurnDetail;
    await assertEquivalent(reader, frame2, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies, 'S6b-v2-list');
    assert.equal(d2.text, null);
    assert.equal(d2.records.some(r => r.type === 'reply' && r.reply.kind === 'message'), false);
    assert.equal(resolved.find(e => e.pv === frame2.records.pv && e.tasks.includes(taskA.id))!.reused, false);
    assert.equal(resolved.find(e => e.pv === frame2.records.pv && e.runs.includes(coordRunId))!.reused, false);

    resolved.length = 0;
    const frame3 = h.publish([
      { kind: 'task', id: taskB.id },
      { kind: 'dialogue', id: JSON.stringify([taskB.uuid, 's6b-msg']) },
    ], () => {
      h.db.prepare('DELETE FROM task_dialogues WHERE task_uuid=? AND request_id=?').run(taskB.uuid, 's6b-msg');
    }, [taskB.id]);
    const d3 = await assertEquivalent(reader, frame3, { turn: 's6b-msg', project: 'P1' }, null, h.models, h.tallies, 'S6b-v3-detail') as AnalysisTurnDetail;
    await assertEquivalent(reader, frame3, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies, 'S6b-v3-list');
    assert.equal(d3.text, body);
    assert.ok(d3.records.some(r => r.type === 'reply' && r.reply.kind === 'message'));
    assert.equal(resolved.find(e => e.pv === frame3.records.pv && e.tasks.includes(taskA.id))!.reused, false);
    assert.equal(resolved.find(e => e.pv === frame3.records.pv && e.runs.includes(coordRunId))!.reused, false);
  });

  await t.test('S6c: replyRun identity change with fixed task material invalidates screen reply', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskA = h.createTask('S6c task', 'P1');
    let r1Id = '';
    const baseFrame = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      r1Id = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's6c-msg', body: 'S6c message', result: 'S6c reply words', linkedTasks: [taskA.id],
      }).runId;
    }, [taskA.id]);

    const d0 = await assertEquivalent(reader, baseFrame, { turn: 's6c-msg' }, null, h.models, h.tallies, 'S6c-v0') as AnalysisTurnDetail;
    const reply0 = d0.records.find(r => r.type === 'reply' && r.reply.kind === 'message');
    assert.ok(reply0 && reply0.type === 'reply' && reply0.reply.run === r1Id);

    const baseRecords = baseFrame.records;
    const r2Id = 'R999901' as const;
    const r2Started = h.nextAt();
    const r2Ended = h.nextAt();
    const r2Running = Object.freeze(coordinatorRecord(r2Id, {
      conversationId: conv, requestId: 's6c-msg', agent: 'codex', cwd: h.root, state: 'running',
      created_at: r2Started, started_at: r2Started, ended_at: null, exit: null,
      launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'high' }), usage: null,
    }));
    const r2Finished = Object.freeze(coordinatorRecord(r2Id, {
      conversationId: conv, requestId: 's6c-msg', agent: 'codex', cwd: h.root, state: 'succeeded',
      created_at: r2Started, started_at: r2Started, ended_at: r2Ended, exit: { code: 0, signal: null },
      launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'high' }), usage: null,
    }));

    const wrapReplyRun = (nextPv: number, replacement: typeof r2Running) => {
      const proxy = new Proxy(baseRecords, {
        get(target, prop, receiver) {
          if (prop === 'pv') return nextPv;
          if (prop === 'messageRow') {
            return (id: string) => {
              const row = target.messageRow(id);
              return id === 's6c-msg' ? Object.freeze({ ...row, reply: replacement }) : row;
            };
          }
          if (prop === 'coordinatorRun') {
            return (id: string) => {
              const fact = target.coordinatorRun(id);
              return id === 's6c-msg' && fact ? { ...fact, execution: replacement } : fact;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return makeFrame(proxy);
    };

    // Step 1: ended R1 -> running R2 (same fixed material). Reply must disappear (R1 must NOT remain).
    const frameStep1 = wrapReplyRun(baseRecords.pv + 1, r2Running);
    const d1 = await assertEquivalent(reader, frameStep1, { turn: 's6c-msg' }, null, h.models, h.tallies, 'S6c-step1') as AnalysisTurnDetail;
    assert.equal(d1.records.some(r => r.type === 'reply' && r.reply.kind === 'message'), false);

    // Step 2: running R2 -> finished R2 (same Run ID R2, new object identity). Reply must appear with R2 and r2Ended.
    const frameStep2 = wrapReplyRun(baseRecords.pv + 2, r2Finished);
    const d2 = await assertEquivalent(reader, frameStep2, { turn: 's6c-msg' }, null, h.models, h.tallies, 'S6c-step2') as AnalysisTurnDetail;
    const reply2 = d2.records.find(r => r.type === 'reply' && r.reply.kind === 'message');
    assert.ok(reply2 && reply2.type === 'reply' && reply2.reply.run === r2Id && reply2.reply.at === r2Ended);
  });

  await t.test('S6d: referenced(M) flipping false->true with unchanged hidden origin invalidates coordinator unit', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskX = h.createTask('S6d P1 cites N', 'P1');
    const taskOut = h.createTask('S6d P2 cites M', h.proj2.id);
    const frame1 = h.publish([
      { kind: 'task', id: taskX.id },
      { kind: 'task', id: taskOut.id },
      { kind: 'conversation', id: conv },
    ], () => {
      // M trial R1 (not joined, has usage) <- U trial Ju joins R1.
      const r1 = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's6d-m', body: 'S6d M body', state: 'succeeded', linkedTasks: [taskOut.id],
      });
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's6d-u', body: 'S6d U body', state: 'joined', into: r1.runId,
      });
      // M later trial R2 (succeeded) <- N trial Jn joins R2.
      const r2 = h.insertCoordinatorRun({
        conversationId: conv, messageId: 's6d-m', body: 'S6d M body', state: 'succeeded',
      });
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's6d-n', body: 'S6d N body', state: 'joined', into: r2.runId, linkedTasks: [taskX.id],
      });
      h.insertTaskRequestAndRun({
        taskId: taskX.id, placementId: taskX.owner, words: 'Work on N.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's6d-n' },
      });
    }, [taskX.id, taskOut.id]);

    const list1 = await assertEquivalent(reader, frame1, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies, 'S6d-v1') as AnalysisTurnsList;

    // Now P1 taskY cites M while P2 taskOut still cites M -> M stays hidden (same Origin object), only referenced(M) flips false -> true.
    const taskY = h.createTask('S6d P1 cites M', 'P1');
    const frame2 = h.publish([
      { kind: 'task', id: taskY.id },
      { kind: 'dialogue', id: JSON.stringify([taskY.uuid, 's6d-m']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskY.uuid, 's6d-m');
    }, [taskY.id]);

    const list2 = await assertEquivalent(reader, frame2, { period: 'all', project: 'P1', limit: 200 }, null, h.models, h.tallies, 'S6d-v2') as AnalysisTurnsList;
    assert.equal(list2.counts.merged!.launches, list1.counts.merged!.launches + 1, 'R1 must enter merged launches once M becomes referenced');
  });

  await t.test('S7: older read paused right before merge does not overwrite newer ScopeRecord mergedTurns', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);

    const conv = h.createConversation();
    const taskA = h.createTask('S7 task A', 'P1');
    const taskB = h.createTask('S7 task B', 'P1');
    const taskC = h.createTask('S7 unrelated C', 'P1');
    const frame1 = h.publish([
      { kind: 'task', id: taskA.id },
      { kind: 'task', id: taskB.id },
      { kind: 'task', id: taskC.id },
      { kind: 'conversation', id: conv },
    ], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's7-msg', body: 'S7 shared message', linkedTasks: [taskA.id, taskB.id],
      });
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'S7 A work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's7-msg' },
      });
      h.insertTaskRequestAndRun({
        taskId: taskB.id, placementId: taskB.owner, words: 'S7 B work.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's7-msg' },
      });
      h.insertTaskRequestAndRun({ taskId: taskC.id, placementId: taskC.owner, words: 'S7 C work.' });
    }, [taskA.id, taskB.id, taskC.id]);
    const v1Pv = frame1.records.pv;

    const v1AtMerge = deferred();
    const releaseV1 = deferred();
    const mergedEvents: { pv: number; turnId: string; turn: Turn; reused: boolean }[] = [];
    const reader = new AnalysisTurnReader({
      onMerge: async pubPv => {
        if (pubPv === v1Pv) {
          v1AtMerge.resolve();
          await releaseV1.promise;
        }
      },
      onTurnMerged: (pubPv, turnId, turn, reused) => {
        mergedEvents.push({ pv: pubPv, turnId, turn, reused });
      },
    });
    const input: AnalysisTurnsInput = { period: 'all', limit: 200 };

    const v1Promise = withFrozenReads(() => reader.read(frame1, input, null, TIME_ZONE, h.models, h.tallies));
    let frame2!: PublishedFrame;
    let v2Result: unknown;
    try {
      await v1AtMerge.promise;
      frame2 = h.publish([{ kind: 'task', id: taskA.id }], () => {
        h.insertTaskRequestAndRun({
          taskId: taskA.id, placementId: taskA.owner, words: 'S7 A second work.',
          author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's7-msg' },
        });
      }, [taskA.id]);
      v2Result = await withFrozenReads(() => reader.read(frame2, input, null, TIME_ZONE, h.models, h.tallies));
    } finally {
      releaseV1.resolve();
    }
    const v1Result = await v1Promise;

    const [oracle1, oracle2] = await withFrozenReads(() => Promise.all([
      readFullAnalysisTurns(frame1, input, null, TIME_ZONE, h.models, h.tallies),
      readFullAnalysisTurns(frame2, input, null, TIME_ZONE, h.models, h.tallies),
    ]));
    assert.equal(JSON.stringify(v1Result), JSON.stringify(oracle1));
    assert.equal(JSON.stringify(v2Result), JSON.stringify(oracle2));

    const v2Merged = mergedEvents.find(e => e.pv === frame2.records.pv && e.turnId === 's7-msg')!;
    assert.ok(v2Merged && !v2Merged.reused);

    // Unrelated update on C -> v3 must reuse v2's exact merged Turn object for s7-msg.
    const frame3 = h.publish([{ kind: 'task', id: taskC.id }], () => {
      h.insertLog(taskC.id, 'reported', { title: 'S7 unrelated C note' });
    });
    await assertEquivalent(reader, frame3, input, null, h.models, h.tallies, 'S7-v3');
    const v3Merged = mergedEvents.find(e => e.pv === frame3.records.pv && e.turnId === 's7-msg')!;
    assert.equal(v3Merged.reused, true, 'v3 must reuse v2 merged turn rather than stale v1 turn');
    assert.equal(v3Merged.turn, v2Merged.turn, 'v3 must reuse exact Turn object from v2');
  });
});

test('deterministic ordering S8-S10: representative task, same-timestamp replies, and same-timestamp decisions', async t => {
  await t.test('S8: representative task picks lowest task number in direct even when higher-numbered task enters direct earlier', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    // taskA has a SMALLER task number (P1) and enters direct only via an answered log (processed after requests).
    // taskB has a LARGER task number (P2) and enters direct via a request citing M (processed before logs).
    const taskA = h.createTask('S8 small task A', 'P1');
    const taskB = h.createTask('S8 large task B', h.proj2.id);
    assert.ok(Number(taskA.id.slice(1)) < Number(taskB.id.slice(1)));

    const frame = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'task', id: taskB.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({ conversationId: conv, messageId: 's8-msg', body: 'S8 shared message' });
      h.insertTaskRequestAndRun({
        taskId: taskB.id, placementId: taskB.owner, words: 'B direct request.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's8-msg' },
      });
      const q = h.insertLog(taskA.id, 'asked', {
        actor: { kind: 'placement', placementId: taskA.owner }, askedTo: null, title: 'Question on A', description: 'Confirm.',
        decide: [{ decide_kind: 'accept', decide_question: 'Proceed?' }],
      }).logId;
      const ans = h.insertLog(taskA.id, 'answered', {
        questionId: q, actor: { kind: 'main', provider: 'codex', conversationId: conv, message: 's8-msg' },
      }).logId;
      h.db.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run(ans, q);
    }, [taskA.id, taskB.id]);

    const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S8-list') as AnalysisTurnsList;
    const row = list.rows!.find(r => r.turn === 's8-msg')!;
    assert.equal(row.task, taskA.id);
    assert.equal(row.project, 'P1');
    assert.equal(row.title, 'S8 small task A');

    const byProject = await assertEquivalent(reader, frame, { period: 'all', by: 'project', key: h.proj2.id, limit: 200 },
      null, h.models, h.tallies, 'S8-by-project-p2') as AnalysisTurnsList;
    assert.equal(byProject.rows!.some(r => r.turn === 's8-msg'), false, 's8-msg must be grouped under P1, not P2');

    const byProjectP1 = await assertEquivalent(reader, frame, { period: 'all', by: 'project', key: 'P1', limit: 200 },
      null, h.models, h.tallies, 'S8-by-project-p1') as AnalysisTurnsList;
    assert.equal(byProjectP1.rows!.some(r => r.turn === 's8-msg'), true, 's8-msg must appear under P1');
  });

  await t.test('S9: same-timestamp screen replies across tasks sort by task number across limit:1 cursor pagination', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    // Force T999 < T1000 numerically, while lexicographic sort (active when any task is frozen) puts 'T1000' BEFORE 'T999'.
    const taskSmall = h.createTask('S9 smaller task', 'P1', undefined, 'done', 999);
    const taskLarge = h.createTask('S9 larger task', 'P1', undefined, 'done', 1000);
    const frozenHelper = h.createTask('S9 frozen helper', 'P1', undefined, 'done', 1001);
    const frame = h.publish([
      { kind: 'task', id: taskSmall.id },
      { kind: 'task', id: taskLarge.id },
      { kind: 'task', id: frozenHelper.id },
      { kind: 'conversation', id: conv },
    ], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's9-msg', body: 'S9 message', result: 'S9 shared answer',
        linkedTasks: [taskLarge.id, taskSmall.id],
      });
    }, [taskSmall.id, taskLarge.id, frozenHelper.id]);
    withFrozenReads(() => h.records.freezeTask(frozenHelper.id));

    // Confirm material order is reversed (T100 before T99) in `records.taskIds()`.
    const order = [...frame.records.taskIds()];
    assert.ok(order.indexOf(taskLarge.id) < order.indexOf(taskSmall.id), 'taskIds must feed T100 before T99');

    const replies: { task: string; id: string }[] = [];
    let cursor: string | undefined;
    let totalSeen = 0;
    do {
      const page = await assertEquivalent(reader, frame, { turn: 's9-msg', limit: 1, ...(cursor ? { cursor } : {}) },
        null, h.models, h.tallies, `S9-page-${totalSeen}`) as AnalysisTurnDetail;
      for (const entry of page.records) {
        totalSeen++;
        if (entry.type === 'reply' && entry.reply.kind === 'message' && entry.reply.id === 's9-msg') {
          replies.push({ task: entry.reply.task, id: entry.reply.id });
        }
      }
      cursor = page.cursor ?? undefined;
    } while (cursor);

    assert.deepEqual(replies.map(r => r.task), [taskSmall.id, taskLarge.id], 'replies must be ordered T99 -> T100 with no duplicates or omissions');
  });

  await t.test('S10: same-timestamp decisions sort by fact.id even when higher fact.id is inserted first', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const task = h.createTask('S10 decisions task', 'P1');
    let rootReq = '';
    const frame = h.publish([{ kind: 'task', id: task.id }], () => {
      const ra1 = h.insertTaskRequestAndRun({ taskId: task.id, placementId: task.owner, words: 'S10 root work.' });
      rootReq = ra1.reqId;
      const ra2 = h.insertTaskRequestAndRun({
        taskId: task.id, placementId: task.owner, words: 'S10 follow-up run.',
        author: { kind: 'placement', placementId: task.owner }, callerRunId: ra1.runId,
      });
      const sameAt = h.nextAt();
      const src1 = h.insertLog(task.id, 'reported', { at: sameAt, title: 'Decision Z source' });
      const src2 = h.insertLog(task.id, 'reported', { at: sameAt, title: 'Decision A source' });
      // Attach larger fact.id ('s10-dec-z') to ra1 (processed first) and smaller fact.id ('s10-dec-a') to ra2
      // at the exact same timestamp so insertion order is the reverse of the required fact.id order.
      insertDecision(h.db, resultDecisionSchema.parse({
        id: 's10-dec-z', task: task.id, source: src1.logId, at: sameAt, origin: 'request',
        actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
        subjectRequest: null, subjectRun: ra1.runId, subjectLog: null, question: null,
        taken: { code: 'fix', cause: 'shortfall', aspects: [] },
      }));
      insertDecision(h.db, resultDecisionSchema.parse({
        id: 's10-dec-a', task: task.id, source: src2.logId, at: sameAt, origin: 'request',
        actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
        subjectRequest: null, subjectRun: ra2.runId, subjectLog: null, question: null,
        taken: { code: 'adopted', cause: null, aspects: [] },
      }));
    }, [task.id]);

    const list = await assertEquivalent(reader, frame, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S10-list') as AnalysisTurnsList;
    const row = list.rows!.find(r => r.turn === rootReq)!;
    assert.deepEqual(row.verdicts, [
      { code: 'adopted', cause: null },
      { code: 'fix', cause: 'shortfall' },
    ], 'verdicts at the same timestamp must be ordered by fact.id ascending');
  });
});

test('message row cache & invalidation S11-S16 over real DatabaseWorkspaceRecords advance/reload/load', async t => {
  await t.test('S11a-c: screen message edits/abort, empty runByRequest -> trials, and empty joinedMessages -> join', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskA = h.createTask('S11 task A', 'P1');
    const taskB = h.createTask('S11 task B', h.proj2.id);

    // S11a: screen message arrives after task already cited its ID; and existing screen message is aborted.
    const fA1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's11a-abort', body: 'S11a abortable body', linkedTasks: [taskA.id],
      });
      // Task A cites `s11a-arrive` BEFORE its screen request row exists -> caches messageRow with screen: undefined.
      h.insertTaskRequestAndRun({
        taskId: taskA.id, placementId: taskA.owner, words: 'Work citing not-yet-arrived message.',
        author: { kind: 'main', provider: 'codex', conversationId: conv, message: 's11a-arrive' },
      });
    }, [taskA.id]);
    const dAbort1 = await assertEquivalent(reader, fA1, { turn: 's11a-abort' }, null, h.models, h.tallies, 'S11a-before-abort') as AnalysisTurnDetail;
    assert.equal(dAbort1.text, 'S11a abortable body');
    const arriveBefore = await assertEquivalent(reader, fA1, { turn: 's11a-arrive' }, null, h.models, h.tallies, 'S11a-before-arrive');
    assert.equal(arriveBefore, null, 'missing screen message must throw matching notFound before arrival');
    await assertEquivalent(reader, fA1, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S11a-v1-list');

    const fA2 = h.publish([{ kind: 'request', id: 's11a-abort' }, { kind: 'conversation', id: conv }], () => {
      h.db.prepare("UPDATE requests SET delivery_state='aborted' WHERE id=?").run('s11a-abort');
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's11a-arrive', body: 'S11a arrived body', linkedTasks: [taskA.id],
      });
    }, [taskA.id]);
    const abortAfter = await assertEquivalent(reader, fA2, { turn: 's11a-abort' }, null, h.models, h.tallies, 'S11a-after-abort');
    assert.equal(abortAfter, null, 'aborted screen message must throw matching notFound');
    const dArrive2 = await assertEquivalent(reader, fA2, { turn: 's11a-arrive' }, null, h.models, h.tallies, 'S11a-after-arrive') as AnalysisTurnDetail;
    assert.equal(dArrive2.text, 'S11a arrived body');
    await assertEquivalent(reader, fA2, { period: 'all', limit: 200 }, null, h.models, h.tallies, 'S11a-v2-list');

    // S11b: message with ZERO trials (empty runByRequest) -> add first trial R1 -> add retry trial R2.
    const fB1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's11b-msg', body: 'S11b zero-trial msg', skipRun: true, linkedTasks: [taskA.id],
      });
    }, [taskA.id]);
    const dB1 = await assertEquivalent(reader, fB1, { turn: 's11b-msg' }, null, h.models, h.tallies, 'S11b-zero-trials') as AnalysisTurnDetail;
    assert.equal(dB1.records.filter(r => r.type === 'run').length, 0);

    let s11bR1 = '';
    const fB2 = h.publish([], () => {
      s11bR1 = h.insertCoordinatorRun({
        conversationId: conv, messageId: 's11b-msg', body: 'S11b zero-trial msg', state: 'failed',
      }).runId;
    });
    const dB2 = await assertEquivalent(reader, fB2, { turn: 's11b-msg' }, null, h.models, h.tallies, 'S11b-first-trial') as AnalysisTurnDetail;
    assert.ok(dB2.records.some(r => r.type === 'run' && r.run.id === s11bR1));

    let s11bR2 = '';
    const fB3 = h.publish([], () => {
      s11bR2 = h.insertCoordinatorRun({
        conversationId: conv, messageId: 's11b-msg', body: 'S11b zero-trial msg', state: 'succeeded',
      }).runId;
      h.updateCoordinatorRun(s11bR1, cur => ({ ...cur, supersededBy: s11bR2 }));
    });
    const dB3 = await assertEquivalent(reader, fB3, { turn: 's11b-msg' }, null, h.models, h.tallies, 'S11b-retry-trial') as AnalysisTurnDetail;
    assert.ok(dB3.records.some(r => r.type === 'run' && r.run.id === s11bR2));

    // S11c: trial X with ZERO joinedMessages -> add message N (NOT directly referenced by P1) whose trial J joins X.
    // Reading P1 relies solely on `messageRow('s11c-host').next` (via `joinedMessages(runX)`) to discover N and J.
    let runX = '';
    const fC1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      runX = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's11c-host', body: 'S11c host msg', linkedTasks: [taskA.id],
      }).runId;
    }, [taskA.id]);
    const dC1 = await assertEquivalent(reader, fC1, { turn: 's11c-host', project: 'P1' }, null, h.models, h.tallies, 'S11c-before-join') as AnalysisTurnDetail;
    const xBefore = dC1.records.find(r => r.type === 'run' && r.run.id === runX)!;
    assert.ok(xBefore.type === 'run' && xBefore.run.attribution === 'assigned');

    const fC2 = h.publish([{ kind: 'task', id: taskB.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's11c-joined', body: 'S11c joined msg', state: 'joined', into: runX, linkedTasks: [taskB.id],
      });
    }, [taskB.id]);
    const dC2 = await assertEquivalent(reader, fC2, { turn: 's11c-host', project: 'P1' }, null, h.models, h.tallies, 'S11c-after-join-host') as AnalysisTurnDetail;
    const xAfter = dC2.records.find(r => r.type === 'run' && r.run.id === runX)!;
    assert.ok(xAfter.type === 'run' && xAfter.run.attribution === 'merged');
  });

  await t.test('S11d: transitive carrier change beyond direct join target invalidates cached messageRow.reply', async st => {
    const h = createHarness(st);
    const conv = h.createConversation();

    // Branch 1: L(K) -> M(J) -> N(X); then X joins O(Y) without touching K or J.
    let runX1 = '';
    h.publish([{ kind: 'conversation', id: conv }], () => {
      runX1 = h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-n1', body: 'N1', state: 'succeeded' }).runId;
      const runJ1 = h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-m1', body: 'M1', state: 'joined', into: runX1 }).runId;
      h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-l1', body: 'L1', state: 'joined', into: runJ1 });
    });
    // Populate cached row for L1 at v1.
    assert.equal(h.records.messageRow('s11d-l1').reply?.id, runX1);

    let runY1 = '';
    h.publish([{ kind: 'conversation', id: conv }], () => {
      runY1 = h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-o1', body: 'O1', state: 'succeeded' }).runId;
      h.updateCoordinatorRun(runX1, cur => ({ ...cur, state: 'joined', into: runY1 }));
    });
    const fresh1 = messageRowOf(h.records, 's11d-l1').reply;
    const cached1 = h.records.messageRow('s11d-l1').reply;
    assert.equal(fresh1?.id, runY1);
    assert.equal(cached1, fresh1, 'S11d(1): cached reply must follow X joining Y');

    // Branch 2: L2(K2) -> M2(J2) -> N2(X2); then X2 fails with supersededBy = X2' without touching K2 or J2.
    let runX2 = '';
    h.publish([{ kind: 'conversation', id: conv }], () => {
      runX2 = h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-n2', body: 'N2', state: 'succeeded' }).runId;
      const runJ2 = h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-m2', body: 'M2', state: 'joined', into: runX2 }).runId;
      h.insertCoordinatorMessage({ conversationId: conv, messageId: 's11d-l2', body: 'L2', state: 'joined', into: runJ2 });
    });
    assert.equal(h.records.messageRow('s11d-l2').reply?.id, runX2);

    let runX2Prime = '';
    h.publish([{ kind: 'conversation', id: conv }], () => {
      runX2Prime = h.insertCoordinatorRun({ conversationId: conv, messageId: 's11d-n2', body: 'N2', state: 'succeeded' }).runId;
      h.updateCoordinatorRun(runX2, cur => ({
        ...cur, state: 'failed', reason: 'exit', exit: { code: 1, signal: null }, supersededBy: runX2Prime,
      }));
    });
    const fresh2 = messageRowOf(h.records, 's11d-l2').reply;
    const cached2 = h.records.messageRow('s11d-l2').reply;
    assert.equal(fresh2?.id, runX2Prime);
    assert.equal(cached2, fresh2, 'S11d(2): cached reply must follow X2 supersededBy X2Prime');
  });

  await t.test('S12: deleting a citing child project flips message visibility without touching row inputs', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const subProj = h.createProject('S12 Child', 'P1');
    const task1 = h.createTask('S12 stayer in P1', 'P1');
    const task2 = h.createTask('S12 task in deleted child project', subProj.id);
    const body = 'S12 P1 shared message';
    const frame1 = h.publish([
      { kind: 'task', id: subProj.id },
      { kind: 'task', id: task1.id },
      { kind: 'task', id: task2.id },
      { kind: 'conversation', id: conv },
    ], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's12-msg', body, linkedTasks: [task1.id, task2.id],
      });
    }, [subProj.id, task1.id, task2.id]);

    const d1 = await assertEquivalent(reader, frame1, { turn: 's12-msg', project: 'P1' }, null, h.models, h.tallies, 'S12-before-delete') as AnalysisTurnDetail;
    assert.equal(d1.text, body);

    const frame2 = h.publish([{ kind: 'task', id: subProj.id }], () => {
      h.db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE external_id=?").run(subProj.id);
    });
    assert.equal(frame2.records.messageRow('s12-msg'), frame1.records.messageRow('s12-msg'),
      's12-msg row must be inherited unchanged when only a citing child project is deleted');

    const d2 = await assertEquivalent(reader, frame2, { turn: 's12-msg', project: 'P1' }, null, h.models, h.tallies, 'S12-after-delete') as AnalysisTurnDetail;
    assert.equal(d2.text, null, 'deleting subProj must hide s12-msg in P1 scope without touching row inputs');
  });

  await t.test('S13: frozen citing tasks stay in message row and thaw via reloadBundleSteps invalidates cleanly', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskIn1 = h.createTask('S13 P1 frozen', 'P1', undefined, 'done');
    const taskIn2 = h.createTask('S13 P1 second', 'P1', undefined, 'done');
    const taskOut = h.createTask('S13 P2 frozen outside', h.proj2.id, undefined, 'done');
    const body = 'S13 frozen visibility text';

    // 1) Freeze taskIn1, then add taskIn2 citation.
    const f1 = h.publish([
      { kind: 'task', id: taskIn1.id },
      { kind: 'task', id: taskIn2.id },
      { kind: 'task', id: taskOut.id },
      { kind: 'conversation', id: conv },
    ], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's13-msg', body, linkedTasks: [taskIn1.id],
      });
    }, [taskIn1.id, taskIn2.id, taskOut.id]);
    withFrozenReads(() => h.records.freezeTask(taskIn1.id));
    await assertEquivalent(reader, f1, { turn: 's13-msg', project: 'P1' }, null, h.models, h.tallies, 'S13-1-frozen-in1');

    const f1b = h.publish([
      { kind: 'task', id: taskIn2.id },
      { kind: 'dialogue', id: JSON.stringify([taskIn2.uuid, 's13-msg']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskIn2.uuid, 's13-msg');
    }, [taskIn2.id]);
    await assertEquivalent(reader, f1b, { turn: 's13-msg', project: 'P1' }, null, h.models, h.tallies, 'S13-1-added-in2');
    assert.ok(f1b.records.messageRow('s13-msg').tasks.includes(taskIn1.id), 'frozen taskIn1 must stay in message row tasks');

    // 2) Outside P2 task cites M and gets frozen -> P1 sees null -> thaw via reloadBundles removing citation -> P1 sees body again.
    const f2a = h.publish([
      { kind: 'task', id: taskOut.id },
      { kind: 'dialogue', id: JSON.stringify([taskOut.uuid, 's13-msg']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskOut.uuid, 's13-msg');
    }, [taskOut.id]);
    withFrozenReads(() => h.records.freezeTask(taskOut.id));
    assert.equal(h.records.isFrozen(taskOut.id), true);
    const d2a = await assertEquivalent(reader, f2a, { turn: 's13-msg', project: 'P1' }, null, h.models, h.tallies, 'S13-2-frozen-out-hidden') as AnalysisTurnDetail;
    assert.equal(d2a.text, null);

    // Thaw via reloadBundleSteps (`reloadBundles`) while deleting the outside citation.
    const f2b = h.publishReload([taskOut.id], () => {
      h.db.prepare('DELETE FROM task_dialogues WHERE task_uuid=? AND request_id=?').run(taskOut.uuid, 's13-msg');
    });
    assert.equal(h.records.isFrozen(taskOut.id), false);
    const d2b = await assertEquivalent(reader, f2b, { turn: 's13-msg', project: 'P1' }, null, h.models, h.tallies, 'S13-2-thawed-unquoted') as AnalysisTurnDetail;
    assert.equal(d2b.text, body);

    // 3) Re-add outside citation -> P1 sees null again.
    const f3 = h.publish([
      { kind: 'task', id: taskOut.id },
      { kind: 'dialogue', id: JSON.stringify([taskOut.uuid, 's13-msg']) },
    ], () => {
      h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(taskOut.uuid, 's13-msg');
    }, [taskOut.id]);
    const d3 = await assertEquivalent(reader, f3, { turn: 's13-msg', project: 'P1' }, null, h.models, h.tallies, 'S13-3-re-quoted') as AnalysisTurnDetail;
    assert.equal(d3.text, null);
  });

  await t.test('S14: late old-version read and generation switch never leak stale message rows into newer version/generation', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);

    const conv = h.createConversation();
    const taskA = h.createTask('S14 task', 'P1');

    // 1) Populate v1 (without reading s14-msg / s14-abort yet), advance to v2 aborting s14-abort and ending s14-msg's Run,
    //    then read v1 first, then read v2.
    let s14Run1 = '';
    const frame1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      s14Run1 = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's14-msg', body: 'S14 v1 body', state: 'running', live: true, linkedTasks: [taskA.id],
      }).runId;
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's14-abort', body: 'S14 v1 abortable', state: 'succeeded', linkedTasks: [taskA.id],
      });
    }, [taskA.id]);
    const s14EndedAt = h.nextAt();
    const frame2 = h.publish([{ kind: 'request', id: 's14-abort' }, { kind: 'run', id: s14Run1 }], () => {
      h.db.prepare("UPDATE requests SET delivery_state='aborted' WHERE id=?").run('s14-abort');
      h.updateCoordinatorRun(s14Run1, cur => ({
        ...cur, state: 'succeeded', ended_at: s14EndedAt, exit: { code: 0, signal: null },
        usage: { includesEarlier: false, conversation: null, run: { input: 1600, output: 200, cacheRead: 0, cacheWrite: 0 } },
      }));
    });

    const reader1 = new AnalysisTurnReader();
    const d1 = await assertEquivalent(reader1, frame1, { turn: 's14-msg' }, null, h.models, h.tallies, 'S14-1-late-v1-msg') as AnalysisTurnDetail;
    assert.equal(d1.records.find(r => r.type === 'run' && r.run.id === s14Run1)?.type === 'run' &&
      (d1.records.find(r => r.type === 'run' && r.run.id === s14Run1) as Extract<AnalysisTurnDetail['records'][number], { type: 'run' }>).run.state, 'running');
    const d1Abort = await assertEquivalent(reader1, frame1, { turn: 's14-abort' }, null, h.models, h.tallies, 'S14-1-late-v1-abort') as AnalysisTurnDetail;
    assert.equal(d1Abort.text, 'S14 v1 abortable');

    const d2 = await assertEquivalent(reader1, frame2, { turn: 's14-msg' }, null, h.models, h.tallies, 'S14-1-v2-msg') as AnalysisTurnDetail;
    assert.equal((d2.records.find(r => r.type === 'run' && r.run.id === s14Run1) as Extract<AnalysisTurnDetail['records'][number], { type: 'run' }>).run.state, 'succeeded');
    const d2Abort = await assertEquivalent(reader1, frame2, { turn: 's14-abort' }, null, h.models, h.tallies, 'S14-1-v2-abort');
    assert.equal(d2Abort, null);

    // 2) Generation switch via `load`: pause gen1 read while gen2 replaces s14-msg with a new body & Run,
    //    complete gen2, resume gen1, then read gen2 again.
    const gen1Paused = deferred();
    const releaseGen1 = deferred();
    const gen1Pv = frame2.records.pv;
    const reader2 = new AnalysisTurnReader({
      onUnitBuild: async (pubPv, tasks) => {
        if (pubPv === gen1Pv && tasks.includes(taskA.id)) {
          gen1Paused.resolve();
          await releaseGen1.promise;
        }
      },
    });
    const gen1Frame = makeFrame(frame2.records, 's14-gen-1');
    const gen1Promise = withFrozenReads(() => reader2.read(gen1Frame, { turn: 's14-msg' }, null, TIME_ZONE, h.models, h.tallies));
    let gen2Frame!: PublishedFrame;
    let gen2First: unknown;
    let gen2RunId = '';
    try {
      await gen1Paused.promise;
      h.db.exec('BEGIN IMMEDIATE');
      try {
        h.db.prepare('DELETE FROM task_dialogues WHERE request_id=?').run('s14-msg');
        h.db.prepare('DELETE FROM runs WHERE request_id=?').run('s14-msg');
        h.db.prepare('DELETE FROM requests WHERE id=?').run('s14-msg');
        gen2RunId = h.insertCoordinatorMessage({
          conversationId: conv, messageId: 's14-msg', body: 'S14 gen2 body', result: 'S14 gen2 reply',
          state: 'succeeded', linkedTasks: [taskA.id],
        }).runId;
        h.db.exec('COMMIT');
      } catch (err) {
        h.db.exec('ROLLBACK');
        throw err;
      }
      gen2Frame = h.reloadGeneration('s14-gen-2');
      gen2First = await withFrozenReads(() => reader2.read(gen2Frame, { turn: 's14-msg' }, null, TIME_ZONE, h.models, h.tallies));
    } finally {
      releaseGen1.resolve();
    }
    const gen1Result = await gen1Promise;
    const [oracleGen1, oracleGen2] = await withFrozenReads(() => Promise.all([
      readFullAnalysisTurns(gen1Frame, { turn: 's14-msg' }, null, TIME_ZONE, h.models, h.tallies),
      readFullAnalysisTurns(gen2Frame, { turn: 's14-msg' }, null, TIME_ZONE, h.models, h.tallies),
    ]));
    assert.equal(JSON.stringify(gen1Result), JSON.stringify(oracleGen1));
    assert.equal(JSON.stringify(gen2First), JSON.stringify(oracleGen2));
    assert.equal((gen2First as AnalysisTurnDetail).text, 'S14 gen2 body');
    assert.ok((gen2First as AnalysisTurnDetail).records.some(r => r.type === 'run' && r.run.id === gen2RunId));

    // Follow-up read in gen2 after gen1 finished must still match gen2 oracle cleanly.
    const gen2Next = makeFrame(h.publish([{ kind: 'task', id: h.independentTask.id }], () => {
      h.insertLog(h.independentTask.id, 'reported', { title: 'S14 gen2 follow-up' });
    }).records, 's14-gen-2');
    const gen2After = await assertEquivalent(reader2, gen2Next, { turn: 's14-msg' }, null, h.models, h.tallies, 'S14-2-gen2-after') as AnalysisTurnDetail;
    assert.equal(gen2After.text, 'S14 gen2 body');
    assert.ok(gen2After.records.some(r => r.type === 'run' && r.run.id === gen2RunId));
  });

  await t.test('S15: two scopes on the same snapshot see independent visibility in both orders', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskP1 = h.createTask('S15 P1 task', 'P1');
    const taskP2 = h.createTask('S15 P2 task', h.proj2.id);
    const body = 'S15 cross-project body';
    const frameA = h.publish([{ kind: 'task', id: taskP1.id }, { kind: 'task', id: taskP2.id }, { kind: 'conversation', id: conv }], () => {
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's15-msg', body, linkedTasks: [taskP1.id, taskP2.id],
      });
    }, [taskP1.id, taskP2.id]);

    // Version A: All -> P1 -> All
    const aAll1 = await assertEquivalent(reader, frameA, { turn: 's15-msg' }, null, h.models, h.tallies, 'S15-A-all1') as AnalysisTurnDetail;
    const aP1 = await assertEquivalent(reader, frameA, { turn: 's15-msg', project: 'P1' }, null, h.models, h.tallies, 'S15-A-p1') as AnalysisTurnDetail;
    const aAll2 = await assertEquivalent(reader, frameA, { turn: 's15-msg' }, null, h.models, h.tallies, 'S15-A-all2') as AnalysisTurnDetail;
    assert.equal(aAll1.text, body);
    assert.equal(aP1.text, null);
    assert.equal(aAll2.text, body);

    // Version B: P1 -> All -> P1
    const frameB = h.publish([{ kind: 'task', id: h.independentTask.id }], () => {
      h.insertLog(h.independentTask.id, 'reported', { title: 'S15 advance' });
    });
    const bP1a = await assertEquivalent(reader, frameB, { turn: 's15-msg', project: 'P1' }, null, h.models, h.tallies, 'S15-B-p1a') as AnalysisTurnDetail;
    const bAll = await assertEquivalent(reader, frameB, { turn: 's15-msg' }, null, h.models, h.tallies, 'S15-B-all') as AnalysisTurnDetail;
    const bP1b = await assertEquivalent(reader, frameB, { turn: 's15-msg', project: 'P1' }, null, h.models, h.tallies, 'S15-B-p1b') as AnalysisTurnDetail;
    assert.equal(bP1a.text, null);
    assert.equal(bAll.text, body);
    assert.equal(bP1b.text, null);
  });

  await t.test('S16: undeclared DB change recovered via options.changes invalidates cached messageRow', async st => {
    const h = createHarness(st);
    st.mock.method(Date, 'now', () => h.fixedNow);
    const reader = new AnalysisTurnReader();

    const conv = h.createConversation();
    const taskA = h.createTask('S16 task', 'P1');
    let coordRunId = '';
    const frame1 = h.publish([{ kind: 'task', id: taskA.id }, { kind: 'conversation', id: conv }], () => {
      coordRunId = h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's16-msg', body: 'S16 original body', state: 'running', live: true, linkedTasks: [taskA.id],
      }).runId;
      h.insertCoordinatorMessage({
        conversationId: conv, messageId: 's16-abort', body: 'S16 abortable body', state: 'succeeded', linkedTasks: [taskA.id],
      });
    }, [taskA.id]);

    // Populate cached rows at v1.
    const d1 = await assertEquivalent(reader, frame1, { turn: 's16-msg' }, null, h.models, h.tallies, 'S16-v1-msg') as AnalysisTurnDetail;
    assert.equal(d1.text, 'S16 original body');
    const d1Abort = await assertEquivalent(reader, frame1, { turn: 's16-abort' }, null, h.models, h.tallies, 'S16-v1-abort') as AnalysisTurnDetail;
    assert.equal(d1Abort.text, 'S16 abortable body');

    // Mutate DB directly WITHOUT declaring ChangeKeys; recover via `options.changes` (`record_changes`).
    const endedAt = h.nextAt();
    const frame2 = h.publishUndeclared(() => {
      h.db.prepare("UPDATE requests SET delivery_state='aborted' WHERE id=?").run('s16-abort');
      const num = runNumber(coordRunId as `R${number}`);
      const row = h.db.prepare('SELECT record FROM runs WHERE id=?').get(num) as { record: string };
      const updated = coordinatorRunRecordSchema.parse({
        ...JSON.parse(row.record),
        state: 'succeeded',
        ended_at: endedAt,
        exit: { code: 0, signal: null },
        usage: { includesEarlier: false, conversation: null, run: { input: 3000, output: 500, cacheRead: 0, cacheWrite: 0 } },
      });
      h.db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(updated), num);
    });

    // Verify both underlying records (`screenMessage`, `coordinatorTrials`, `messageRow`) AND output updated cleanly.
    assert.equal(frame2.records.screenMessage('s16-abort'), undefined);
    assert.equal(frame2.records.messageRow('s16-abort').screen, undefined);
    assert.equal(frame2.records.coordinatorTrials('s16-msg')[0]?.state, 'succeeded');
    assert.equal(frame2.records.messageRow('s16-msg').reply?.state, 'succeeded');
    const d2Abort = await assertEquivalent(reader, frame2, { turn: 's16-abort' }, null, h.models, h.tallies, 'S16-v2-abort');
    assert.equal(d2Abort, null);
    const d2 = await assertEquivalent(reader, frame2, { turn: 's16-msg' }, null, h.models, h.tallies, 'S16-v2-msg') as AnalysisTurnDetail;
    assert.equal(d2.text, 'S16 original body');
    const runEntry = d2.records.find(r => r.type === 'run' && r.run.id === coordRunId)!;
    assert.ok(runEntry.type === 'run' && runEntry.run.state === 'succeeded' && runEntry.run.endedAt === endedAt);
  });
});

test('turnIndex lists task bundle Runs before coordinator Runs within the same turn', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const messageId = 'msg-order';
  const coordRun = coordinatorRecord('R1', {
    requestId: messageId, state: 'succeeded', created_at: at, started_at: at, ended_at: at, exit: { code: 0, signal: null },
  });
  const taskRun = record('R2', {
    task: 'T2', requestId: 'req-task', state: 'succeeded', created_at: at, started_at: at, ended_at: at, exit: { code: 0, signal: null },
  });
  const material = turnMaterial({
    task: { id: 'T2', meta: { log: [] } } as never,
    runs: [taskRun],
    requests: [{
      id: 'req-task',
      taskId: 'T2',
      placementId: 'PL1',
      placementRevision: 1,
      taskHash: '0'.repeat(64),
      waitCycleId: null,
      headRunId: null,
      aboutRunId: null,
      mode: 'new',
      purpose: 'instruction',
      author: { kind: 'main', message: messageId },
      submittedAt: at,
      deliveryState: 'sent',
      runId: 'R2',
    }],
    returns: [],
    dialogues: [],
    answerTexts: {},
  });
  const origin = { id: messageId, at, kind: 'message' as const, text: 'Order check' };
  const gen = turnIndex(
    { requestBodies: () => new Map() },
    { materials: [material], runs: [coordRun] },
    {
      origin: id => id === messageId ? origin : undefined,
      referenced: id => id === messageId,
      visible: () => true,
      replyRun: id => id === messageId ? coordRun : undefined,
    },
  );
  let step = gen.next();
  while (!step.done) step = gen.next();
  const index = step.value;
  assert.deepEqual(index.turns.get(messageId)?.runs.map(item => item.run.id), ['R2', 'R1']);
  assert.deepEqual(index.runs.map(item => item.run.id), ['R2', 'R1']);
});
