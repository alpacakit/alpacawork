import assert from 'node:assert/strict';
import { ANALYSIS_COMPARE_BY, analysisCompareChoicesSchema, analysisCompareViewSchema } from '@alpacawork/contract/analysis-compare';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ChangeLog, controlDatabasePath, keepControlChanges, keepControlTables, openServerWriter, ControlStore, prepareControlConnection, touch } from '@alpacawork/db';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { ANALYSIS_ACCEPTANCE_CATEGORIES, ANALYSIS_DIMENSION_AXES, ANALYSIS_LAUNCH_STATES,
  ANALYSIS_REVISION_CATEGORIES, ANALYSIS_TURN_LAUNCH_CLASSES, analysisWaitAges, analysisWaitKinds } from '@alpacawork/contract/analysis-place';
import { commandPath } from '@alpacawork/contract/command-path';
import { mcpReadTool } from '@alpacawork/contract/mcp';
import { analysisTasksCoreViewSchema, analysisTasksCostViewSchema, analysisUsageCostViewSchema, analysisTasksReworkViewSchema, analysisTasksViewSchema, analysisTurnDetailSchema, analysisTurnsListSchema, analysisUnitValuesSchema, analysisUsageViewSchema, analysisUsageBreakdownViewSchema,
  analysisUsageHistoryBreakdownViewSchema, analysisUsageChoicesViewSchema,
  analysisDrilldownViewSchema, analysisTasksCheckViewSchema, analysisTasksProcessViewSchema, analysisTurnsActivityViewSchema,
  analysisTasksWaitingViewSchema, analysisUnitListSchema, analysisUsageDimensionsViewSchema, analysisUsageOperationsViewSchema,
  type AnalysisTasksView, type AnalysisUnitList, type AnalysisUnitValues, type AnalysisUsageView } from '@alpacawork/contract/analysis';
import { projectedIndexSchema } from '@alpacawork/contract/control';
import { ProjectionOwner } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { AnalysisReader, analysisKept } from '@alpacawork/backend/test-dist/analysis/reads.js';
import { openTallyScope } from '@alpacawork/backend/test-dist/analysis/tally-scope.js';
import { setAnalysisSlice, Slices } from '@alpacawork/backend/test-dist/analysis/slices.js';
import { changeTargets } from '@alpacawork/backend/test-dist/analysis/store-inputs.js';
import { RECORD_CHANGES_TABLE_SQL } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { decideTask } from '@alpacawork/backend/test-dist/control/task-decide.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { noOutputs, noProduced } from '@alpacawork/backend/test-dist/runs/step-evidence.js';
import { TALLY_VERSION } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { patchTask } from '../e2e/fixture/task-state.ts';
import './helpers/utc.ts';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { readWorkspaceProjection } from './helpers/workspace-projection.ts';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

const rowId = (n: number) => 'T' + n;
const project = 'P' + 1;
const actor = { kind: 'human' } as const;
const instant = (second: number) => new Date(Date.UTC(2026, 8, 25, 0, 0, second)).toISOString();
const tallySince = instant(0);
/** Independent canonical snapshot for the full-read side of incremental comparisons. */
async function withCanonicalSnapshot<T>(root: string, read: (copy: string) => Promise<T>) {
  const copy = mkdtempSync(join(tmpdir(), 'analysis-reference-'));
  try {
    mkdirSync(join(copy, '.alpacawork'));
    copyFileSync(join(root, 'config.yaml'), join(copy, 'config.yaml'));
    const source = new DatabaseSync(controlDatabasePath(root), { readOnly: true });
    try { await backup(source, controlDatabasePath(copy)); } finally { source.close(); }
    return await read(copy);
  } finally { rmSync(copy, { recursive: true, force: true }); }
}
function withFreshAnalysis<T>(root: string, read: (view: AnalysisReader) => Promise<T>) {
  return withCanonicalSnapshot(root, async copy => {
    const reference = new AnalysisReader(copy, Date.parse(tallySince));
    try { return await read(reference); } finally { reference.close(); }
  });
}
const emptyEvidence = () => ({ outputs: noOutputs(), produced: noProduced(), basis: [] });
const link = 'https://github.com/fictional/app/pull/1';
const deliverableLink = 'https://github.com/fictional/app/pull/2';
const longAnswer = 'Check the synthetic record and '.repeat(12) + 'write the result.\n\nKeep this second paragraph.';

function seedProcessChecks(db: DatabaseSync, task: string) {
  const addDeliverable = db.prepare("INSERT INTO deliverables(task_id,name,note,created_at) VALUES(?,?,'',?)");
  const addVersion = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source) VALUES(?,?,?,?,'person')");
  const draft = Number(addDeliverable.run(task, 'Synthetic draft', instant(10)).lastInsertRowid);
  const evidenceId = Number(addDeliverable.run(task, 'Synthetic evidence', instant(10)).lastInsertRowid);
  const versions: number[] = [];
  for (const second of [11, 12, 19, 33]) {
    versions.push(Number(addVersion.run(draft, versions.length + 1, versions.at(-1) ?? null, instant(second)).lastInsertRowid));
  }
  const evidence = Number(addVersion.run(evidenceId, 1, null, instant(11)).lastInsertRowid);
  const event = db.prepare('INSERT INTO checklist_events(task_id,item,kind,at,run_id,detail) VALUES(?,?,?,?,?,?)');
  const link = db.prepare('INSERT INTO verdict_versions(event_seq,version_id,role) VALUES(?,?,?)');
  const definition = { text: 'Review the draft', pass: 'The synthetic draft is legible.', how: 'self', path: 'Draft',
    source: { kind: 'catalog', check: 'K42', project, revision: 1, catalogRevision: 1 } };
  event.run(task, 1, 'added', instant(10), null, JSON.stringify(definition));
  event.run(task, 2, 'added', instant(34), null, JSON.stringify({ ...definition, text: 'Check after first acceptance' }));
  const verdict = (kind: 'ok' | 'ng', second: number, generation: number, subject?: number, evidenceVersion?: number) => {
    const { lastInsertRowid } = event.run(task, 1, kind, instant(second), 1, JSON.stringify({
      version: 1, generation, receivedVersion: 1, receivedGeneration: generation,
      how: 'self', via: kind, note: `Synthetic ${kind} at ${second}`,
    }));
    if (subject) link.run(lastInsertRowid, subject, 'subject');
    if (evidenceVersion) link.run(lastInsertRowid, evidenceVersion, 'evidence');
  };
  verdict('ng', 13, 0, versions[1], evidence);
  verdict('ok', 14, 0, versions[2]); // A stale verdict must not end the NG.
  verdict('ok', 15, 1, versions[1]);
  verdict('ok', 17, 1, versions[0]); // An older version can never resolve a newer NG.
  verdict('ok', 21, 1, versions[2]);
  verdict('ng', 22, 1);
  verdict('ok', 23, 2, versions[1]);
  verdict('ng', 24, 2, versions[1]);
  verdict('ok', 27, 3, versions[1]);
  verdict('ng', 28, 3, versions[2]);
  verdict('ok', 29, 4, versions[1]);
  verdict('ok', 35, 4, versions[3]);
  return { draft, evidenceId };
}

function setup(root: string, drilldownCases = false, afterAcceptance = false) {
  const db = prepareControlConnection(new DatabaseSync(controlDatabasePath(root), { enableForeignKeyConstraints: true }));
  let checked!: ReturnType<typeof seedProcessChecks>;
  try {
    db.exec('BEGIN');
    const insert = db.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) SELECT ?,?,coalesce(max(ordinal),-1)+1,? FROM task_log WHERE task_id=?");
    for (const n of [2, 3]) {
      const external = rowId(n), row = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(external)!;
      db.prepare("UPDATE tasks SET user_requested=1,base_state='done',lifecycle=? WHERE id=?").run(n === 3 ? 'archived' : 'active', row.id);
      if (n === 2) {
        db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
          VALUES('analysis-released-member',?,'fixture-agent','fixture',0,2,?,?)`).run(external, instant(10), instant(20));
        const milestones = [
          { id: 'analysis-start', kind: 'linked', at: instant(10), actor, fromState: 'todo', toState: 'doing' },
          { id: 'analysis-first-placement', kind: 'placement_changed', at: instant(10), actor, fromState: null, toState: null,
            placementId: 'analysis-released-member', placementRevision: 1, placementEffect: 'member',
            reason: { placed: { code: 'user' } } },
          { id: 'analysis-first-policy', kind: 'body_updated', at: instant(12), actor, fromState: null, toState: null,
            reason: { trigger: { code: 'found', fields: ['policy'] } } },
          { id: 'analysis-question', kind: 'asked', at: instant(15), askedTo: null, decide: [{ title: 'Choose a synthetic option' }],
            actor: { kind: 'placement', placementId: 'fixture-placement-2' }, fromState: null, toState: null,
            title: 'Synthetic question', description: 'A fixture question' },
          { id: 'analysis-answer', kind: 'answered', at: instant(20), questionId: 'analysis-question',
            actor, fromState: null, toState: null },
          { id: 'analysis-second-policy', kind: 'body_updated', at: instant(24), actor, fromState: null, toState: null,
            reason: { trigger: { code: 'found', fields: ['policy'] } } },
          { id: 'analysis-submit', kind: 'reported', at: instant(25), actor, fromState: 'doing', toState: 'waiting' },
        ];
        for (const event of milestones) insert.run(event.id, row.id, JSON.stringify({ title: null, description: null, ...event }), row.id);
        if (drilldownCases) for (const second of [26, 28]) {
          const id = 'analysis-send-back-' + second;
          db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
            SELECT ?,task_id,placement_id,placement_revision,task_hash,mode,body,'review_send_back',author,?,'recorded_unconfirmed'
            FROM requests WHERE id='fixture-request-1'`).run(id, instant(second));
          db.prepare(`INSERT INTO runs(id,record,prompt)
            SELECT n,json_set(record,'$.id','R' || n,'$.requestId',?,'$.created_at',?,'$.started_at',?,'$.ended_at',?),prompt
            FROM runs CROSS JOIN (SELECT max(id)+1 AS n FROM runs) WHERE id=1`)
            .run(id, instant(second), instant(second), instant(second + 1));
          db.prepare(`INSERT INTO task_log(id,task_id,ordinal,request_id)
            SELECT ?,?,max(ordinal)+1,? FROM task_log WHERE task_id=?`).run(id, row.id, id, row.id);
        }
        db.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run('analysis-answer', 'analysis-question');
        db.prepare('INSERT INTO log_texts(log_id,text) VALUES(?,?)').run('analysis-answer', longAnswer);
      }
      const id = 'analysis-accept-' + n;
      const acceptedAt = instant(n === 2 ? 32 : 86_433);
      insert.run(id, row.id, JSON.stringify({ id, kind: 'review_approved', at: acceptedAt, title: null, description: null,
        actor, fromState: 'waiting', toState: 'done' }), row.id);
      db.prepare("UPDATE task_values SET value=? WHERE task_id=? AND field_id='notes'").run(JSON.stringify(link), row.id);
      const deliverableId = Number(db.prepare('INSERT INTO deliverables(task_id,name,note,created_at) VALUES(?,?,?,?)')
        .run(row.id, `Deliverable ${n}`, '', instant(10)).lastInsertRowid);
      const versionId = Number(db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source,run_id) VALUES(?,1,NULL,?,'person',NULL)")
        .run(deliverableId, instant(11)).lastInsertRowid);
      const partId = Number(db.prepare("INSERT INTO deliverable_parts(kind,ref) VALUES('pr',?)")
        .run(deliverableLink).lastInsertRowid);
      db.prepare("INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES(?,'whole','pr',0,?)")
        .run(versionId, partId);
      if (n === 2) checked = seedProcessChecks(db, String(row.id));
    }
    // The first unit waits continuously from review into a child's question; the other starts its own review later.
    const transition = (id: string, at: string, fromState: string, toState: string) =>
      ({ id, at, kind: 'linked', actor, fromState, toState });
    const waitLogs = [
      ['T2', transition('wait-review', '2026-09-27T18:00:00Z', 'done', 'waiting')],
      ['T2', transition('wait-resume', '2026-09-28T15:00:00Z', 'waiting', 'doing')],
      ['T2', transition('wait-end', '2026-09-29T12:00:00Z', 'doing', 'done')],
      ['T3', transition('wait-other-review', '2026-09-28T21:00:00Z', 'done', 'waiting')],
      ['T3', transition('wait-other-end', '2026-09-29T12:00:00Z', 'waiting', 'done')],
      ['T4', { id: 'wait-question', at: '2026-09-28T15:00:00Z', kind: 'asked', title: 'Synthetic follow-up',
        description: 'Choose the default format.', actor: { kind: 'placement', placementId: 'fixture-placement-4' },
        fromState: null, toState: null, askedTo: null,
        decide: [{ decide_question: 'Which receipt format should we use?', decide_kind: 'choose' }] }],
      ['T4', { id: 'wait-withdraw', at: '2026-09-29T12:00:00Z', kind: 'question_withdrawn',
        actor, fromState: null, toState: null, questionId: 'wait-question' }],
    ] as const;
    for (const [task, event] of waitLogs) {
      const row = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task)!;
      insert.run(event.id, row.id, JSON.stringify({ title: null, description: null, ...event }), row.id);
    }
    db.prepare('INSERT INTO task_log_question(log_id,question_log_id) VALUES(?,?)').run('wait-withdraw', 'wait-question');
    if (afterAcceptance) {
      const followed = db.prepare('SELECT id FROM tasks WHERE external_id=?').get('T2')!;
      const followUp = 'analysis-after-acceptance';
      const at = instant(40);
      db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES(?,'T2','fixture-placement-2',1,'synthetic-follow-up','new','Synthetic follow-up request after acceptance',
        'instruction',? ,?,'recorded_unconfirmed')`).run(followUp, JSON.stringify(actor), at);
      db.prepare(`INSERT INTO runs(id,record,prompt)
        SELECT n,json_set(record,'$.id','R' || n,'$.requestId',?,'$.created_at',?,'$.started_at',?,'$.ended_at',?,'$.state','succeeded'),prompt
        FROM runs CROSS JOIN (SELECT max(id)+1 AS n FROM runs) WHERE id=1`).run(followUp, at, at, at);
      db.prepare(`INSERT INTO task_log(id,task_id,ordinal,request_id)
        SELECT ?,?,max(ordinal)+1,? FROM task_log WHERE task_id=?`).run('fixture-request-1', followed.id, 'fixture-request-1', followed.id);
      db.prepare(`INSERT INTO task_log(id,task_id,ordinal,request_id)
        SELECT ?,?,max(ordinal)+1,? FROM task_log WHERE task_id=?`).run(followUp, followed.id, followUp, followed.id);
    }
    const deletedChild = db.prepare("UPDATE tasks SET lifecycle='deleted' WHERE external_id=? RETURNING id").get(rowId(5))!;
    const deletedQuestion = { id: 'deleted-question', kind: 'asked', at: instant(24), askedTo: null,
      decide: [{ title: 'Choose a synthetic option' }], actor: { kind: 'placement', placementId: 'fixture-placement-5' },
      fromState: null, toState: null, title: 'Question from a deleted child', description: 'A synthetic question on the deleted task.' };
    insert.run(deletedQuestion.id, deletedChild.id, JSON.stringify(deletedQuestion), deletedChild.id);
    for (const id of [1, 2, 3, 4]) {
      const record = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=?').get(id)!.record));
      record.pids = { agent: 1000 + id, manager: 2000 + id };
      record.session = { provider: 'fixture', id: 'synthetic-session-' + id };
      if (id === 2) record.agent = 'unknown';
      const models = [{ model: 'example-v1', effort: 'high' }, { effort: 'high' },
        { model: 'example', effort: 'medium' }, { model: 'example' }];
      record.launch = inertFixtureLaunch('codex', models[id - 1]!);
      if (id === 1) record.started_at = instant(-86_400);
      if (id === 2) record.started_at = instant(-1);
      if (id === 4) record.started_at = instant(23);
      record.ended_at = instant(id === 1 ? 21 - 86_400 : id === 4 ? 25 : 20 + id);
      record.usage = { includesEarlier: id === 1, conversation: null, run: { input: 10, output: id, cacheRead: 2, cacheWrite: 3 } };
      db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(record), id);
    }
    db.prepare("UPDATE runs SET record=json_set(record,'$.ended_at',?) WHERE id=6").run(instant(120));
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,reason)
      SELECT 'analysis-named-model',task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,?
      FROM requests WHERE id='fixture-request-1'`).run(JSON.stringify({ placed: { code: 'user' } }));
    if (drilldownCases) {
      const asset = db.prepare("INSERT INTO deliverables(task_id,name,note,created_at) VALUES(?,'Deleted target','',?)")
        .run(deletedChild.id, instant(10)).lastInsertRowid;
      const version = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source) VALUES(?,1,NULL,?,'person')")
        .run(asset, instant(10)).lastInsertRowid;
      const event = db.prepare('INSERT INTO checklist_events(task_id,item,kind,at,detail) VALUES(?,?,?,?,?)');
      for (const id of ['T2', 'T4']) {
        const task = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(id)!.id;
        event.run(task, 3, 'added', instant(10), JSON.stringify({ text: 'Check restored data', pass: 'Valid output', how: 'self',
          path: 'Draft', source: { kind: 'catalog', check: 'K43', project, revision: 1, catalogRevision: 1 } }));
        const verdict = (kind: 'ng' | 'ok', second: number, generation: number) => event.run(task, 3, kind, instant(second), JSON.stringify({
          version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'self', via: kind, note: kind,
        })).lastInsertRowid;
        verdict('ok', 11, 0);
        const ng = verdict('ng', 12, 0);
        verdict('ok', 13, 1);
        if (id === 'T2') db.prepare("INSERT INTO verdict_versions(event_seq,version_id,role) VALUES(?,?,'subject')").run(ng, version);
      }
      const record = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=2').get()!.record));
      record.launch = inertFixtureLaunch('codex', { model: 'fable' });
      record.state = 'failed';
      record.reason = 'exit';
      record.availability = { cause: 'agent_unavailable' };
      db.prepare('UPDATE runs SET record=? WHERE id=2').run(JSON.stringify(record));
    }
    db.exec('COMMIT');
  } finally { db.close(); }

  const folder = runFolder(root, 'R1');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.stdout), JSON.stringify({ type: 'item.started', item: { id: 'example', type: 'command_execution',
    command: 'cat /fictional/skills/example/SKILL.md' } }) + '\n');
  writeFileSync(join(folder, RUN_FILES.tally), JSON.stringify({
    v: TALLY_VERSION - 1, provider: 'fixture', model: null, tools: { command_execution: 1 }, mcp: {}, skills: {},
    subagentTools: 0, state: 'complete',
  }));
  const crossing = runFolder(root, 'R2');
  mkdirSync(crossing, { recursive: true });
  writeFileSync(join(crossing, RUN_FILES.tally), JSON.stringify({
    ...emptyEvidence(), v: TALLY_VERSION, provider: 'fixture', model: null, tools: { crossing: 1 }, mcp: {}, skills: {},
    subagentTools: 0, state: 'complete',
  }));
  if (drilldownCases) writeFileSync(join(crossing, RUN_FILES.stdout), [
    { type: 'thread.started', thread_id: 'synthetic-session-2' }, { type: 'turn.started' },
    { type: 'turn.failed', error: { message: 'Quota exhausted', cause: 'model_limit' } },
  ].map(event => JSON.stringify(event)).join('\n') + '\n');
  const recent = runFolder(root, 'R4');
  mkdirSync(recent, { recursive: true });
  writeFileSync(join(recent, RUN_FILES.stdout), [
    { type: 'item.completed', item: { id: 'config', type: 'agent_configuration', model: 'example-v2' } },
    { type: 'item.started', item: { id: 'recent', type: 'command_execution', command: 'cat /fictional/skills/recent/SKILL.md' } },
  ].map(event => JSON.stringify(event)).join('\n') + '\n');
  const cached = runFolder(root, 'R3');
  mkdirSync(cached, { recursive: true });
  writeFileSync(join(cached, RUN_FILES.tally), JSON.stringify({
    ...emptyEvidence(), v: TALLY_VERSION, provider: 'fixture', model: 'example-v1', tools: { image_view: 2, read: 1 },
    mcp: { 'fixture:notes': 2, 'fixture:search': 1 }, skills: { one: { call: 1, read: 0 }, two: { call: 0, read: 1 } },
    subagentTools: 0, state: 'complete',
  }));
  return checked;
}

