import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Problem } from '@alpacawork/core';
import type { AnalysisTurnDetail, AnalysisTurnsInput, AnalysisTurnsList } from '@alpacawork/contract/analysis';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { runNumber, runRecordSchema, type RunRecord } from '@alpacawork/contract/run';
import { openControlDatabase, openReadPointObserver, taskHash, type ChangeKey } from '@alpacawork/db';
import { resultDecisionSchema } from '@alpacawork/raw';
import { storedTaskLogSchema, type TaskActor, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { TALLY_VERSION, type Tally } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { AnalysisTurnReader, readFullAnalysisTurns, type AnalysisTurnReaderHooks } from '@alpacawork/backend/test-dist/analysis/turn-reads.js';
import type { TurnIndex } from '@alpacawork/backend/test-dist/analysis/turns.js';
import { insertDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';
import type { PublishedFrame, RecordsReader } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { DatabaseWorkspaceRecords, emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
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
  let runNumber = Number(db.prepare('SELECT next_number FROM run_sequence').get()!.next_number) + 10;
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

  const createTask = (title: string, projectExternalId: string, parentExternalId?: string, state: 'todo' | 'doing' | 'waiting' | 'done' = 'done') => {
    const num = taskNumber++;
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
    const rNum = ++runNumber;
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
  const insertCoordinatorMessage = (opts: {
    conversationId: string;
    messageId: string;
    body: string;
    result?: string;
    state?: 'succeeded' | 'joined';
    into?: string | null;
    linkedTasks?: readonly string[];
  }) => {
    const createdAt = nextAt();
    const startedAt = nextAt();
    const endedAt = nextAt();
    const rNum = ++runNumber;
    const runId = `R${rNum}`;
    db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES(?,?,'new',?,'instruction','{"kind":"human"}',?,'queued',?)`)
      .run(opts.messageId, opts.conversationId, opts.body, createdAt, ++turnNo);
    const saved = coordinatorRecord(runId, {
      conversationId: opts.conversationId,
      requestId: opts.messageId,
      agent: 'codex',
      cwd: root,
      state: opts.state ?? 'succeeded',
      into: opts.into ?? null,
      created_at: createdAt,
      started_at: startedAt,
      ended_at: endedAt,
      exit: { code: 0, signal: null },
      pids: { manager: 2_200_000_000 + rNum * 2, agent: 2_200_000_001 + rNum * 2 },
      launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'high' }),
      usage: {
        includesEarlier: false,
        conversation: null,
        run: { input: 1_500 + rNum, output: 200, cacheRead: 0, cacheWrite: 0 },
      },
    });
    db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES(?,?,?,?,'present')")
      .run(rNum, JSON.stringify(saved), opts.body, opts.result ?? `Coordinator reply to ${opts.messageId}`);
    for (const taskId of opts.linkedTasks ?? []) {
      db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES(?,?)').run(getTaskUuid(taskId), opts.messageId);
      recordKey({ kind: 'task', id: taskId });
      recordKey({ kind: 'dialogue', id: JSON.stringify([getTaskUuid(taskId), opts.messageId]) });
    }
    recordKey({ kind: 'conversation', id: opts.conversationId });
    recordKey({ kind: 'request', id: opts.messageId });
    recordKey({ kind: 'run', id: runId });
    return { messageId: opts.messageId, runId, createdAt, endedAt };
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
  db.prepare('UPDATE run_sequence SET next_number=?').run(runNumber + 1);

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
    currentFrame: () => makeFrame(records),
    nextAt,
    getTaskUuid,
    createProject,
    createTask,
    insertLog,
    insertTaskRequestAndRun,
    createConversation,
    insertCoordinatorMessage,
    publish,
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

  const resolvedLog: { pv: number; tasks: readonly string[]; index: TurnIndex; reused: boolean }[] = [];
  const reader = new AnalysisTurnReader({
    onClusterResolved: (pubPv, tasks, index, reused) => {
      resolvedLog.push({ pv: pubPv, tasks, index, reused });
    },
  });

  const findCluster = (pubPv: number, taskId: string) =>
    resolvedLog.find(entry => entry.pv === pubPv && entry.tasks.includes(taskId));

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
  // A cites ONLY `host`, B cites ONLY `joined` -> the coordinator join is the sole reason A and B belong to one cluster.
  const convId = h.createConversation();
  const msgTaskA = h.createTask('Coordinator message task A', 'P1');
  const msgTaskB = h.createTask('Coordinator message task B', 'P1');
  const hostMsgId = 'coord-msg-host';
  const joinedMsgId = 'coord-msg-joined';
  let hostRunId = '';
  frame = h.publish([{ kind: 'task', id: msgTaskA.id }, { kind: 'task', id: msgTaskB.id }, { kind: 'conversation', id: convId }], () => {
    const host = h.insertCoordinatorMessage({
      conversationId: convId, messageId: hostMsgId, body: 'Host coordinator message',
      result: 'Host coordinator reply', linkedTasks: [msgTaskA.id],
    });
    hostRunId = host.runId;
    h.insertCoordinatorMessage({
      conversationId: convId, messageId: joinedMsgId, body: 'Joined coordinator message',
      state: 'joined', into: host.runId, linkedTasks: [msgTaskB.id],
    });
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
  const coordClusterBefore = findCluster(frame.records.pv, msgTaskA.id)!;
  assert.ok(coordClusterBefore.tasks.includes(msgTaskB.id), 'tasks linked solely by coordinator join belong to one cluster');
  for (const turnId of [hostMsgId, joinedMsgId]) {
    const d = await assertEquivalent(reader, frame, { turn: turnId, limit: 100 }, null, h.models, h.tallies,
      `7a-join-detail:${turnId}`) as AnalysisTurnDetail;
    const carrierRuns = d.records.filter(r => r.type === 'run' && r.run.id === hostRunId);
    assert.equal(carrierRuns.length, 1, `${turnId}: carrier run ${hostRunId} must appear exactly once`);
    assert.equal(carrierRuns[0]!.type === 'run' && carrierRuns[0]!.run.attribution, 'merged',
      `${turnId}: carrier run ${hostRunId} must be attributed as merged`);
  }

  // Unrelated comment on another task -> coordinator message cluster MUST be reused (verifying `screenMessage` identity stability).
  resolvedLog.length = 0;
  frame = h.publish([{ kind: 'task', id: h.taskP2A.id }], () => {
    h.insertLog(h.taskP2A.id, 'reported', { title: 'Unrelated P2 comment' });
  });
  await verifyAllInputs(reader, frame, commonOpts('7b-coordinator-reuse', deletableTask.id));
  const coordClusterAfter = findCluster(frame.records.pv, msgTaskA.id)!;
  assert.equal(coordClusterAfter.reused, true, 'coordinator cluster should be reused across unrelated write');
  assert.equal(coordClusterAfter.index, coordClusterBefore.index, 'coordinator cluster should reuse exact TurnIndex object');

  // Mutation 8: Multiple distinct paths converging on the same joined carrier.
  // Phase 8a checks convergence via coordinator joins ALONE (before any returns exist between tasks).
  const diamondA = h.createTask('Diamond path A', 'P1');
  const diamondB = h.createTask('Diamond path B', 'P1');
  const diamondJoin = h.createTask('Diamond sink', 'P1');
  const diamondConv = h.createConversation();
  let diamondCarrierRunId = '';
  let diamondReqARunId = '';
  let diamondReqBRunId = '';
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
    h.insertCoordinatorMessage({
      conversationId: diamondConv, messageId: 'diamond-left', body: 'Diamond left branch',
      state: 'joined', into: carrier.runId, linkedTasks: [diamondA.id],
    });
    h.insertCoordinatorMessage({
      conversationId: diamondConv, messageId: 'diamond-right', body: 'Diamond right branch',
      state: 'joined', into: carrier.runId, linkedTasks: [diamondB.id],
    });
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
  const diamondClusterBeforeReturns = findCluster(frame.records.pv, diamondA.id)!;
  assert.ok(diamondClusterBeforeReturns.tasks.includes(diamondB.id) && diamondClusterBeforeReturns.tasks.includes(diamondJoin.id),
    'all three diamond tasks must join solely through the converged coordinator carrier before returns exist');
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
      onClusterBuild: async (pubPv, tasks) => {
        if (pubPv === v1Pv && tasks.includes(alreadyA.id) && tasks.includes(alreadyB.id)) {
          v1Paused.resolve();
          await releaseV1.promise;
        }
      },
      onClusterResolved: (pubPv, tasks, index, reused) => {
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
      onClusterResolved: (pubPv, tasks, index, reused) => {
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
      onClusterBuild: () => {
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