test('check and Run drill-downs reconcile visible results with aggregate counts', { timeout: 20_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-drilldown-'));
  const root = join(temp, 'workspace');
  let original: string | undefined, rootCreated = false;
  try {
    original = createOriginal({ ...profiles.small, seed: 'analysis-drilldown' }, join(temp, 'cache')).root;
    copyWorkspace(original, root);
    rootCreated = true;
    setup(root, true);
    const app = await startServer(root, 0);
    try {
      const range = { from: '2026-09-24', to: '2026-09-25', timeZone: 'UTC' };
      const read = async (command: string, params: Record<string, string>) => {
        const url = new URL(commandPath('analysis/' + command), app.url);
        url.search = new URLSearchParams({ ...range, ...params }).toString();
        const response = await fetch(url);
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        return body;
      };
      const drill = { view: 'drilldown', set: 'accepted', source: 'checkNg', check: 'K43', metric: 'regressed' };
      const check = analysisTasksCheckViewSchema.parse(await read('tasks', { view: 'check', check: 'K43' })).check!;
      // Days without the check are an answer, not a fault.
      const without = analysisTasksCheckViewSchema.parse(await read('tasks', { view: 'check', check: 'K43', from: '2026-09-01', to: '2026-09-02' }));
      assert.deepEqual([without.check, without.comparisons.total], [null, 0]);
      assert.deepEqual([check.regressedTasks, check.withSubject, check.withoutSubject], [2, 0, 2]);
      const tasks = analysisDrilldownViewSchema.parse(await read('list', { ...drill, tab: 'tasks' }));
      assert.equal(tasks.total, check.regressedTasks);
      assert.equal(tasks.tab, 'tasks');
      assert.deepEqual(tasks.rows.map(row => row.task), ['T2', 'T4']);
      const subjects = analysisDrilldownViewSchema.parse(await read('list', { ...drill, tab: 'subjects' }));
      assert.equal(subjects.tab, 'subjects');
      assert.equal(subjects.total, check.withSubject);
      assert.equal(subjects.withoutSubject, check.withoutSubject);
      const history = analysisDrilldownViewSchema.parse(await read('list', { ...drill, tab: 'history', subjectMissing: 'true' }));
      assert.equal(history.tab, 'history');
      assert.equal(history.total, subjects.withoutSubject);
      assert.deepEqual(history.rows.map(row => [row.verdict, row.counted, row.hasSubject]), [
        ['ng', true, false], ['ng', true, false],
      ]);
      const earlier = analysisDrilldownViewSchema.parse(await read('list', {
        ...drill, check: 'K42', metric: 'firstNg', tab: 'history', subjectMissing: 'true',
      }));
      assert.equal(earlier.total, 1);

      const sendBacks = { view: 'drilldown', set: 'accepted', source: 'multipleSendBacks', task: 'T4' };
      const sentBack = analysisDrilldownViewSchema.parse(await read('list', { ...sendBacks, tab: 'tasks' }));
      const events = analysisDrilldownViewSchema.parse(await read('list', { ...sendBacks, tab: 'sendBacks' }));
      assert.equal(sentBack.tab, 'tasks');
      assert.equal(events.tab, 'sendBacks');
      assert.deepEqual(sentBack.rows.map(row => [row.task, row.count]), [['T2', 2]]);
      assert.deepEqual(events.rows.map(row => row.task), ['T2', 'T2']);

      const rework = analysisTasksReworkViewSchema.parse(await read('tasks', { view: 'rework' }));
      for (const facet of ['zero', 'one', 'multiple'] as const) {
        const count = rework.sendBacks.frequency[facet].tasks;
        const list = analysisDrilldownViewSchema.parse(await read('list', {
          view: 'drilldown', set: 'accepted', source: 'multipleSendBacks', tab: 'tasks', facet,
        }));
        assert.equal(list.tab, 'tasks');
        assert.equal(list.matches, count, facet);
        assert.equal(list.total, count, facet);
      }

      const dimensions = analysisUsageDimensionsViewSchema.parse(await read('usage', { view: 'dimensions', by: 'model' }));
      const model = dimensions.rows.find(row => row.label === 'claude-fable-5-2')!;
      assert.equal(model.failed, 1);
      const failures = { view: 'drilldown', set: 'used', source: 'runFailures', tab: 'runs', model: model.label };
      const [usage, list] = await Promise.all([
        read('usage', { view: 'operations', model: model.label }).then(data => analysisUsageOperationsViewSchema.parse(data)),
        read('list', failures).then(data => analysisDrilldownViewSchema.parse(data)),
      ]);
      assert.equal(usage.usage.launches, model.launches);
      assert.equal(usage.causes.model_limit, 1);
      assert.equal(list.tab, 'runs');
      assert.equal(list.total, model.failed);
      assert.deepEqual(list.rows.map(row => [row.model, row.cause]), [[model.label, 'model_limit']]);
    } finally { await app.close(); }
  } finally {
    if (rootCreated) removeWorkspace(root);
    if (original) removeWorkspace(original);
    rmSync(temp, { recursive: true, force: true });
  }
});

test('an additional request after acceptance keeps the accepted task out of reworked counts and lists', { timeout: 30_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-after-acceptance-'));
  const root = join(temp, 'workspace');
  let original: string | undefined, rootCreated = false;
  try {
    original = createOriginal({ ...profiles.small, seed: 'analysis-after-acceptance' }, join(temp, 'cache')).root;
    copyWorkspace(original, root);
    rootCreated = true;
    setup(root, false, true);
    const clock = t.mock.method(Date, 'now', () => Date.parse(tallySince));
    try { assert.equal(openTallyScope(root), Date.parse(tallySince)); }
    finally { clock.mock.restore(); }
    const app = await startServer(root, 0);
    try {
      const range = { from: '2026-09-25', to: '2026-09-26', timeZone: 'UTC' };
      const read = async <T>(verb: string, params: Record<string, string>): Promise<T> => {
        const url = new URL(commandPath('analysis/' + verb), app.url);
        url.search = new URLSearchParams(params).toString();
        const response = await fetch(url);
        const data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        return data as T;
      };
      const drill = (source: string, extra: Record<string, string> = {}) =>
        read<unknown>('list', { ...range, view: 'drilldown', set: 'accepted', source, ...extra }).then(data => analysisDrilldownViewSchema.parse(data));
      const [tasks, daily, core] = await Promise.all([
        read<AnalysisTasksView>('tasks', range),
        read<AnalysisTasksView>('tasks', { ...range, bucket: 'day' }),
        read<unknown>('tasks', { ...range, view: 'core' }).then(data => analysisTasksCoreViewSchema.parse(data)),
      ]);
      assert.deepEqual(tasks.counts.value, { passed: 2, reworked: 0, stopped: 0, doneUnaccepted: 0, accepted: 2, finished: 2, share: null });
      assert.equal(tasks.accepted.value.passedNoQuestions, 1);
      const dailyPoints = daily.series!.points.filter(point => point.from >= range.from && point.to <= range.to);
      assert.deepEqual(dailyPoints.map(point => [point.counts.passed, point.counts.reworked]), [[1, 0], [1, 0]]);
      assert.deepEqual(core.counts.value.withoutCorrectionRate, { numerator: 2, denominator: 2, value: 1 });
      assert.deepEqual([core.counts.value.withoutChoiceOrCorrection, core.counts.value.withChoiceWithoutCorrection,
        core.counts.value.corrected, core.counts.value.sentBack], [1, 1, 0, 0]);

      const passed = await read<AnalysisUnitList>('list', { ...range, set: 'passed' });
      assert.equal(passed.total, tasks.counts.value.passed);
      assert.deepEqual(passed.rows.map(row => [row.id, row.outcome]), [['T3', 'passed'], ['T2', 'passed']]);
      const reworked = await read<AnalysisUnitList>('list', { ...range, set: 'reworked' });
      assert.equal(reworked.total, 0);
      const accepted = await read<AnalysisUnitList>('list', { ...range, set: 'accepted' });
      assert.deepEqual(accepted.rows.map(row => [row.id, row.outcome]), [['T3', 'passed'], ['T2', 'passed']]);

      const withoutChoice = await drill('acceptance', { facet: 'withoutChoiceOrCorrection' });
      assert.deepEqual([withoutChoice.tab, withoutChoice.total], ['tasks', 1]);
      assert.deepEqual(withoutChoice.rows.map(row => row.task), ['T3']);
      const withChoice = await drill('acceptance', { facet: 'withChoiceWithoutCorrection' });
      assert.deepEqual([withChoice.total, withChoice.rows.map(row => row.task)], [1, ['T2']]);
      assert.equal((await drill('acceptance', { facet: 'withoutCorrection' })).total, 2);
      assert.equal((await drill('acceptance', { facet: 'corrected' })).total, 0);

      for (const by of ['project', 'model'] as const) {
        const breakdown = await read<unknown>('tasks', { ...range, view: 'breakdown', by })
          .then(data => data as { breakdown: { rows: Array<{ passed: number; accepted: number }> } });
        assert.equal(breakdown.breakdown.rows.reduce((sum, row) => sum + row.passed, 0), tasks.counts.value.passed, by);
        assert.equal(breakdown.breakdown.rows.reduce((sum, row) => sum + row.accepted, 0), 2, by);
      }
      const models = await read<unknown>('usage', { ...range, view: 'dimensions', by: 'model' }).then(data => analysisUsageDimensionsViewSchema.parse(data));
      assert.equal(models.rows.reduce((sum, row) => sum + row.accepted, 0), 2);
      assert.equal(models.rows.reduce((sum, row) => sum + row.withoutCorrection, 0), 2);
      const noRun = models.rows.find(row => row.status === 'noRun')!;
      const axis = await drill('dimensionAcceptance', { by: 'model', key: noRun.key });
      assert.equal(axis.total, noRun.accepted);
      assert.equal((await drill('dimensionAcceptance', { by: 'model', key: noRun.key, facet: 'withoutCorrection' })).total, noRun.withoutCorrection);
    } finally { await app.close(); }
  } finally {
    if (rootCreated) removeWorkspace(root);
    if (original) removeWorkspace(original);
    rmSync(temp, { recursive: true, force: true });
  }
});

test('analysis resolves repeated change owners in one batch and keeps old and new links within the replay range', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`${RECORD_CHANGES_TABLE_SQL};
    CREATE TABLE tasks(id TEXT PRIMARY KEY, external_id TEXT UNIQUE);
    INSERT INTO tasks VALUES ('first','T1'), ('second','T2'), ('removed-link','T3'), ('verdict-task','T4');
    CREATE TABLE task_log(id TEXT PRIMARY KEY, task_id TEXT);
    INSERT INTO task_log VALUES ('kept','first');
    CREATE TABLE checklist_events(seq INTEGER PRIMARY KEY, task_id TEXT);
    INSERT INTO checklist_events VALUES (12,'verdict-task');
    CREATE TABLE run_attempts(attempt_id TEXT PRIMARY KEY, run_no INTEGER);
    INSERT INTO run_attempts VALUES ('attempt',11);
    CREATE TABLE runs(id INTEGER PRIMARY KEY, task_id TEXT);
    INSERT INTO runs VALUES (10,'T5'), (11,'T6'), (12,'T7');
    CREATE TABLE returns(id TEXT PRIMARY KEY, to_task_id TEXT);
    INSERT INTO returns VALUES ('returned','T8');`);
  const mark = db.prepare('INSERT INTO record_changes(tbl,op,old_pk,new_pk,old_link,new_link) VALUES (?,?,?,?,?,?)');
  mark.run('task_log', 'I', null, 'kept', null, 'first');
  for (let index = 0; index < 4096; index++) mark.run('task_log', 'U', 'kept', 'kept', 'first', 'first');
  mark.run('task_dialogues', 'U', '["first","old-message"]', '["second","new-message"]', 'first', 'second');
  mark.run('task_log', 'D', 'removed', null, 'removed-link', null);
  mark.run('runs', 'U', 'R9', 'R9', '["T2",null]', '["T2",null]');
  mark.run('verdict_versions', 'I', null, '[12,3]', null, '12');
  mark.run('run_usage_observations', 'D', 'R10', null, 'R10', null);
  mark.run('run_inputs', 'U', 'input', 'input', 'attempt', 'R12');
  mark.run('return_resolutions', 'D', 'returned', null, 'returned', null);
  const through = Number(mark.run('tasks', 'X', 'T99', 'T99', null, null).lastInsertRowid) - 1;
  const queries = t.mock.method(db, 'prepare');
  const found = await changeTargets(db, 0, through, undefined, false, new Slices());
  assert.ok(queries.mock.callCount() < 10, 'A repeated owner must not cause another SQL lookup');
  assert.deepEqual(found, { tasks: new Set(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']),
    runs: new Set(['R9', 'R10']), messages: new Set(['old-message', 'new-message']) });
  assert.equal(await changeTargets(db, 0, through + 1, undefined, false, new Slices()), null);
  db.exec('DELETE FROM record_changes WHERE seq=1');
  assert.equal(await changeTargets(db, 0, through, undefined, false, new Slices()), null);
  const journal = new ChangeLog();
  journal.append([{ kind: 'activity', id: 'R9' }]);
  assert.deepEqual(await changeTargets(db, 0, through, journal.readSince(0), true, new Slices()),
    { tasks: new Set(), runs: new Set(['R9']), messages: new Set() });
  assert.equal(await changeTargets(db, through + 1, through, journal.readSince(0), true, new Slices()), null);
  journal.appendUnknown();
  assert.equal(await changeTargets(db, through, through, journal.readSince(0), true, new Slices()), null);
});

test('analysis catches up without rebuilding across a server restart and a pruned change log', { timeout: 30_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-restart-'));
  const root = join(temp, 'workspace');
  const original = createOriginal({ ...profiles.small, seed: 'analysis-restart' }, join(temp, 'cache')).root;
  copyWorkspace(original, root);
  t.after(() => {
    removeWorkspace(root);
    removeWorkspace(original);
    rmSync(temp, { recursive: true, force: true });
  });
  setup(root);
  t.mock.method(Date, 'now', () => Date.parse(instant(86_500)));
  const range = 'from=2026-09-25&to=2026-09-26&timeZone=UTC';
  const storePath = join(root, '.alpacawork', 'analysis.sqlite');
  const meta = () => {
    const db = new DatabaseSync(storePath, { readOnly: true });
    try { return db.prepare('SELECT * FROM analysis_meta').get()!; }
    finally { db.close(); }
  };
  const read = async (app: Awaited<ReturnType<typeof startServer>>, path: string, init?: RequestInit) => {
    const res = await fetch(new URL(path, app.url), init);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  };
  const views = async (app: Awaited<ReturnType<typeof startServer>>) => {
    const route = (name: string, query: string) => read(app, commandPath('analysis/' + name) + '?' + range + '&' + query);
    return {
      core: await route('tasks', 'view=core'),
      rework: await route('tasks', 'view=rework'),
      process: await route('tasks', 'view=process'),
      operations: await route('usage', 'view=operations'),
      waiting: await route('tasks', 'view=waiting'),
      dimensions: await route('usage', 'view=dimensions&by=model'),
      cost: await route('tasks', 'view=cost'),
      compared: await Promise.all(ANALYSIS_COMPARE_BY.map(by => route('compare', 'by=' + by))),
      history: await route('usage', 'view=history'),
      list: await route('list', 'set=accepted'),
      task: await read(app, commandPath('analysis/task') + '?task=T2&timeZone=UTC'),
    };
  };
  const edit = (work: (db: DatabaseSync) => void) => {
    const db = new ControlStore(root);
    try { db.write(work); } finally { db.close(); }
  };
  const subject = (db: DatabaseSync) => String(db.prepare("SELECT id FROM tasks WHERE external_id='T2'").get()!.id);
  function check(db: DatabaseSync, item: number, kind: string, at: number, detail: unknown) {
    db.prepare('INSERT INTO checklist_events(task_id,item,kind,at,detail) VALUES(?,?,?,?,?)')
      .run(subject(db), item, kind, instant(at), JSON.stringify(detail));
  }
  const addCheck = { text: 'Check a synthetic change', pass: 'The change works', how: 'self', path: 'Draft',
    source: { kind: 'catalog', check: 'K44', project, revision: 1, catalogRevision: 1 } };
  const verdict = (kind: string, generation: number) => ({
    version: 1, generation, receivedVersion: 1, receivedGeneration: generation, how: 'self', via: kind, note: kind,
  });
  let previous: ReturnType<typeof meta>;
  const app = await startServer(root, 0);
  try {
    const before = await views(app);
    previous = meta();
    edit(db => {
      check(db, 8, 'added', 18, addCheck);
      check(db, 8, 'ng', 19, verdict('ng', 0));
      check(db, 8, 'ok', 26, verdict('ok', 1));
      db.prepare("UPDATE runs SET record=json_set(record,'$.ended_at',NULL,'$.state','running') WHERE id=4").run();
    });
    const live = await views(app);
    const checks = analysisTasksProcessViewSchema.parse(live.process).checks;
    assert.ok(checks.counts.firstNg > 0 && checks.counts.withNote > 0);
    const derived = new DatabaseSync(storePath, { readOnly: true });
    try {
      const { fact } = derived.prepare("SELECT fact FROM analysis_process WHERE id='T2'").get()!;
      assert.doesNotMatch(String(fact), /The synthetic draft is legible|Synthetic ng at|"because":/);
    } finally { derived.close(); }
    assert.notDeepEqual(before.operations, live.operations);
    assert.equal(meta().last_rebuilt_at, previous.last_rebuilt_at);
    previous = meta();
  } finally { await app.close(); }

  edit(db => {
    db.prepare(`UPDATE runs SET record=json_set(record,'$.ended_at',?,'$.state','failed','$.reason','timeout') WHERE id=4`).run(instant(24));
  });
  const resumed = await startServer(root, 0);
  try {
    const operations = await read(resumed, commandPath('analysis/usage') + '?' + range + '&view=operations');
    assert.equal(operations.causes.timeout, 1);
    const replayed = meta();
    assert.equal(replayed.record_schema_cookie, previous.record_schema_cookie);
    assert.equal(replayed.last_rebuilt_at, previous.last_rebuilt_at);
    assert.ok(Number(replayed.last_record_seq) > Number(previous.last_record_seq));
    previous = replayed;
  } finally { await resumed.close(); }

  edit(db => {
    check(db, 9, 'added', 96, { ...addCheck, text: 'Check the next version' });
    check(db, 8, 'ng', 97, verdict('ng', 1));
    const delivery = db.prepare("INSERT INTO deliverables(task_id,name,note,created_at) VALUES(?,'New draft','',?)")
      .run(subject(db), instant(10)).lastInsertRowid;
    const version = db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source) VALUES(?,?,?,?, 'person')");
    const original = version.run(delivery, 1, null, instant(11)).lastInsertRowid;
    version.run(delivery, 2, original, instant(98));
    db.prepare("UPDATE deliverables SET dropped_at=?,drop_reason='Synthetic removal' WHERE task_id=? AND name='Synthetic evidence'")
      .run(instant(99), subject(db));
    db.prepare(`UPDATE runs SET record=json_set(record,'$.ended_at',?,'$.state','failed','$.reason','timeout') WHERE id=4`).run(instant(25));
    db.prepare("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id='T2') WHERE external_id='T6'").run();
    db.prepare("UPDATE tasks SET lifecycle='deleted' WHERE external_id='T3'").run();
    // The publisher is allowed to prune this log. Catch-up must compare the source watermarks in that case.
    db.exec('DELETE FROM record_changes');
  });
  const restarted = await startServer(root, 0);
  try {
    const delta = await views(restarted);
    assert.equal(delta.list.total, 1);
    assert.equal(delta.process.checks.addedAfterAcceptance, 2);
    assert.equal(delta.process.checks.verdictsAfterAcceptance, 2);
    assert.equal(delta.process.deliverables.versionsAfterAcceptance, 2);
    assert.equal(delta.operations.causes.timeout, 1);
    const caughtUp = meta();
    assert.equal(caughtUp.last_rebuilt_at, previous.last_rebuilt_at, JSON.stringify({ previous, caughtUp }));
    assert.equal(caughtUp.record_schema_cookie, previous.record_schema_cookie);
    const { restoreId } = await read(restarted, '/api/runtime/recovery');
    const rebuilt = await read(restarted, commandPath('analysis/rebuild'), { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Alpacawork-Restore-Id': restoreId,
        'Sec-Fetch-Site': 'same-origin', Origin: new URL(restarted.url).origin }, body: '{}' });
    assert.equal(meta().last_rebuilt_at, rebuilt.rebuiltAt);
    assert.notEqual(rebuilt.rebuiltAt, previous.last_rebuilt_at);
    assert.deepEqual(await views(restarted), delta);
    await withCanonicalSnapshot(root, async copy => {
      copyFileSync(join(root, '.alpacawork', 'analysis-tally-since'), join(copy, '.alpacawork', 'analysis-tally-since'));
      const fresh = await startServer(copy, 0);
      try { assert.deepEqual(await views(fresh), delta); }
      finally { await fresh.close(); }
    });
    const previousFormat = new DatabaseSync(storePath);
    try {
      previousFormat.exec(`UPDATE analysis_meta SET schema_version=2;
        UPDATE analysis_process SET fact='{"obsolete":true}'`);
    } finally { previousFormat.close(); }
    assert.deepEqual(await views(restarted), delta);
    assert.equal(meta().schema_version, 3);
    writeFileSync(storePath, 'Invalid synthetic analysis database');
    assert.deepEqual(await views(restarted), delta);
    assert.notEqual(meta().last_rebuilt_at, rebuilt.rebuiltAt);
  } finally { await restarted.close(); }

  // A fault after opening a rebuild must leave the last good database in place.
  const good = readFileSync(storePath);
  edit(db => {
    db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry)
      SELECT 'invalid-synthetic-log',?,max(ordinal)+1,'{"id":"invalid-synthetic-log","kind":"invalid"}'
      FROM task_log WHERE task_id=?`).run(subject(db), subject(db));
  });
  const reader = new AnalysisReader(root, Date.now());
  try {
    await assert.rejects(reader.rebuild(), /Could not rebuild analysis/);
    assert.deepEqual(readFileSync(storePath), good);
  } finally { reader.close(); }
});

test('analysis commands share selection, contribution and tally rules over a small synthetic workspace', { timeout: 30_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'analysis-command-'));
  const root = join(temp, 'workspace');
  let original: string | undefined, rootCreated = false;
  try {
    original = createOriginal({ ...profiles.small, seed: 'analysis-command' }, join(temp, 'cache')).root;
    copyWorkspace(original, root);
    rootCreated = true;
    const checked = setup(root);
    const clock = t.mock.method(Date, 'now', () => Date.parse(tallySince));
    try { assert.equal(openTallyScope(root), Date.parse(tallySince)); }
    finally { clock.mock.restore(); }
    const app = await startServer(root, 0, { mcp: true });
    try {
      const { ALPACAWORK_RUN: _run, ALPACAWORK_RUN_TOKEN: _token, ...env } = process.env;
      const read = async <T>(verb: string, params: Record<string, string>): Promise<T> => {
        const url = new URL(commandPath('analysis/' + verb), app.url);
        url.search = new URLSearchParams(params).toString();
        const response = await fetch(url);
        const data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        return data as T;
      };
      const base = { period: 'all', timeZone: 'UTC' }, trend = { ...base, bucket: 'week' };
      const tasks = await read<AnalysisTasksView>('tasks', { ...trend, by: 'project' });
      assert.deepEqual(tasks.counts.value, { passed: 2, reworked: 0, stopped: 0, doneUnaccepted: 0, accepted: 2, finished: 2, share: null });
      assert.equal(tasks.accepted.value.deliverablePrs, 1);
      assert.equal(tasks.accepted.value.questions, 1);
      assert.equal(tasks.accepted.value.submits, 1);
      const { submits, questions, time } = tasks.accepted.value;
      for (const [value, expected] of Object.entries({ submits, questions, you: time.review + time.answer, ai: time.ai, other: time.other })) {
        const result = await read<AnalysisUnitList>('list', { ...base, set: 'accepted', value });
        assert.equal(result.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), expected, value);
      }
      const acceptanceRange = { from: '2026-09-25', to: '2026-09-26', timeZone: 'UTC', bucket: 'day' };
      const daily = await read<AnalysisTasksView>('tasks', acceptanceRange);
      const points = daily.series!.points.filter(point => point.from >= acceptanceRange.from && point.to <= acceptanceRange.to);
      assert.deepEqual(points.map(point => point.counts.accepted), [1, 1]);
      assert.deepEqual(daily.judgments.value, { answers: 1, accepts: 2, sendBacks: 0, stops: 0 });
      assert.deepEqual(points.map(point => point.judgments), [
        { answers: 1, accepts: 1, sendBacks: 0, stops: 0 }, { answers: 0, accepts: 1, sendBacks: 0, stops: 0 },
      ]);
      await t.test('core and rework projections use the same acceptance cohort and six preceding calendar days', async () => {
        const selection = { from: '2026-09-26', to: '2026-10-02', timeZone: 'UTC' };
        const core = analysisTasksCoreViewSchema.parse(await read('tasks', { ...selection, view: 'core' }));
        const legacy = daily.series!.points.find(point => point.from === selection.from)!.accepted;
        assert.equal(core.counts.value.accepted, 1);
        assert.equal(core.counts.value.time.aiMs.total, legacy.time.ai);
        assert.deepEqual([core.counts.value.tokens.first.total, core.counts.value.tokens.later.total],
          [legacy.rounds.first.tokens, legacy.rounds.later.tokens]);
        assert.deepEqual(core.daily.map(({ accepted, rolling7 }) => [accepted, rolling7.withoutChoiceOrCorrection.denominator]),
          [[1, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 1]]);
        assert.equal(core.daily[0]!.rolling7.withoutChoiceOrCorrection.value, 0.5);
        const full = analysisTasksCoreViewSchema.parse(await read('tasks', { from: acceptanceRange.from, to: acceptanceRange.to, timeZone: acceptanceRange.timeZone, view: 'core' }));
        assert.equal(core.daily[0]!.rolling7.thisTaskWaitMsPerTask.value, full.counts.value.time.thisTaskWaitMs.perTask);
        assert.deepEqual(core.activeWork, daily.activeWork);
        assert.equal(core.daily[6]!.rolling7.withoutChoiceOrCorrection.value, 1);
        // The one accepted the day before the period.
        assert.equal(core.weekBefore.withoutChoiceOrCorrection.denominator, 1);
        const rework = analysisTasksReworkViewSchema.parse(await read('tasks', { ...selection, view: 'rework' }));
        assert.equal(rework.sendBacks.accepted, core.counts.value.accepted);
        assert.equal(rework.questions.closed, 0);
        assert.deepEqual(rework.daily.map(({ accepted }) => accepted), core.daily.map(({ accepted }) => accepted));
      });
      // A Run is named by the model its log reports once that log is read, so its row's key stands only from then on.
      const readSkills = () => read<AnalysisUsageView>('usage', { ...trend, by: 'skill' });
      while ((await readSkills()).breakdown?.counted?.value.launches !== 2) await new Promise(resolve => setTimeout(resolve, 25));
      await t.test('overview charts and their lists use the same cohorts and contributions', async () => {
        const range = { from: '2026-09-25', to: '2026-09-26', timeZone: 'UTC' };
        const readDrill = async (source: string, params: Record<string, string> = {}, set = 'accepted') =>
          analysisDrilldownViewSchema.parse(await read('list', { ...range, view: 'drilldown', set, source, ...params }));
        const [core, rework, process, operations, activity, waiting] = await Promise.all([
          read('tasks', { ...range, view: 'core' }).then(data => analysisTasksCoreViewSchema.parse(data)),
          read('tasks', { ...range, view: 'rework' }).then(data => analysisTasksReworkViewSchema.parse(data)),
          read('tasks', { ...range, view: 'process' }).then(data => analysisTasksProcessViewSchema.parse(data)),
          read('usage', { ...range, view: 'operations' }).then(data => analysisUsageOperationsViewSchema.parse(data)),
          read('turns', { ...range, view: 'activity' }).then(data => analysisTurnsActivityViewSchema.parse(data)),
          read('tasks', { ...range, view: 'waiting' }).then(data => analysisTasksWaitingViewSchema.parse(data)),
        ]);
        const matchTasks = async (source: string, filters: Record<string, string>, count: number) => {
          const result = await readDrill(source, filters);
          assert.equal(result.tab, 'tasks');
          assert.equal(result.matches, count, JSON.stringify({ source, ...filters }));
          return result.rows;
        };
        const { value } = core.counts;
        for (const facet of [...ANALYSIS_ACCEPTANCE_CATEGORIES, 'withoutQuestionsOneSubmission'] as const)
          await matchTasks('acceptance', { facet }, value[facet]);
        const list = async (params: Record<string, string>) => analysisUnitListSchema.parse(await read('list', { ...range, ...params }));
        assert.equal((await list({ set: 'stopped' })).total, value.stopped);
        const accepted = await list({ set: 'accepted' }), one = accepted.rows[0]!;
        const found = await readDrill('acceptance', { order: 'cost', text: one.id.toLowerCase() });
        assert.ok(found.tab === 'tasks');
        const named = found.rows.find(row => row.task === one.id)!;
        assert.deepEqual([named.finishedAt, named.cost], [one.finishedAt, one.cost]);
        assert.ok(found.rows.every(row => `${row.task} ${row.title}`.toLowerCase().includes(one.id.toLowerCase())));
        assert.equal((await list({ set: 'accepted', text: 'no task has these words' })).total, 0);
        await matchTasks('acceptance', { facet: 'withoutCorrection' }, value.withoutCorrectionRate.numerator);
        for (const [facet, total] of Object.entries({ tokens: value.tokens.total.total,
          firstTokens: value.tokens.first.total, laterTokens: value.tokens.later.total,
          aiMs: value.time.aiMs.total, thisTaskWaitMs: value.time.thisTaskWaitMs.total })) {
          const rows = await matchTasks('acceptance', { facet }, value.accepted);
          assert.equal(rows.reduce((sum, row) => sum + (row.tokens ?? row.runMs ?? 0), 0), total, facet);
        }
        for (const [facet, count] of Object.entries({
          normal: rework.questions.normal, corrected: rework.questions.corrected.questions,
          replaced: rework.questions.replaced.questions, withdrawn: rework.questions.withdrawn, open: rework.questions.open,
          answered: rework.questions.response.count,
        })) await matchTasks('questions', { facet }, count);
        for (const [facet, count] of Object.entries({
          matched: rework.recommendations.identified.numerator, identified: rework.recommendations.identified.denominator,
          unidentified: rework.recommendations.unidentified, all: rework.recommendations.all.denominator,
        })) await matchTasks('recommendations', { facet }, count);
        for (const decisionBy of ['user', 'ai'] as const) {
          const decisions = decisionBy === 'user' ? rework.decisions.user : process.aiDecisions;
          for (const [key, rows] of [['decisionCode', decisions.taken], ['decisionCause', decisions.causes], ['decisionAspect', decisions.aspects]] as const)
            for (const { kind, count } of rows) await matchTasks('decisions', { decisionBy, [key]: kind }, count);
        }

        for (const facet of ANALYSIS_REVISION_CATEGORIES) {
          const list = await readDrill('multipleRevisions', { facet, tab: 'deliverables' });
          assert.equal(list.total, process.deliverables[facet], facet);
        }
        for (const facet of ANALYSIS_TURN_LAUNCH_CLASSES) {
          const list = await readDrill('turnActivity', { facet, tab: 'turns' }, 'used');
          assert.equal(list.total, activity[facet], facet);
        }
        for (const facet of ANALYSIS_LAUNCH_STATES) {
          const list = await readDrill('launches', { facet, tab: 'launches' }, 'used');
          assert.equal(list.total, operations.usage[facet], facet);
        }
        const unrecordedEffort = await readDrill('launches', { tab: 'launches', effortMissing: 'true' }, 'used');
        const missing = analysisUsageOperationsViewSchema.parse(await read('usage', { ...range, view: 'operations', effortMissing: 'true' }));
        assert.equal(unrecordedEffort.total, missing.usage.launches);
        for (const [cause, count] of Object.entries(operations.causes)) {
          const list = await readDrill('runFailures', { cause, tab: 'runs' }, 'used');
          assert.equal(list.total, count, cause);
        }
        for (const by of ANALYSIS_DIMENSION_AXES) {
          const dimension = analysisUsageDimensionsViewSchema.parse(await read('usage', { ...range, view: 'dimensions', by }));
          const row = dimension.rows[0];
          if (!row) continue;
          const { key } = row;
          const expected = { key: row.key, label: row.label, ...(row.status === undefined ? {} : { status: row.status }) };
          await matchTasks('dimensionAcceptance', { by, key }, row.accepted);
          assert.deepEqual(analysisDrilldownViewSchema.parse(await read('list', {
            ...range, view: 'drilldown', set: 'accepted', source: 'dimensionAcceptance', by, key,
          })).dimension, expected);
          await matchTasks('dimensionAcceptance', { by, key, facet: 'withoutCorrection' }, row.withoutCorrection);
          const launches = await readDrill('launches', { by, key, tab: 'launches' }, 'used');
          const failed = await readDrill('runFailures', { by, key, tab: 'runs' }, 'used');
          const measured = await readDrill('launches', { by, key, tab: 'launches', facet: 'measured' }, 'used');
          assert.deepEqual([launches.total, failed.total, measured.total], [row.launches, row.failed, row.measured], by);
          assert.deepEqual([launches.dimension, failed.dimension, measured.dimension], [expected, expected, expected], by);
          if (by === 'model') {
            const empty = analysisDrilldownViewSchema.parse(await read('list', {
              ...range, view: 'drilldown', set: 'accepted', source: 'dimensionAcceptance', by, key, task: 'T99999',
            }));
            assert.equal(empty.total, 0);
            assert.deepEqual(empty.dimension, expected);
            const emptyLaunches = analysisDrilldownViewSchema.parse(await read('list', {
              ...range, view: 'drilldown', set: 'used', source: 'launches', tab: 'launches', by, key, task: 'T99999',
            }));
            assert.equal(emptyLaunches.total, 0);
            assert.deepEqual(emptyLaunches.dimension, expected);
          }
        }
        for (const value of [...analysisWaitKinds, ...analysisWaitAges]) {
          const count = value === 'review' || value === 'answer' ? waiting.waitingForUser[value] : waiting.waitAges[value];
          const list = await read<AnalysisUnitList>('list', { period: 'today', timeZone: 'UTC', set: 'waitingForUser', value });
          assert.equal(list.total, count, value);
        }
      });
      await t.test('process projections agree with their on-demand details at first acceptance', async () => {
        const selection = { from: '2026-09-25', to: '2026-09-25', timeZone: 'UTC' };
        const process = analysisTasksProcessViewSchema.parse(await read('tasks', { ...selection, view: 'process' }));
        assert.equal(process.checks.counts.active, 1);
        assert.equal(process.checks.addedAfterAcceptance, 1);
        assert.equal(process.checks.verdictsAfterAcceptance, 1);
        const rework = analysisTasksReworkViewSchema.parse(await read('tasks', { ...selection, view: 'rework' }));
        assert.equal('ai' in rework.decisions, false);
        const { judged, firstNg, regressed, regressedTasks, repeated, ng, verdicts, withSubject, withoutSubject } = process.checks.counts;
        assert.deepEqual({ judged, firstNg, regressed, regressedTasks, repeated, ng, verdicts, withSubject, withoutSubject },
          { judged: 1, firstNg: 1, regressed: 1, regressedTasks: 1, repeated: 1, ng: 4, verdicts: 10, withSubject: 3, withoutSubject: 1 });
        assert.equal(process.deliverables.revisedMultiple, 1);
        assert.equal(process.deliverables.versionsAfterAcceptance, 1);
        const detail = analysisTasksCheckViewSchema.parse(await read('tasks', { ...selection, view: 'check', check: 'K42' }));
        assert.equal(detail.check!.verdicts, verdicts);
        assert.equal(detail.followUp.parallelWorkIncluded, true);
        const drill = { ...selection, set: 'accepted', view: 'drilldown', source: 'checkNg', check: 'K42' };
        const comparison = analysisDrilldownViewSchema.parse(await read('list', { ...drill, tab: 'subjects' }));
        assert.equal(comparison.tab, 'subjects');
        if (comparison.tab !== 'subjects') return assert.fail('Expected subject versions');
        const refs = comparison.rows.map(row => [row.subject[0]?.status, row.subject[0]?.after, row.evidence]);
        const draft = `D${checked.draft}`;
        assert.deepEqual(refs, [['noMatchingOk', null, []], ['sameVersionOk', `${draft}@2`, []],
          ['revisedOk', `${draft}@3`, [`D${checked.evidenceId}@1`]]]);
        assert.deepEqual(detail.comparisons.rows.map(row => row.event).sort(), comparison.rows.map(row => row.event).sort());
        assert.equal(comparison.withoutSubject, 1);
        assert.deepEqual(comparison.outcomes, { revisedOk: 1, sameVersionOk: 1, noMatchingOk: 1 });
        assert.equal(comparison.deliverables, 1);
        assert.equal(comparison.withEvidence, 1);
        const history = analysisDrilldownViewSchema.parse(await read('list', { ...drill, tab: 'history' }));
        if (history.tab !== 'history') return assert.fail('Expected judgment history');
        assert.equal(history.rows.length, 11);
        assert.equal(history.rows[1]!.counted, false);
        const missing = history.rows.find(row => row.note === 'Synthetic ng at 22');
        assert.deepEqual([missing?.hasSubject, missing?.run], [false, 'R1']);
      });
      await t.test('operations, turns, and dimensions return their own projections', async () => {
        const ops = analysisUsageOperationsViewSchema.parse(await read('usage', { ...base, view: 'operations' }));
        assert.equal(ops.usage.launches, ops.usage.measured + ops.usage.tokensUnknown + ops.usage.live);
        const stopped = await read<AnalysisUnitList>('list', { ...base, set: 'used', value: 'wastedStopped' });
        assert.equal(ops.wasted.stoppedTasks, stopped.total);
        assert.equal(ops.wasted.stopped, stopped.rows.reduce((sum, row) => sum + (row.value ?? 0), 0));
        const activity = analysisTurnsActivityViewSchema.parse(await read('turns', { ...base, view: 'activity' }));
        assert.equal(activity.turns, activity.noRun + activity.oneRun + activity.multipleRuns);
        const legacyTurns = analysisTurnsListSchema.parse(await read('turns', base));
        assert.equal(activity.oneRun, legacyTurns.counts.oneRun);
        const dimension = analysisUsageDimensionsViewSchema.parse(await read('usage', { ...base, view: 'dimensions', by: 'model' }));
        assert.equal(dimension.rows.reduce((sum, row) => sum + row.launches, 0), ops.usage.launches);
        assert.equal(dimension.rows.reduce((sum, row) => sum + row.accepted, 0), tasks.counts.value.accepted);
      });
      const judgments = await read<AnalysisUnitList>('list', { ...base, set: 'judged' });
      assert.deepEqual(judgments.rows.map(({ id, value }) => [id, value]), [['T2', 2], ['T3', 1]]);
      const localDay = { from: '2026-09-24', to: '2026-09-24', timeZone: 'America/New_York' };
      const answers = await read<AnalysisUnitList>('list', { ...localDay, set: 'judged', value: 'answers' });
      assert.deepEqual(answers.rows.map(({ id, value }) => [id, value]), [['T2', 1]]);
      const accepted = points.map(point => point.accepted);
      for (const key of ['submits', 'questions'] as const)
        assert.equal(accepted.reduce((sum, point) => sum + point[key], 0), daily.accepted.value[key]);
      for (const key of ['review', 'answer', 'ai', 'other'] as const)
        assert.equal(accepted.reduce((sum, point) => sum + point.time[key], 0), daily.accepted.value.time[key]);
      await t.test('deliverable PR lists add up to the period total and each trend bucket', async () => {
        assert.deepEqual(accepted.map(point => point.deliverablePrs), [1, 0]);
        const prList = ({ from, to }: { from: string; to: string }) => read<AnalysisUnitList>('list', {
          from, to, timeZone: acceptanceRange.timeZone, set: 'accepted', value: 'deliverablePrs',
        });
        const total = (list: AnalysisUnitList) => list.rows.reduce((sum, row) => sum + row.value!, 0);
        assert.equal(total(await prList(acceptanceRange)), daily.accepted.value.deliverablePrs);
        for (const [index, point] of points.entries()) {
          const list = await prList(point);
          assert.equal(total(list), point.accepted.deliverablePrs, point.from);
          assert.deepEqual(list.rows.map(row => [row.id, row.value]), index === 0 ? [[rowId(2), 1]] : []);
        }
        const laterRange = { ...acceptanceRange, from: acceptanceRange.to };
        const later = await read<AnalysisTasksView>('tasks', laterRange);
        assert.equal(later.accepted.value.deliverablePrs, 0);
        assert.equal(later.accepted.previous?.deliverablePrs, 1);
        assert.equal(later.ever?.accepted.deliverablePrs, 1);
        const detail = await read<AnalysisUnitValues>('task', { task: rowId(3), timeZone: 'UTC' });
        assert.deepEqual(detail.deliverablePrs, [deliverableLink]);
      });
      const lead = await read<AnalysisUnitList>('list', { from: acceptanceRange.from, to: acceptanceRange.to,
        timeZone: 'UTC', set: 'accepted', value: 'lead' });
      const medians = accepted.map(point => point.leadMedianMs);
      assert.deepEqual(medians, [rowId(2), rowId(3)].map(id => lead.rows.find(row => row.id === id)!.value));
      assert.equal(daily.accepted.value.leadMedianMs, (medians[0]! + medians[1]!) / 2);
      assert.deepEqual(daily.series!.points.find(point => point.from === '2026-09-24')?.accepted,
        { leadMedianMs: null, submits: 0, questions: 0, deliverablePrs: 0, time: { review: 0, answer: 0, ai: 0, other: 0 },
          waits: { away: 0, otherTasks: 0, thisTask: 0 }, answerItems: { total: 0, choice: 0, recommended: 0, recommendable: 0, other: 0, stop: 0, unmatched: 0 }, decisions: { total: 0, unclassifiedInstructions: 0, taken: [], causes: [], aspects: [], by: { user: { taken: [], causes: [], aspects: [] }, ai: { taken: [], causes: [], aspects: [] } } }, questionsReplaced: 0, noQuestions: 0, passedNoQuestions: 0,
          rounds: { first: { ms: 0, tokens: 0 }, later: { ms: 0, tokens: 0 } } });
      assert.equal(tasks.grass!.finished.reduce((a, b) => a + b, 0), 2);
      for (const set of ['passed', 'reworked', 'stopped', 'doneUnaccepted', 'accepted', 'finished'] as const)
        assert.equal((await read<AnalysisUnitList>('list', { ...base, set })).total, tasks.counts.value[set]);
      assert.equal((await read<AnalysisUnitList>('list', { ...base, set: 'unfinished' })).total, tasks.unfinished.tasks);
      const projectRows = await read<AnalysisUnitList>('list', { ...base, set: 'passed', by: 'project', key: project, limit: '1' });
      assert.equal(projectRows.total, 2);
      assert.ok(projectRows.cursor);
      const projectPage = await read<AnalysisUnitList>('list', { ...base, set: 'passed', by: 'project', key: project, cursor: projectRows.cursor!, limit: '1' });
      assert.notEqual(projectPage.rows[0]!.id, projectRows.rows[0]!.id);
      const deliverableLinks = await read<AnalysisUnitList>('list', { ...base, set: 'accepted', value: 'deliverablePrs' });
      assert.deepEqual(deliverableLinks.rows.map(r => [r.id, r.value]), [[rowId(2), 1]]);
      const detail = await read<AnalysisUnitValues>('task', { task: rowId(4), timeZone: 'UTC' });
      assert.equal(detail.unit.id, rowId(2));
      assert.equal(detail.unit.asked, rowId(4));
      assert.deepEqual(detail.deliverablePrs, [deliverableLink]);
      assert.equal(detail.questions, 1);
      assert.equal(detail.answers, 1);
      assert.equal(detail.time.ai, 10_000);
      assert.equal(detail.workers, 1);
      assert.ok(detail.children > 0);
      await t.test('the finished row and analysis detail include a deleted child’s elapsed time and tokens', async () => {
        const row = await readWorkspaceProjection(root, projection =>
          projection.finished(null, project).rows.find(candidate => candidate.id === detail.unit.id));
        assert.ok(row?.usage?.tokens && row.usageBelow);
        const { usage: own, usageBelow: below } = row;
        assert.equal(detail.usage.launches, 3);
        assert.equal(detail.usage.runMs, 46_000);
        assert.equal(detail.usage.tokens.output, 8);
        assert.deepEqual({
          launches: own.runs + below.runs,
          runMs: own.runMs + below.runMs,
          output: own.tokens!.output + (below.tokens?.output ?? 0),
          input: own.tokens!.input + (below.tokens?.input ?? 0),
          cache: own.tokens!.cacheRead + own.tokens!.cacheWrite + (below.tokens?.cacheRead ?? 0) + (below.tokens?.cacheWrite ?? 0),
          tokensUnknown: own.tokensUnknown + below.tokensUnknown,
        }, { launches: detail.usage.launches, runMs: detail.usage.runMs, ...detail.usage.tokens,
          tokensUnknown: detail.usage.tokensUnknown });
      });

      const custom = { from: '2026-08-25', to: '2026-09-24', timeZone: 'UTC', bucket: 'month' };
      const [customTasks, customUsage] = await Promise.all([
        read<AnalysisTasksView>('tasks', custom), read<AnalysisUsageView>('usage', { ...custom, view: 'history' }),
      ]);
      assert.deepEqual(customTasks.head.period, { from: custom.from, to: custom.to });
      assert.deepEqual(customUsage.head, customTasks.head);
      assert.equal(customTasks.counts.value.finished, 0);
      assert.equal(customUsage.counts.value.launches, 2);

      const usage = await read<AnalysisUsageView>('usage', { ...trend, by: 'agent' });
      const counts = usage.counts.value;
      assert.equal(counts.launches, 4);
      assert.equal(counts.tasks, 2);
      assert.equal(counts.runMs, 69_000);
      assert.deepEqual(counts.tokens, { input: 40, output: 10, cache: 20 });
      await t.test('turns page from compact rows to original words on CLI, REST and MCP', async () => {
        const turns = async (params: Record<string, string> = {}) => analysisTurnsListSchema.parse(await read('turns', { ...base, ...params }));
        const first = await turns({ limit: '1' });
        assert.ok(first.cursor);
        const next = await turns({ limit: '100', cursor: first.cursor });
        const rows = [...first.rows!, ...next.rows!];
        assert.equal(new Set(rows.map(row => row.turn)).size, first.total);
        assert.equal(first.counts.usage.launches + first.counts.merged!.launches + first.counts.unknown!.launches, 3);
        assert.equal(first.counts.usage.tokensUnknown, 1); // The provider's first delta includes earlier work.
        const chosen = rows.find(row => row.turn === 'analysis-answer')!;
        assert.equal(chosen.words.length, 120);
        assert.equal(chosen.more, true);
        const { task, turn } = chosen;
        const detail = analysisTurnDetailSchema.parse(await read('turns', { task, turn }));
        assert.equal(detail.text, longAnswer);

        const initial = { turn: 'fixture-request-1' };
        const work = analysisTurnDetailSchema.parse(await read('turns', { ...initial, limit: '1' }));
        assert.ok(work.cursor);
        const nextWork = analysisTurnDetailSchema.parse(await read('turns', { ...initial, cursor: work.cursor }));
        assert.ok(nextWork.records.length);
        const outdated = new URL(commandPath('analysis/turns'), app.url);
        outdated.search = new URLSearchParams({ task, turn, cursor: work.cursor }).toString();
        const restart = await fetch(outdated);
        assert.equal(restart.status, 400);
        assert.match((await restart.json()).error.message, /Start again without a cursor/);

        const reason = 'placed:user';
        const selected = await turns({ reason, limit: '1' });
        assert.deepEqual(selected.rows?.map(row => row.turn), ['analysis-named-model']);
        assert.deepEqual((await turns({ reason, by: 'project' })).breakdown?.rows.map(row => [row.key, row.turns]), [[project, 1]]);
        assert.deepEqual((await turns({ reason: 'placed:light' })).rows, []);
        const wrongCursor = new URL(commandPath('analysis/turns'), app.url);
        wrongCursor.search = new URLSearchParams({ ...base, cursor: first.cursor, reason }).toString();
        assert.equal((await fetch(wrongCursor)).status, 400);

        const cli = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [
          'apps/cli/dist/cli.js', '--server', app.url, 'analysis', 'turns', ...args,
        ], { env })).stdout);
        assert.deepEqual(await cli('--period', base.period, '--time-zone', base.timeZone, '--reason', reason, '--limit', '1'), selected);
        assert.deepEqual(await cli('--task', task, '--turn', turn), detail);
        for (const [input, expected] of [[{ ...base, reason, limit: 1 }, selected], [{ task, turn }, detail]]) {
          const mcp = await fetch(new URL('/mcp', app.url), {
            method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
              name: mcpReadTool, arguments: { command: 'analysis turns', input },
            } }),
          });
          assert.equal(mcp.status, 200);
          const reply = await mcp.json();
          assert.ok(reply.result?.content[0]?.text, JSON.stringify(reply));
          const { restoreId: _restoreId, ...mcpView } = JSON.parse(reply.result.content[0].text);
          assert.deepEqual(mcpView, expected);
        }
      });
      await t.test('tasks and usage keep their totals and breakdowns when a bucket is omitted', async () => {
        const by = 'project', summary = { ...base, by };
        const { series, grass, ...totals } = await read<AnalysisTasksView>('tasks', { ...summary, bucket: 'week' });
        assert.ok(series?.points.length && grass?.finished.length);
        assert.deepEqual(analysisTasksViewSchema.parse(await read('tasks', summary)), totals);
        const withBucket = await read<AnalysisUsageView>('usage', { ...base, by: 'model', bucket: 'day' });
        const withoutBucket = analysisUsageViewSchema.parse(await read('usage', { ...base, by: 'model' }));
        assert.ok(withBucket.breakdown?.series?.length);
        assert.deepEqual(withoutBucket.breakdown?.rows, withBucket.breakdown.rows);
        assert.deepEqual(withoutBucket.counts, withBucket.counts);
        assert.equal(withoutBucket.breakdown?.series, null);
        assert.equal(withoutBucket.series, undefined);
      });
      assert.deepEqual(customTasks.ever, { counts: tasks.counts.value, accepted: tasks.accepted.value, judgments: tasks.judgments.value,
        waitingForUser: tasks.waitingForUser.value, waitAges: tasks.waitAges.value });
      assert.deepEqual(customUsage.ever, counts);
      assert.deepEqual(usage.breakdown && { since: usage.breakdown.since, counted: usage.breakdown.counted }, { since: null, counted: null });
      assert.equal((await read<AnalysisUnitList>('list', { ...base, set: 'used' })).total, counts.tasks);
      for (const [value, expected] of Object.entries({ launches: counts.launches, runMs: counts.runMs,
        newConversations: counts.newConversations, ...counts.tokens, tokens: counts.tokens.output + counts.tokens.input + counts.tokens.cache })) {
        const result = await read<AnalysisUnitList>('list', { ...base, set: 'used', value });
        assert.equal(result.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), expected, value);
      }

      // Wait for the worker to recover tallies, including the Run that started exactly at the collection cutoff.
      let localTools: AnalysisUsageView | undefined;
      for (let tries = 0; tries < 80; tries++) {
        localTools = await read<AnalysisUsageView>('usage', { ...trend, by: 'tool', timeZone: 'America/Los_Angeles' });
        if (localTools.breakdown?.rows.some(row => row.key === JSON.stringify(['fixture', 'command_execution']))) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(localTools?.breakdown?.since, '2026-09-24');
      assert.deepEqual(localTools?.breakdown?.counted?.value, { calls: 4, launches: 2 });
      for (const by of ['skill', 'mcp'])
        assert.equal(analysisTurnsListSchema.parse(await read('turns', { ...base, by })).breakdown?.usesUnknown, 2);
      await t.test('model series, period rows and drill-down agree across efforts and channels', async () => {
        const by = 'model';
        const [usageView, taskView, detailView] = await Promise.all([
          read('usage', { ...trend, by }),
          read('tasks', { ...trend, by }),
          read('task', { task: rowId(2), timeZone: 'UTC' }),
        ]);
        const usageRows = analysisUsageViewSchema.parse(usageView).breakdown!.rows;
        const taskRows = analysisTasksViewSchema.parse(taskView).breakdown!.rows;
        const models = analysisUnitValuesSchema.parse(detailView).models;
        const example = { name: 'example-v1', effort: 'high' };
        const fallback = { name: 'unknown', effort: null };
        const version1 = { name: 'example-v1', effort: 'medium' };
        const version2 = { name: 'example-v2', effort: null };
        assert.deepEqual(usageRows.map(row => [row.model, row.counts.launches]), [
          [{ name: 'example-v1' }, 2], [{ name: version2.name }, 1], [{ name: fallback.name }, 1],
        ]);
        assert.deepEqual(new Set(taskRows.map(row => row.model)), new Set([example, fallback]));
        assert.deepEqual(new Set(models.map(row => [row.model, row.label, row.launches])), new Set([
          [example, 'example-v1(high)', 1], [version1, 'example-v1(medium)', 1], [version2, 'example-v2', 1],
        ]));

        const range = { from: '2026-09-24', to: '2026-09-27', timeZone: 'UTC', bucket: 'day' };
        const readSeries = async (params: Record<string, string>) => {
          const { head, breakdown } = analysisUsageBreakdownViewSchema.parse(await read('usage', { ...params, view: 'breakdown' }));
          const groups = breakdown.groups!, points = breakdown.series!.map(point => point!);
          assert.deepEqual(breakdown.filters, { model: params.model ?? null, effort: params.effort ?? null, effortMissing: !!params.effortMissing });
          return { head, groups, points, total: groups.reduce((sum, group) => sum + group.total, 0) };
        };
        const series = await readSeries({ ...range, by });
        assert.equal(series.total, 4);
        assert.deepEqual(series.groups.map(group => [group.key, group.total]), usageRows.map(row => [row.key, row.counts.launches]));
        assert.equal(series.points.at(-1)?.launches, 0);
        assert.deepEqual(series.points.at(-1)?.counts, []);
        assert.equal(series.points.reduce((sum, point) => sum + point.launches, 0), series.total);
        const card = await read<AnalysisUsageView>('usage', { from: range.from, to: range.to, timeZone: range.timeZone, by });
        assert.deepEqual(card.breakdown?.rows[0], usageRows[0]);
        assert.deepEqual(card.counts.value, (await read<AnalysisUsageView>('usage', { ...range, by })).counts.value);
        const cardScope = { ...range, project, by };
        const firstCard = await read<AnalysisUsageView>('usage', { from: range.from, to: range.to, timeZone: range.timeZone, project, by });
        const cardHistory = await read<AnalysisUsageView>('usage', { ...cardScope, view: 'history' });
        assert.deepEqual(firstCard.counts, cardHistory.counts);
        assert.deepEqual(firstCard.breakdown?.rows, cardHistory.breakdown?.rows);
        assert.equal(firstCard.breakdown?.series, null);
        for (const point of series.points) {
          assert.equal(point.counts.reduce((sum, [, count]) => sum + count, 0), point.launches);
          for (const [index, count] of point.counts) {
            const list = await read<AnalysisUnitList>('list', { from: point.from, to: point.to, timeZone: 'UTC',
              set: 'used', value: 'launches', by, key: series.groups[index]!.key });
            assert.equal(list.rows.reduce((sum, row) => sum + row.value!, 0), count);
          }
        }
        const cross = { ...range, by: 'effort', model: 'example-v1', effort: 'medium', bucket: 'week' };
        const filtered = await readSeries(cross);
        assert.deepEqual(filtered.groups.map(group => [group.value, group.total]), [['medium', 1]]);
        assert.deepEqual(filtered.points.map(({ from, to, complete }) => [from, to, complete]), [['2026-09-24', '2026-09-27', false]]);
        const { bucket: _bucket, ...crossSummary } = cross;
        const usage = await read<AnalysisUsageView>('usage', crossSummary);
        assert.equal(usage.counts.value.launches, filtered.total);
        assert.equal(usage.breakdown?.rows[0]?.effort, 'medium');
        assert.equal(usage.series, undefined);
        assert.equal(usage.ever, null);
        const measured = await read<AnalysisUsageView>('usage', cross);
        assert.deepEqual(measured.counts, usage.counts);
        assert.deepEqual(measured.series!.points.map(point => [point.from, point.to, point.counts.launches]),
          filtered.points.map(point => [point.from, point.to, point.launches]));
        const history = await read<AnalysisUsageView>('usage', { ...cross, view: 'history' });
        assert.deepEqual(history.counts, measured.counts);
        assert.ok(history.series!.points.length > measured.series!.points.length);
        assert.ok(history.ever);
        const filteredList = await read<AnalysisUnitList>('list', { from: cross.from, to: cross.to, timeZone: cross.timeZone,
          set: 'used', value: 'launches', by: cross.by, key: filtered.groups[0]!.key, model: cross.model, effort: cross.effort });
        assert.equal(filteredList.rows.reduce((sum, row) => sum + row.value!, 0), filtered.total);
        const monthly = await readSeries({ ...range, by: 'effort', bucket: 'month' });
        assert.equal(monthly.total, series.total);
        assert.equal(monthly.points[0]?.complete, false);
        assert.deepEqual(monthly.groups.map(group => [group.value, group.total]), [['high', 2], ['medium', 1], [null, 1]]);
        const missing = await readSeries({ ...range, by: 'effort', effortMissing: 'true' });
        assert.deepEqual(missing.groups.map(group => [group.value, group.total]), [[null, 1]]);
        const unknown = await readSeries({ ...range, by: 'effort', model: 'unknown' });
        assert.deepEqual(unknown.groups.map(group => [group.value, group.total]), [['high', 1]]);
        const invalid = new URL(commandPath('analysis/usage'), app.url);
        invalid.search = new URLSearchParams({ ...cross, effortMissing: 'true' }).toString();
        assert.equal((await fetch(invalid)).status, 400);
        invalid.search = new URLSearchParams({ ...cross, to: '9999-12-31' }).toString();
        assert.equal((await fetch(invalid)).status, 400);
        const { stdout } = await promisify(execFile)(process.execPath,
          ['apps/cli/dist/cli.js', '--server', app.url,
            'analysis', 'usage', '--view', 'breakdown', '--from', cross.from, '--to', cross.to, '--time-zone', cross.timeZone,
            '--bucket', cross.bucket, '--by', cross.by, '--model', cross.model, '--effort', cross.effort], { env });
        assert.deepEqual(JSON.parse(stdout), await read('usage', { ...cross, view: 'breakdown' }));
        const help = await promisify(execFile)(process.execPath, ['apps/cli/dist/cli.js', 'analysis', 'usage', '--help'], { env });
        assert.match(help.stdout, /--effort-missing/);
        assert.match(help.stdout, /Access/);
        for (const { key, counts: { launches, runMs, newConversations, tokens } } of usageRows) {
          for (const [value, expected] of Object.entries({ launches, runMs, newConversations, ...tokens,
            tokens: tokens.output + tokens.input + tokens.cache })) {
            const list = await read<AnalysisUnitList>('list', { ...base, set: 'used', by, key, value });
            assert.equal(list.rows.reduce((sum, row) => sum + row.value!, 0), expected, value);
          }
        }
        for (const taskRow of taskRows) {
          for (const set of ['finished', 'accepted', 'passed'] as const) {
            const list = await read<AnalysisUnitList>('list', { ...base, set, by, key: taskRow.key });
            assert.equal(list.total, taskRow[set], set);
          }
        }
      });
      const tools = await read<AnalysisUsageView>('usage', { ...trend, by: 'tool' });
      const tool = tools?.breakdown?.rows.find(row => row.key === JSON.stringify(['fixture', 'command_execution']));
      assert.equal(tool?.calls, 1);
      assert.equal(tools?.breakdown?.rows.find(row => row.key === JSON.stringify(['fixture', 'image_view']))?.calls, 2);
      const toolTotals = { calls: 4, launches: 2 };
      assert.equal(tools?.breakdown?.since, '2026-09-25');
      assert.deepEqual(tools?.breakdown?.counted, { value: toolTotals, previous: null });
      const totalsOf = (point: { calls?: number | null; launches: number } | null | undefined) => point && { calls: point.calls, launches: point.launches };
      assert.deepEqual(totalsOf(tools?.breakdown?.series?.[0]), toolTotals);
      const crossingKey = JSON.stringify(['fixture', 'crossing']);
      assert.ok(!tools?.breakdown?.rows.some(row => row.key === crossingKey));
      const split = await read<AnalysisUsageView>('usage', { ...acceptanceRange, from: '2026-09-26', to: '2026-09-27', by: 'tool', view: 'history' });
      assert.ok(split.head.previous);
      assert.deepEqual(split.breakdown?.counted, { value: { calls: 0, launches: 0 }, previous: null });
      assert.deepEqual(split.breakdown?.series?.slice(0, 3).map(totalsOf), [null, toolTotals, { calls: 0, launches: 0 }]);
      const projectedBreakdown = analysisUsageBreakdownViewSchema.parse(await read('usage', {
        ...acceptanceRange, from: '2026-09-26', to: '2026-09-27', by: 'tool', view: 'breakdown',
      }));
      assert.equal(projectedBreakdown.breakdown.series?.length, 2);
      assert.deepEqual(projectedBreakdown.breakdown.rows, split.breakdown?.rows);
      const projectedHistory = analysisUsageHistoryBreakdownViewSchema.parse(await read('usage', {
        ...acceptanceRange, from: '2026-09-26', to: '2026-09-27', by: 'tool', view: 'history-breakdown',
      }));
      assert.equal(projectedHistory.breakdown.series?.length, split.series!.points.length);
      assert.equal('rows' in projectedHistory.breakdown, false);
      // history-breakdown omits rows and carries period totals; choices returns paged launch counts without token fields;
      // breakdown cursor follow-up pages omit groups/series.
      for (const by of ['model', 'tool'] as const) {
        const full = await read<AnalysisUsageView>('usage', { ...trend, by, view: 'history' });
        const historyOnly = analysisUsageHistoryBreakdownViewSchema.parse(await read('usage', {
          ...trend, by, view: 'history-breakdown',
        }));
        assert.ok(historyOnly.breakdown.groups && historyOnly.breakdown.groups.length > 0, by);
        assert.ok(historyOnly.breakdown.series && historyOnly.breakdown.series.length > 0, by);
        const expectedPeriod = new Map(full.breakdown!.rows.map(row => [row.key, by === 'tool' ? row.calls! : row.counts.launches]));
        for (const group of historyOnly.breakdown.groups!) {
          assert.equal(group.period, expectedPeriod.get(group.key) ?? 0, `${by}:${group.key}`);
        }
        const page1 = analysisUsageBreakdownViewSchema.parse(await read('usage', {
          ...trend, by, view: 'breakdown', limit: '1',
        }));
        assert.ok(page1.breakdown.cursor, `${by} has a follow-up page when limit=1`);
        const page2 = analysisUsageBreakdownViewSchema.parse(await read('usage', {
          ...trend, by, view: 'breakdown', limit: '1', cursor: page1.breakdown.cursor!,
        }));
        assert.equal(page2.breakdown.groups, null, `${by} page 2 omits groups`);
        assert.equal(page2.breakdown.series, null, `${by} page 2 omits series`);
        assert.deepEqual(page2.breakdown.rows.map(row => row.key), full.breakdown!.rows.slice(1, 2).map(row => row.key), by);
      }
      for (const by of ['model', 'effort'] as const) {
        const full = await read<AnalysisUsageView>('usage', { period: 'all', timeZone: 'UTC', by });
        const expected = full.breakdown!.rows.map(row => ({ key: row.key, launches: row.counts.launches }));
        const seen: { key: string; launches: number }[] = [];
        let cursor: string | null = null;
        do {
          const page = analysisUsageChoicesViewSchema.parse(await read('usage', {
            period: 'all', timeZone: 'UTC', by, view: 'choices', limit: '1', ...(cursor ? { cursor } : {}),
          }));
          assert.equal(page.total, expected.length, by);
          for (const choice of page.choices) seen.push({ key: choice.key, launches: choice.launches });
          cursor = page.cursor;
        } while (cursor);
        assert.deepEqual(seen, expected, by);
      }
      const after = await read<AnalysisUsageView>('usage', { ...acceptanceRange, from: '2026-09-27', to: '2026-09-28', by: 'tool' });
      assert.deepEqual(after.breakdown?.counted?.previous, toolTotals);
      const [skill, mcp] = await Promise.all([readSkills(),
        read<AnalysisUsageView>('usage', { ...trend, by: 'mcp' })]);
      assert.deepEqual(skill.breakdown?.counted?.value, { calls: 3, launches: 2 });
      assert.deepEqual(mcp.breakdown?.counted?.value, { calls: 3, launches: 1 });
      await t.test('each bin of skills, tools and MCP splits into names that add up to it, named as the rows are', () => {
        for (const view of [skill, tools, mcp]) {
          const { groups, series, rows } = view.breakdown!;
          for (const point of series!) if (point) assert.equal(point.counts.reduce((sum, [, count]) => sum + count, 0), point.calls);
          assert.deepEqual(groups!.map(group => [group.key, group.total]).sort(),
            rows.map(row => [row.key, row.calls]).sort());
        }
      });
      await t.test('compared work and its cost count the same accepted tasks as the acceptance figures', async () => {
        const core = analysisTasksCoreViewSchema.parse(await read('tasks', { ...base, view: 'core' })).counts.value;
        const cost = analysisTasksCostViewSchema.parse(await read('tasks', { ...base, view: 'cost' })).counts.value;
        // The synthetic workspace has no price list: a cost it cannot tell is counted, not shown as nothing spent.
        assert.deepEqual([cost.accepted, cost.unpriced, cost.median], [core.accepted, core.accepted, null]);
        const spent = analysisUsageCostViewSchema.parse(await read('usage', { ...base, view: 'cost' }));
        assert.equal(spent.total.cost, spent.models.reduce((sum, model) => sum + model.total.cost, 0));
        // Tokens are told without a price too: the used list of the same days holds as many.
        const { rows: used } = await read<AnalysisUnitList>('list', { ...base, set: 'used', value: 'tokens' });
        assert.equal(spent.tokens.total, used.reduce((sum, row) => sum + row.value!, 0));
        assert.equal(spent.totals.day.reduce((sum, day) => sum + day.tokens, 0), spent.tokens.total);
        for (const model of spent.tokens.models) assert.equal(model.daily.reduce((sum, day) => sum + day, 0), model.total, model.model);
        // Work no Run made has no model to stand under in the comparison.
        const unmade = analysisUsageDimensionsViewSchema.parse(await read('usage', { ...base, view: 'dimensions', by: 'model' })).rows
          .find(row => row.status === 'noRun')?.withoutCorrection ?? 0;
        const choices = analysisCompareChoicesSchema.parse(await read('compare', { ...base, view: 'choices' }));
        assert.equal(choices.models.reduce((sum, model) => sum + model.count, 0) + unmade, core.accepted);
        for (const by of ANALYSIS_COMPARE_BY) {
          const view = analysisCompareViewSchema.parse(await read('compare', { ...base, by }));
          if (view.by !== 'model') continue;
          assert.deepEqual([view.counted.all, view.rows.reduce((sum, row) => sum + row.good, 0) + unmade], [core.accepted, core.withoutCorrectionRate.numerator]);
          const [first] = view.rows, one = analysisCompareViewSchema.parse(await read('compare', { ...base, by, key: first!.key, limit: '1' }));
          assert.ok(one.detail?.by === 'model');
          assert.deepEqual([one.rows, one.detail.work.total], [[first], first!.count]);
        }
      });
      await t.test('lists without a key add up to each collected usage total', async () => {
        for (const [by, view, values] of [
          ['skill', skill, ['calls', 'launches']],
          ['tool', tools, ['calls', 'launches']],
          ['mcp', mcp, ['calls', 'launches']],
        ] as const) {
          const total = view.breakdown?.counted?.value;
          assert.ok(total);
          for (const value of values) {
            const list = await read<AnalysisUnitList>('list', { ...base, set: 'used', by, value });
            assert.deepEqual(list.rows.map(row => [row.id, row.value]), [[rowId(2), total[value]]], `${by} ${value}`);
          }
        }
      });
      const counted = await read<AnalysisUnitList>('list', { ...base, set: 'used', by: 'tool', key: tool!.key, value: 'calls' });
      assert.equal(counted.rows[0]?.value, 1);
      const early = await read<AnalysisUnitList>('list', { from: '2026-09-24', to: '2026-09-24', timeZone: 'UTC',
        set: 'used', by: 'tool', key: crossingKey, value: 'calls' });
      assert.equal(early.total, 0);
      await t.test('a Run started before collection is excluded from tool totals, lists and task detail', async () => {
        for (const timeZone of ['UTC', 'America/Los_Angeles']) {
          const [aggregate, list, unit] = await Promise.all([
            read<AnalysisUsageView>('usage', { ...trend, by: 'tool', timeZone }),
            read<AnalysisUnitList>('list', { ...base, set: 'used', by: 'tool', key: crossingKey, value: 'calls', timeZone }),
            read<AnalysisUnitValues>('task', { task: rowId(3), timeZone }),
          ]);
          assert.ok(!aggregate.breakdown?.rows.some(row => row.key === crossingKey), timeZone);
          assert.equal(list.total, 0, timeZone);
          assert.deepEqual(unit.tools, [], timeZone);
          assert.deepEqual(unit.tallied, { runs: 0, of: 0, since: aggregate.breakdown?.since }, timeZone);
        }
      });
      const older = JSON.parse(readFileSync(join(runFolder(root, 'R1'), RUN_FILES.tally), 'utf8'));
      assert.equal(older.v, TALLY_VERSION - 1);
      const saved = JSON.parse(readFileSync(join(runFolder(root, 'R4'), RUN_FILES.tally), 'utf8'));
      assert.equal(saved.v, TALLY_VERSION);
      assert.deepEqual(saved.skills, { recent: { call: 0, read: 1 } });
      assert.equal(saved.tools.command_execution, 1);

      const { stdout } = await promisify(execFile)(process.execPath,
        ['apps/cli/dist/cli.js', 'analysis', 'tasks', '--period', 'all', '--bucket', 'week', '--by', 'project', '--time-zone', 'UTC'],
        { env: { ...env, ALPACAWORK_SERVER: app.url } });
      assert.deepEqual(JSON.parse(stdout), tasks);
      await t.test('waiting counts, ages and drill-down use the same local period and bucket ends', async () => {
        const to = '2026-09-28', previousEnd = '2026-09-27', timeZone = 'America/New_York';
        const range = { from: to, to, timeZone };
        const result = await read<AnalysisTasksView>('tasks', { ...range, bucket: 'day' });
        const current = { review: 1, answer: 1 }, previous = { review: 1, answer: 0 };
        const age = (under1Day: number, from1To3Days = 0) => ({ under1Day, from1To3Days, from3To7Days: 0, atLeast7Days: 0 });
        assert.deepEqual(result.waitingForUser, { value: current, previous });
        assert.deepEqual(result.waitAges, { value: age(1, 1), previous: age(1) });
        assert.deepEqual(result.ever?.waitingForUser, { review: 0, answer: 0 });
        const byEnd = new Map(result.series!.points.map(point => [point.to, [point.waitingForUser, point.waitAges]]));
        assert.deepEqual(byEnd.get(previousEnd), [previous, age(1)]);
        assert.deepEqual(byEnd.get(to), [current, age(1, 1)]);
        assert.deepEqual(byEnd.get('2026-09-29'), [{ review: 0, answer: 0 }, age(0)]);
        const hour = 3_600_000;
        const list = async (from: string, to: string, value?: string) => (await read<AnalysisUnitList>('list', {
          from, to, timeZone, set: 'waitingForUser', ...(value && { value }),
        })).rows.map(({ id, value }) => [id, value]);
        assert.deepEqual(await list(previousEnd, to), [['T2', 34 * hour - 1], ['T3', 7 * hour - 1]]);
        assert.deepEqual(await list(to, to, 'answer'), [['T2', 34 * hour - 1]]);
        assert.deepEqual(await list(to, to, 'from1To3Days'), [['T2', 34 * hour - 1]]);
        assert.deepEqual(await list(previousEnd, previousEnd, 'review'), [['T2', 10 * hour - 1]]);
      });
    } finally { await app.close(); }

    const { tasks: [task] } = await new ControlTaskCommands(root, actor).create({
      parentId: project, userRequested: true, tasks: [{ title: 'Awaiting a synthetic acceptance' }],
    });
    const id = task!.id;
    patchTask(root, id, { state: 'waiting', logs: [{ id: randomUUID(), kind: 'reported', at: new Date().toISOString(),
      actor, fromState: 'doing', toState: 'waiting', title: 'Ready for review', description: null }] });
    const journal = new ChangeLog(), changes = keepControlChanges(root, journal), tables = keepControlTables(root);
    const reader = new AnalysisReader(root, Date.parse(tallySince), journal);
    const store = new ControlStore(root, { busyTimeoutMs: 1000 });
    try {
      const params = { period: 'all', bucket: 'week' } as const;
      assert.equal((await reader.tasks(params, actor)).counts.value.accepted, 2);
      assert.deepEqual((await reader.usage({ ...params, by: 'tool' }, actor)).breakdown,
        { by: 'tool', since: null, filters: { model: null, effort: null, effortMissing: false }, counted: null, groups: null, series: null, rows: [], total: 0, cursor: null });
      await t.test('daily waste and its task lists share Run attribution and refresh on task changes', async () => {
        const day = '2026-09-25', prev = '2026-09-24';
        const range = { from: day, to: day, bucket: 'day', timeZone: 'UTC', view: 'history' } as const;
        const setStates = (changed: Array<[number, string, number]>) => store.write(() => {
          for (const [number, state, hold] of changed) {
            const id = rowId(number);
            store.connection.prepare('UPDATE tasks SET base_state=?,hold=? WHERE external_id=?').run(state, hold, id);
            touch(store.connection, { kind: 'task', id });
          }
        });
        const usage = () => reader.usage(range, actor);
        await usage(); // Prime both facts and daily totals before changing the tasks.
        try {
          setStates([[2, 'done', 1], [3, 'waiting', 0], [4, 'stopped', 0]]);
          const { counts, ever, series } = await usage();
          assert.deepEqual(counts.value.wasted, { stopped: 18, stalled: 19 });
          assert.deepEqual(counts.previous?.wasted, { stopped: 0, stalled: 33 });
          assert.deepEqual(ever?.wasted, { stopped: 18, stalled: 52 });
          assert.deepEqual(series?.points.find(point => point.from === day)?.counts.wasted, counts.value.wasted);
          assert.deepEqual(series?.points.find(point => point.from === prev)?.counts.wasted, counts.previous?.wasted);
          const listed = async (value: 'wasted' | 'wastedStopped' | 'wastedStalled', date: string) =>
            (await reader.list({ set: 'used', value, from: date, to: date, timeZone: 'UTC' }, actor)).rows.map(row => [row.id, row.value]);
          assert.deepEqual(await listed('wasted', day), [[rowId(2), 37]]);
          assert.deepEqual(await listed('wastedStopped', day), [[rowId(2), 18]]);
          assert.deepEqual(await listed('wastedStalled', prev), [[rowId(3), 17], [rowId(2), 16]]);
          const task = await reader.task({ task: rowId(2), timeZone: 'UTC' }, actor);
          assert.deepEqual(task.usage.wasted, { stopped: 18, stalled: 35 });
          setStates([[2, 'done', 0], [3, 'done', 0]]);
          const accepted = await usage();
          assert.deepEqual(accepted.counts.value.wasted, { stopped: 18, stalled: 0 });
          assert.deepEqual(accepted.counts.previous?.wasted, { stopped: 0, stalled: 0 });
          assert.deepEqual(await listed('wastedStalled', prev), []);
          assert.deepEqual(accepted.counts.value.tokens, counts.value.tokens);
        } finally {
          setStates([[2, 'done', 0], [3, 'done', 0], [4, 'waiting', 0]]);
        }
      });
      await t.test('a late tally updates the first owner model without a change to cached Run facts', async t => {
        store.write(() => {
          store.connection.prepare("UPDATE runs SET record=json_set(record,'$.started_at',?) WHERE id=2").run(tallySince);
          touch(store.connection, { kind: 'run', id: 'R2' });
        });
        const by = 'model';
        const before = (await reader.tasks({ ...params, by }, actor)).breakdown!.rows.find(row => row.model?.name === 'unknown')!;
        assert.equal(before.finished, 1);
        t.after(() => { reader.updateTallies([['R2', null]]); });
        const tally = { ...emptyEvidence(), v: TALLY_VERSION, provider: 'fixture', model: 'example-default', tools: {}, mcp: {}, skills: {},
          subagentTools: 0, state: 'complete' } as const;
        reader.updateTallies([['R2', tally]]);
        const rows = (await reader.tasks({ ...params, by }, actor)).breakdown!.rows;
        assert.ok(rows.every(row => row.key !== before.key));
        const reported = rows.find(row => row.model?.name === 'example-default')!;
        assert.equal(reported.model?.effort, 'high');
        const usage = (await reader.usage({ ...params, by }, actor)).breakdown!.rows.find(row => row.model?.name === 'example-default');
        assert.equal(usage?.counts.launches, 1);
        const series = async () => (await reader.usageBreakdown({ ...params, by, view: 'breakdown' }, actor)).breakdown.groups!;
        assert.equal((await series()).find(group => group.value === 'example-default')?.total, 1);
        reader.updateTallies([['R2', { ...tally, model: 'example-updated' }]]);
        const changed = await series();
        assert.equal(changed.find(group => group.value === 'example-updated')?.total, 1);
        assert.ok(!changed.some(group => group.value === 'example-default'));
        const changedTask = (await reader.tasks({ ...params, by }, actor)).breakdown!.rows.find(row => row.model?.name === 'example-updated')!;
        const list = (await reader.list({ period: 'all', set: 'finished', by, key: changedTask.key }, actor));
        assert.deepEqual(list.rows.map(row => row.id), [rowId(3)]);
      });
      const caller = { kind: 'run', taskId: rowId(2), runId: 'R1', placementId: 'fixture-placement-2',
        role: 'owner', responsible: true } as const;
      assert.equal((await reader.tasks(params, caller)).head.project, project);
      await assert.rejects(reader.tasks({ ...params, project: 'P' + 9 }, caller), /own project/);
      store.write(() => {
        store.connection.prepare('UPDATE tasks SET user_requested=0 WHERE external_id=?').run(rowId(2));
        touch(store.connection, { kind: 'task', id: rowId(2) });
      });
      assert.equal((await reader.tasks(params, actor)).counts.value.accepted, 1);
      assert.equal((await reader.usage(params, actor)).counts.value.launches, 4);
      await t.test('the finished marks ignore Run boundaries and advance on acceptance or calendar rollover', async t => {
        t.after(openServerWriter(root));
        const projection = new ProjectionOwner({ root, generation: 'finished-marks-test', log: journal, locations: () => ({}),
          personal: async () => ({ person: { settings: null, notices: null, snippets: null, practice: null, coordinator: null },
            presence: { state: 'away', until: null }, host: null, coordinatorWork: null }), published: () => {} });
        t.after(() => projection.close());
        await projection.start();
        const index = () => projectedIndexSchema.parse(JSON.parse(projection.index()));
        const initial = index();
        const logId = randomUUID(), at = new Date().toISOString();
        patchTask(root, id, { logs: [{ id: logId, kind: 'linked', at, actor, fromState: 'waiting', toState: null,
          title: null, description: null, stage: { version: 1, baseState: 'waiting', hold: false, action: 'link',
            policyVersion: 'synthetic', ruleId: 'synthetic-run-ended', boundary: 'settled_end' } }] });
        journal.append([{ kind: 'task', id }, { kind: 'log', id: logId }]);
        await projection.catchUp();
        assert.ok(index().rev > initial.rev);
        assert.equal(index().finishedMarksPv, initial.finishedMarksPv);
        const shown = await new ControlTaskStore(root).get(id);
        assert.equal((await reader.tasks(params, actor)).counts.value.accepted, 1);
        const finished = { period: 'all', set: 'finished', limit: 1 } as const;
        assert.equal((await reader.list(finished, actor)).total, 1);
        const committed = await decideTask(root, { task: id, decision: 'adopted',
          result: shown.meta.log.findLast(entry => entry.kind === 'reported')!.id, expectedTaskHash: shown.hash }, randomUUID(), actor, actor);
        assert.equal(committed.outcome.kind, 'accepted');
        await projection.catchUp();
        const accepted = index();
        assert.ok(accepted.finishedMarksPv > initial.finishedMarksPv);
        const savedNow = Date.now();
        t.mock.timers.enable({ apis: ['Date'], now: savedNow + 26 * 60 * 60 * 1_000 });
        try {
          await projection.catchUp();
          assert.ok(index().finishedMarksPv > accepted.finishedMarksPv);
        } finally { t.mock.timers.reset(); }
        assert.equal((await reader.tasks(params, actor)).counts.value.accepted, 2);
        const first = await reader.list(finished, actor);
        assert.equal(first.total, 2);
        assert.ok(first.cursor);
        const second = await reader.list({ ...finished, cursor: first.cursor }, actor);
        assert.equal(second.cursor, null);
        assert.deepEqual([...first.rows, ...second.rows].map(row => row.id).sort(), [rowId(3), id].sort());
        for (const by of ['model', 'agent'] as const) {
          const rows = analysisTasksViewSchema.parse((await reader.tasks({ ...params, by }, actor))).breakdown!.rows;
          assert.equal(rows.length, 2);
          const withoutOwner = rows.find(row => row.noOwnerRun === true);
          const named = rows.find(row => row.label === 'unknown');
          assert.ok(withoutOwner && named, by);
          assert.equal(withoutOwner.model, undefined, by);
          assert.equal(named.noOwnerRun, undefined, by);
          assert.notEqual(withoutOwner.key, named.key, by);
          for (const [dimension, taskId] of [[withoutOwner, id], [named, rowId(3)]] as const) {
            const list = (await reader.list({ period: 'all', set: 'finished', by, key: dimension.key }, actor));
            assert.equal(list.total, dimension.finished, by);
            assert.deepEqual(list.rows.map(row => row.id), [taskId], by);
          }
        }
      });
      store.write(() => {
        store.connection.prepare("UPDATE tasks SET lifecycle='deleted' WHERE external_id=?").run(rowId(3));
        touch(store.connection, { kind: 'task', id: rowId(3) });
      });
      assert.equal((await reader.tasks(params, actor)).counts.value.accepted, 1);
      assert.equal((await reader.usage(params, actor)).counts.value.launches, 3);

      // Reading only what changed counts as reading everything again: a Run that starts a conversation earlier than
      // the one that began it, and a Task moved under another unit.
      store.write(() => {
        const record = JSON.parse(String(store.connection.prepare('SELECT record FROM runs WHERE id=5').get()!.record));
        Object.assign(record, { pids: { agent: 1005, manager: 2005 }, session: { provider: 'fixture', id: 'synthetic-session-2' },
          started_at: instant(-5), ended_at: instant(30), usage: { includesEarlier: false, conversation: null, run: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } } });
        store.connection.prepare('UPDATE runs SET record=? WHERE id=5').run(JSON.stringify(record));
        touch(store.connection, { kind: 'run', id: 'R5' });
        store.connection.prepare('UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id=?) WHERE external_id=?').run(rowId(2), rowId(6));
        touch(store.connection, { kind: 'task', id: rowId(6) });
      });
      await withFreshAnalysis(root, async whole => {
        for (const read of [(view: AnalysisReader) => view.tasks({ ...params, by: 'model' }, actor),
          (view: AnalysisReader) => view.usage({ ...params, by: 'model' }, actor),
          (view: AnalysisReader) => view.list({ period: 'all', set: 'used', value: 'newConversations' }, actor),
          (view: AnalysisReader) => view.task({ task: rowId(2) }, actor)])
          assert.deepEqual(await read(reader), await read(whole));
      });

      // A breakdown alone is the one its command gives with --by; a role's launches add up to the whole.
      for (const by of ['model', 'effort', 'role', 'agent', 'tool'] as const) {
        const full = await reader.usage({ ...params, by }, actor);
        assert.deepEqual(await reader.usageBreakdown({ ...params, by, view: 'breakdown' }, actor), { head: full.head, breakdown: full.breakdown }, by);
        if (by === 'model' || by === 'effort' || by === 'tool') {
          const history = await reader.usage({ ...params, by, view: 'history' }, actor);
          const { rows: _rows, total: _total, cursor: _cursor, ...expectedHistory } = history.breakdown!;
          assert.deepEqual((await reader.usageHistoryBreakdown({ ...params, by, view: 'history-breakdown' }, actor)).breakdown, expectedHistory, by);
        }
        if (by === 'role') assert.deepEqual(full.breakdown!.rows.map(row => [row.key, row.counts.launches]), [['owner', full.counts.value.launches]]);
      }
      const byModel = await reader.tasks({ ...params, by: 'model' }, actor);
      assert.deepEqual(await reader.tasksBreakdown({ ...params, by: 'model', view: 'breakdown' }, actor), { head: byModel.head, breakdown: byModel.breakdown });
      const taskPage = await reader.tasksBreakdown({ ...params, by: 'model', view: 'breakdown', limit: 1 }, actor);
      assert.equal(taskPage.breakdown.rows.length, 1);
      assert.equal(taskPage.breakdown.total, byModel.breakdown!.total);
      if (byModel.breakdown!.total > 1) {
        assert.ok(taskPage.breakdown.cursor);
        const nextTaskPage = await reader.tasksBreakdown({ ...params, by: 'model', view: 'breakdown', limit: 1,
          cursor: taskPage.breakdown.cursor! }, actor);
        assert.deepEqual(nextTaskPage.breakdown.rows.map(row => row.key), byModel.breakdown!.rows.slice(1, 2).map(row => row.key));
      }
      const usagePage = await reader.usageBreakdown({ ...params, by: 'model', view: 'breakdown', limit: 1 }, actor);
      const usageFull = await reader.usage({ ...params, by: 'model' }, actor);
      assert.equal(usagePage.breakdown.rows.length, 1);
      assert.equal(usagePage.breakdown.total, usageFull.breakdown!.total);
      if (usageFull.breakdown!.total > 1) {
        assert.ok(usagePage.breakdown.cursor);
        const nextUsagePage = await reader.usageBreakdown({ ...params, by: 'model', view: 'breakdown', limit: 1,
          cursor: usagePage.breakdown.cursor! }, actor);
        assert.deepEqual(nextUsagePage.breakdown.rows.map(row => row.key), usageFull.breakdown!.rows.slice(1, 2).map(row => row.key));
      }
      // Read in many zones, the analysis keeps only a few of their days.
      for (const timeZone of Intl.supportedValuesOf('timeZone').slice(0, 20))
        await reader.usage({ ...params, by: 'model', timeZone }, actor);
      assert.deepEqual(analysisKept(), { zones: 3, scopes: 3 });
      // Reads taken at once (counts, lists, a task's values, in several zones) answer as they do one by one.
      const reads = ['UTC', 'Asia/Tokyo', 'America/New_York'].flatMap(timeZone => [
        () => reader.usage({ ...params, by: 'model', timeZone }, actor), () => reader.tasks({ ...params, timeZone }, actor),
        () => reader.list({ period: 'all', set: 'used', value: 'tokens', timeZone }, actor), () => reader.task({ task: rowId(2), timeZone }, actor)]);
      const together = await Promise.all(reads.map(read => read()));
      const alone = [];
      for (const read of reads) alone.push(await read());
      assert.deepEqual(together, alone);

      // Writes while reads are under way: each answer is the whole answer of one moment, and the reads after them are
      // what reading everything again gives. Every point a read may give the loop back does (a slice of 0), and the
      // writes come after more and more of those points.
      const updateRun = (run: number, session: { provider: string | null; id: string } | null, changes: { adapter?: string; output?: number } = {}) => {
        const record = JSON.parse(String(store.connection.prepare('SELECT record FROM runs WHERE id=?').get(run)!.record));
        record.session = session;
        if (changes.adapter !== undefined) record.launch.adapter = changes.adapter;
        if (changes.output !== undefined) record.usage = { ...record.usage, run: { ...record.usage.run, output: changes.output } };
        store.connection.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(record), run);
        touch(store.connection, { kind: 'run', id: 'R' + run });
      };
      const reRun = (run: number, session: string | null, output: number) =>
        updateRun(run, session === null ? null : { provider: 'fixture', id: session }, { output });
      // A Run's session and its output tokens changed at once, and two Runs changed by two writes.
      const states = [
        [() => store.write(() => reRun(4, 'synthetic-session-1', 4 + 12_345))],
        [() => store.write(() => reRun(4, 'synthetic-session-4', 4))],
        [() => store.write(() => reRun(3, 'synthetic-session-1', 3 + 12_345)), () => store.write(() => reRun(4, 'synthetic-session-1', 4 + 12_345))],
        [() => store.write(() => reRun(3, 'synthetic-session-3', 3)), () => store.write(() => reRun(4, 'synthetic-session-4', 4))],
      ];
      const counted = (view: AnalysisReader) => view.usage({ ...params, by: 'model' }, actor);
      const listed = (view: AnalysisReader) => view.list({ period: 'all', set: 'used', value: 'tokens' }, actor);
      const wholly = <T>(read: (view: AnalysisReader) => Promise<T>) => withFreshAnalysis(root, read);
      await t.test('when a conversation loses its first Run, the next Run starts it', async () => {
        store.write(() => reRun(1, 'synthetic-session-4', 1));
        const shared = (await counted(reader)).counts.value.newConversations;
        store.write(() => reRun(1, null, 1));
        const remaining = await counted(reader);
        assert.equal(remaining.counts.value.newConversations, shared);
        assert.deepEqual(remaining, await wholly(counted));
        store.write(() => reRun(1, 'synthetic-session-1', 1));
      });
      const turns = (count: number) => (async () => { for (let i = 0; i < count; i++) await new Promise(resolve => setImmediate(resolve)); })();
      const seen = { counted: new Set<number>(), listed: new Set<number>() };
      let during = 0;
      setAnalysisSlice(0);
      try {
        for (let round = 0; round < 24; round++) {
          const writes = states[round % states.length]!, after = 1 + (round >> 2) * 6;
          const moments = [{ counted: await wholly(counted), listed: await wholly(listed) }];
          // A long count whose facts have a change to read, and a list that waits behind it for the facts.
          store.write(() => touch(store.connection, { kind: 'run', id: 'R1' }));
          let settled = false;
          const counting = counted(reader).finally(() => { settled = true; }), listing = listed(reader);
          for (const write of writes) {
            await turns(after);
            if (!settled) during++;
            write();
            moments.push({ counted: await wholly(counted), listed: await wholly(listed) });
          }
          const [count, list] = await Promise.all([counting, listing]);
          const at = (answer: unknown, kind: 'counted' | 'listed') => {
            const moment = moments.findIndex(each => JSON.stringify(each[kind]) === JSON.stringify(answer));
            assert.notEqual(moment, -1, `round ${round}: the ${kind} answer is no one moment's`);
            seen[kind].add(moment);
          };
          at(count, 'counted'); at(list, 'listed');
          const last = moments.at(-1)!;
          assert.deepEqual(await counted(reader), last.counted, `round ${round}`);
          assert.deepEqual(await listed(reader), last.listed, `round ${round}`);
        }
      } finally { setAnalysisSlice(); }
      // Writes came while reads were under way, and a read waiting its turn answered as of a later moment.
      assert.ok(during > 0 && seen.listed.size > 1, JSON.stringify({ during, counted: [...seen.counted], listed: [...seen.listed] }));

      await t.test('conversation counts distinguish separators in adapter names and session IDs', async () => {
        store.write(() => {
          updateRun(1, { provider: 'claude', id: 'x\u0000y' }, { adapter: 'claude' });
          updateRun(3, null);
          updateRun(4, null, { adapter: 'claude\u0000x' });
        });
        assert.equal((await counted(reader)).counts.value.newConversations, 2);
        store.write(() => updateRun(4, { provider: null, id: 'y' }));
        assert.deepEqual([(await counted(reader)).counts.value.newConversations,
          (await wholly<AnalysisUsageView>(counted)).counts.value.newConversations], [3, 3]);
      });

      await t.test('cached task series and ever totals match a fresh read across periods, open today bins, and day rollover', async t => {
        // Warm cache across multiple periods and buckets without clearing the module-level ScopeView cache in between,
        // read a second time from the warm cache, then compare against a fresh AnalysisReader.
        const queries = [
          { period: '7d', bucket: 'day', timeZone: 'UTC' },
          { period: '28d', bucket: 'day', timeZone: 'UTC' },
          { period: 'all', bucket: 'day', timeZone: 'UTC' },
          { period: 'all', bucket: 'week', timeZone: 'UTC' },
        ] as const;
        for (const query of queries) await reader.tasks(query, actor);
        const cachedReads = [];
        for (const query of queries) cachedReads.push(await reader.tasks(query, actor));
        for (let i = 0; i < queries.length; i++) {
          const query = queries[i]!;
          assert.deepEqual(cachedReads[i], await wholly(view => view.tasks(query, actor)), `${query.period}/${query.bucket}`);
        }
        // An open waiting task on today's bin must never freeze today's waiting snapshot or age bucket as `now` advances
        // within the same day (or rolls over to the next day) without any DB mutation.
        const day1 = '2026-10-05';
        const waitStart = Date.parse(`${day1}T01:00:00.000Z`);
        const sameDayEarly = Date.parse('2026-10-06T00:05:00.000Z'); // waited 23h05m -> under1Day
        const sameDayLate = Date.parse('2026-10-06T02:00:00.000Z');  // waited 25h00m -> from1To3Days (same UTC day!)
        const laterDay = Date.parse('2026-10-08T02:00:00.000Z');     // waited 73h00m -> from3To7Days (day rolled over)
        const query = { period: '7d', bucket: 'day', timeZone: 'UTC' } as const;
        t.mock.timers.enable({ apis: ['Date'], now: waitStart - 60_000 });
        try {
          const { tasks: [openWait] } = await new ControlTaskCommands(root, actor).create({
            parentId: project, userRequested: true, tasks: [{ title: 'Open waiting task for today bin' }],
          });
          const openId = openWait!.id;
          patchTask(root, openId, {
            state: 'waiting',
            logs: [
              { id: randomUUID(), kind: 'linked', at: new Date(waitStart - 30_000).toISOString(), actor, fromState: 'todo', toState: 'doing', title: null, description: null },
              { id: randomUUID(), kind: 'reported', at: new Date(waitStart).toISOString(), actor, fromState: 'doing', toState: 'waiting', title: 'Submit', description: null },
            ],
          });
          store.write(() => touch(store.connection, { kind: 'task', id: openId }));
          t.mock.timers.setTime(sameDayEarly);
          const atEarly = await reader.tasks(query, actor);
          // Do NOT call `wholly()` between `atEarly` and `atSameDayLater`, because `wholly()` creates a fresh analysis store
          // which resets the module-level ScopeView cache and would mask a broken `point.to < head.today` guard.
          t.mock.timers.setTime(sameDayLate);
          const atSameDayLater = await reader.tasks(query, actor);
          assert.ok(atSameDayLater.unfinished.time.review > atEarly.unfinished.time.review);
          assert.ok(atSameDayLater.series!.points.at(-1)!.waitAges.from1To3Days > atEarly.series!.points.at(-1)!.waitAges.from1To3Days);
          // Roll over to a later day on the same warm reader so the previous today bin becomes a closed past bin.
          t.mock.timers.setTime(laterDay);
          const atLaterDay = await reader.tasks(query, actor);
          assert.ok(atLaterDay.waitAges.value.from3To7Days > atEarly.waitAges.value.from3To7Days);
          // Now verify parity against fresh readers at each timestamp.
          assert.deepEqual(atLaterDay, await wholly(view => view.tasks(query, actor)));
          t.mock.timers.setTime(sameDayLate);
          assert.deepEqual(atSameDayLater, await wholly(view => view.tasks(query, actor)));
          t.mock.timers.setTime(sameDayEarly);
          assert.deepEqual(atEarly, await wholly(view => view.tasks(query, actor)));
        } finally {
          t.mock.timers.reset();
        }
      });
    } finally { store.close(); reader.close(); tables(); changes.close(); }
  } finally {
    if (original) {
      if (rootCreated) removeWorkspace(root);
      removeWorkspace(original);
    }
    rmSync(temp, { recursive: true, force: true });
  }
});
