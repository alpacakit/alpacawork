/** Synthetic databases only: missed identities, independent derived caches, and bounded aggregate repairs. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { deepFreeze } from '@alpacawork/core';
import { ChangeLog, ControlStore, keepControlChanges, openControlDatabase, openReadPointObserver, openServerWriter, type ChangeKey, type ChangeSeq } from '@alpacawork/db';
import { productWrite, rawControlWrite } from './helpers/product-write.ts';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { DEFAULT_SCHEMA, type RunId } from '@alpacawork/contract';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { coordinatorRecord } from './runs-fixtures.ts';
import { emptyWorkspaceRecords, DatabaseWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { ProjectionAudit, same } from '@alpacawork/backend/test-dist/receiver/projection-audit.js';
import { DerivationReader, forEachProofInput, ProofRecorder, verifyTaskProof } from '@alpacawork/backend/test-dist/receiver/projection-proof.js';
import { recordVersionOf } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';
import { ProjectionOwner, type PersonalProjection } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { auditCandidate } from '@alpacawork/backend/test-dist/receiver/projection-audit-reader.js';
import { deriveTask, keptProjection } from '@alpacawork/backend/test-dist/receiver/screen-derive.js';
import { createScreenAggregate, repairScreenAggregate, type AggregateSnapshot } from '@alpacawork/backend/test-dist/receiver/screen-aggregate.js';
import { aggregateFactsOf } from '@alpacawork/backend/test-dist/receiver/workspace-aggregate-facts.js';
import type { PublishedFrame } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { projectedSummaryOf } from '@alpacawork/backend/test-dist/receiver/task-summary.js';

const pv = 1 as ProjectionVersion, seq = 0 as ChangeSeq, at = '2026-11-16T00:00:00.000Z';
function fixture(t: TestContext, finished?: string) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-audit-')));
  const original = createOriginal({ tasks: 14, logs: 28, runs: 7, seed: 'projection-audit' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  const observer = openReadPointObserver(root);
  t.after(() => { observer.close(); db.close(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  // A mismatch is expected in these tests; keep the test runner's error output meaningful.
  t.mock.method(console, 'error', () => {});
  if (finished) db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id=?").run(finished);
  const marks = observer.marks();
  const records = emptyWorkspaceRecords(root).load(db, pv, marks);
  const values = new Map([...records.taskIds()].map(id => [id, deriveTask(records, id)]));
  const facts = new Map([...values].map(([id, value]) => [id, aggregateFactsOf(records, id, value.row, null)]));
  const aggregate = createScreenAggregate([...values.values()].map(value => value.contribution), facts);
  const frame: PublishedFrame = { generation: 'synthetic-audit', pv, applied: seq, records, derived: id => values.get(id), projectedSummary: projectedSummaryOf(values), aggregate,
    requiredPv: { view: {}, history: {}, page: {}, search: {} }, patch: null };
  return { root, db, observer, marks, records, values, aggregate, frame };
}
function sweep(h: ReturnType<typeof fixture>, frame = h.frame, limit = 3) {
  const audit = new ProjectionAudit(), results = [];
  const marks = (frame.records as DatabaseWorkspaceRecords)['readPointFacts'].marks;
  for (let i = 0; i < 20; i++) results.push(audit.tick(h.db, frame, () => seq, { limit, marks }));
  return results;
}
function kinds(results: ReturnType<typeof sweep>, task: string) {
  return new Set(results.flatMap(result => result.repairs.filter(repair => repair.task === task).flatMap(repair => [...repair.kinds])));
}

test('unchanged audits stay bounded and do not run the startup loader or mutate the held frame', t => {
  const h = fixture(t), held = h.records.bundle('T5'), seen = new Set<string>();
  t.mock.method(DatabaseWorkspaceRecords.prototype, 'load', () => { throw new Error('Full load is forbidden during audit'); });
  for (const result of sweep(h)) {
    assert.equal(result.skipped, false);
    assert.ok(result.tasks.length <= 3);
    assert.deepEqual(result.repairs, []);
    assert.deepEqual(result.reloadKeys, []);
    result.tasks.forEach(id => seen.add(id));
  }
  assert.deepEqual(seen, new Set(h.records.taskIds()));
  assert.equal(h.records.bundle('T5'), held);
});

test('audit reports a corrupted frozen summary for repair', t => {
  const id = 'T14', h = fixture(t, id);
  h.values.set(id, keptProjection(h.values.get(id)!));
  assert.ok(h.records.freezeTask(id));
  assert.deepEqual(sweep(h).flatMap(result => result.repairs), []);

  const frozen = h.records.frozenBefore(id)!;
  h.records['frozen'] = h.records['frozen'].set(id, { ...frozen, summary: { ...frozen.summary, title: 'Corrupted title' } });
  const repairs = sweep(h);
  assert.ok(kinds(repairs, id).has('records'));
  assert.ok(repairs.some(result => result.reloadTasks.includes(id)));
});

test('a consistent handoff does not ask the projection audit for repairs', t => {
  const h = fixture(t);
  const { resultHead: _, ...first } = h.records.run('R4')!;
  h.db.prepare(`INSERT INTO runs(id,record,prompt,result,result_state)
    SELECT 8,?,prompt,result,result_state FROM runs WHERE id=4`)
    .run(JSON.stringify({ ...first, id: 'R8', firstRunId: first.id, attempt: 1 }));
  h.db.prepare(`UPDATE runs SET record=json_set(record,'$.state','failed','$.reason','exit','$.supersededBy','R8') WHERE id=4`).run();
  const records = emptyWorkspaceRecords(h.root).load(h.db, pv, h.observer.marks());
  const values = new Map([...records.taskIds()].map(id => [id, deriveTask(records, id)]));
  const facts = new Map([...values].map(([id, value]) => [id, aggregateFactsOf(records, id, value.row, null)]));
  const aggregate = createScreenAggregate([...values.values()].map(value => value.contribution), facts);
  assert.equal(records.runByRequest(first.requestId), 'R8');
  const results = sweep(h, { ...h.frame, records, derived: id => values.get(id), projectedSummary: projectedSummaryOf(values), aggregate });
  assert.ok(results.some(result => result.tasks.includes(first.task!)));
  assert.deepEqual(results.flatMap(result => result.repairs), []);
});

test('bundle reload discovers new records and removes deleted identities while keeping the old publication', t => {
  const h = fixture(t), held = h.records.bundle('T5')!;
  const taskUuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='T5'").get()!.id);
  h.db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('new-audit-log',?,99,?)`).run(taskUuid,
    JSON.stringify({ id: 'new-audit-log', kind: 'reported', at, actor: { kind: 'human' }, title: 'New synthetic log', description: 'New synthetic observation.', fromState: null, toState: null }));
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
    SELECT 'new-audit-request',task_id,placement_id,placement_revision,task_hash,mode,'New synthetic request',purpose,'{"kind":"human"}',submitted_at,delivery_state
    FROM requests WHERE id='fixture-request-4'`).run();
  const oldRun = h.records.run('R4')!;
  const { resultHead: _, ...runRecord } = oldRun;
  h.db.prepare('INSERT INTO runs(id,record,prompt) VALUES (8,?,\'Synthetic\')').run(JSON.stringify({ ...runRecord, id: 'R8', requestId: 'new-audit-request', caller: null }));
  h.db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (8,'new-audit-attempt','{}')").run();
  h.db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('new-audit-input','new-audit-attempt',8,'digest','uncertain',0)").run();
  const next = h.records.reloadBundles(h.db, ['T5'], 2 as ProjectionVersion).next;
  assert.equal(next.bundle('T5')!.requests.some(request => request.id === 'new-audit-request'), true);
  assert.equal(next.bundle('T5')!.runs.some(run => run.id === 'R8'), true);
  assert.equal(next.bundle('T5')!.task.meta.log.some(log => log.id === 'new-audit-log'), true);
  assert.deepEqual(next.inputsByAttempt('new-audit-attempt'), ['new-audit-input']);
  h.db.prepare("DELETE FROM run_inputs WHERE input_id='new-audit-input'").run();
  const deleted = next.reloadBundles(h.db, ['T5'], 3 as ProjectionVersion).next;
  assert.deepEqual(deleted.inputsByAttempt('new-audit-attempt'), []);
  assert.equal(h.records.bundle('T5'), held);
  assert.equal(held.requests.some(request => request.id === 'new-audit-request'), false);
  const results = sweep(h);
  assert.ok(kinds(results, 'T5').has('records'));
  assert.ok(kinds(results, 'T5').has('derived'));
  // A later repair must read the latest value, rather than publishing the audit's candidate.
  h.db.prepare("UPDATE tasks SET title='Latest repair value',revision=revision+1 WHERE external_id='T5'").run();
  const repair = h.records.reloadBundles(h.db, ['T5'], 4 as ProjectionVersion).next;
  assert.equal(repair.bundle('T5')!.task.meta.title, 'Latest repair value');
});

test('a missing task and schema definitions are discovered by the bounded database cursor', t => {
  const h = fixture(t), uuid = randomUUID();
  h.db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
    SELECT ?,'task',15,p.id,p.id,'Missing synthetic task','active','todo',0,0,NULL,1,t.created_at,t.updated_at
    FROM tasks t JOIN tasks p ON p.external_id='P1' WHERE t.external_id='T14'`).run(uuid);
  const field = { ...h.records.catalog().get('notes')!, id: 'audit_custom', title: 'Audit field', required: false };
  h.db.prepare('INSERT INTO field_defs(id,definition,updated_at) VALUES (?,?,?)').run(field.id, JSON.stringify(field), at);
  for (const [position, id] of [...DEFAULT_SCHEMA, field.id].entries())
    h.db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES ((SELECT id FROM tasks WHERE external_id='P1'),?,?)").run(position, id);
  const results = sweep(h);
  assert.ok(kinds(results, 'T15').has('records'));
  assert.ok(kinds(results, 'P1').has('records'));
  assert.ok(results.some(result => result.reloadKeys.some(key => key.kind === 'field_def' && key.id === field.id)));
  const result = h.records.reloadBundles(h.db, ['T15', 'P1'], 2 as ProjectionVersion, [{ kind: 'field_def', id: field.id }]).next;
  assert.ok(result.catalog().has(field.id));
  assert.equal(result.bundle('T15')!.task.meta.title, 'Missing synthetic task');
  assert.ok(result.schemaOf('P1').fields.includes(field.id));
});

test('derivation of the selected task refreshes a related dependency bundle', t => {
  const h = fixture(t);
  h.db.prepare("INSERT INTO task_dependencies(task_id,after_task_id) VALUES ('T5','T3')").run();
  const records = h.records.reloadBundles(h.db, ['T5'], pv).next;
  const values = new Map(h.values); values.set('T5', deriveTask(records, 'T5'));
  const frame = { ...h.frame, records, derived: (id: string) => values.get(id), projectedSummary: projectedSummaryOf(values) };
  h.db.prepare("UPDATE tasks SET title='Fresh dependency title',revision=revision+1 WHERE external_id='T3'").run();
  const results = sweep(h, frame);
  assert.ok(kinds(results, 'T5').has('derived'));
  assert.ok(kinds(results, 'T3').has('records'));
});

test('sent Request audit reads discover newly received work and changed destination facts from the sender alone', t => {
  const h = fixture(t), held = h.records.sentRequests('T2');
  h.db.prepare("UPDATE requests SET delivery_state='aborted' WHERE id='fixture-request-4'").run();
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id)
    SELECT 'new-sent-audit-request','T14','fixture-placement-14',placement_revision,task_hash,mode,'New synthetic sent work',purpose,author,submitted_at,delivery_state,wait_cycle_id
    FROM requests WHERE id='fixture-request-7'`).run();
  const { resultHead: _, ...receiving } = h.records.run('R7')!;
  h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (8,?,'Synthetic sent work')")
    .run(JSON.stringify({ ...receiving, id: 'R8', task: 'T14', placementId: 'fixture-placement-14', requestId: 'new-sent-audit-request' }));
  const candidate = auditCandidate(h.db, h.records, ['T2'], []);
  const sent = candidate.read(id => candidate.reader.sentRequests(id)).get('T2')!;
  assert.ok(sent.some(request => request.id === 'new-sent-audit-request'));
  assert.equal(sent.find(request => request.id === 'fixture-request-4')!.deliveryState, 'aborted');
  assert.equal(held.some(request => request.id === 'new-sent-audit-request'), false);
  assert.equal(held.find(request => request.id === 'fixture-request-4')!.deliveryState, 'queued');
});

test('coordinator owners without task bundles are audited and can request metadata-only repairs', t => {
  const h = fixture(t), conversation = randomUUID(), message = randomUUID();
  h.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(conversation, at);
  h.db.prepare("INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state) VALUES (?,?,'new','Synthetic coordinator message','instruction','{\"kind\":\"human\"}',?,'queued')").run(message, conversation, at);
  const actual = coordinatorRecord('R8', { requestId: message, conversationId: conversation });
  h.db.prepare('INSERT INTO runs(id,record,prompt) VALUES (8,?,\'Synthetic\')').run(JSON.stringify(actual));
  const results = sweep(h);
  assert.ok(results.some(result => result.reloadKeys.some(key => key.kind === 'conversation' && key.id === conversation)));
  assert.ok(results.some(result => result.reloadKeys.some(key => key.kind === 'person' && key.id === 'coordinator')));
  const records = h.records.reloadBundles(h.db, [], pv, [{ kind: 'conversation', id: conversation }]).next;
  assert.equal(records.conversation(conversation)!.started_at, at);
  h.db.prepare("INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state) VALUES (?,?,'new','Fresh coordinator message','instruction','{\"kind\":\"human\"}',?,'queued')")
    .run(randomUUID(), conversation, at);
  assert.ok(sweep(h, { ...h.frame, records }).some(result => result.reloadKeys.some(key => key.kind === 'conversation')));
});

test('aggregate corruption is detected separately and rebuilt without a contribution delta', t => {
  const h = fixture(t);
  // Deliberately damage a cached ancestor total while leaving every canonical record and contribution unchanged.
  const internal = h.aggregate as unknown as { nodes: { get(id: string): object; set(id: string, value: object): unknown } };
  const node = internal.nodes.get('P1');
  const damaged = Object.assign(Object.create(Object.getPrototypeOf(h.aggregate)), h.aggregate,
    { nodes: internal.nodes.set('P1', { ...node, belowWorking: 901 }) }) as AggregateSnapshot;
  const results = sweep(h, { ...h.frame, aggregate: damaged });
  assert.ok(results.some(result => result.repairs.some(repair => repair.kinds.has('aggregate'))));
  assert.equal(results.some(result => result.repairs.some(repair => repair.kinds.has('records'))), false);
  assert.equal(damaged.workingBelow('P1'), 901, 'audit never repairs a held frame in place');
  const next = repairScreenAggregate(damaged, [{ task: 'T5', kind: 'aggregate' }]).next;
  assert.equal(next.workingBelow('P1'), h.aggregate.workingBelow('P1'));
});

test('audit skips a lagging projection and discards a candidate when the latest floor changes', t => {
  const h = fixture(t), audit = new ProjectionAudit();
  assert.equal(audit.tick(h.db, h.frame, () => 1 as ChangeSeq, { marks: h.marks }).skipped, true);
  let checks = 0;
  const result = audit.tick(h.db, h.frame, () => checks++ === 0 ? seq : 1 as ChangeSeq, { marks: h.marks });
  assert.equal(result.skipped, true);
  assert.deepEqual(result.repairs, []);
  assert.deepEqual(result.reloadKeys, []);
});

test('membership and order damage request their own repair classes', t => {
  const h = fixture(t);
  const internal = h.aggregate as unknown as {
    nodes: { get(id: string): object; set(id: string, value: object): unknown };
    homeOrder: { first(): [unknown, string]; delete(key: unknown): unknown };
  };
  const [key, first] = internal.homeOrder.first();
  const damaged = Object.assign(Object.create(Object.getPrototypeOf(h.aggregate)), h.aggregate, {
    nodes: internal.nodes.set(first, { ...internal.nodes.get(first), live: 0 }),
    homeOrder: internal.homeOrder.delete(key),
  }) as AggregateSnapshot;
  const results = sweep(h, { ...h.frame, aggregate: damaged });
  assert.ok(kinds(results, first).has('membership'));
  assert.ok(kinds(results, first).has('order'));
  assert.equal(results.some(result => result.repairs.some(repair => repair.kinds.has('records'))), false);
});

test('scope-count summaries are audited through one scope rather than whole count materialization', t => {
  const h = fixture(t);
  const internal = h.aggregate as unknown as {
    scopes: { get(id: string): { root: { total: readonly number[] } }; set(id: string, value: object): unknown };
  };
  const totals = internal.scopes.get('root');
  const corrupted = Object.assign(Object.create(Object.getPrototypeOf(totals)), totals,
    { root: { ...totals.root, total: totals.root.total.map(value => value + 100) } });
  const damaged = Object.assign(Object.create(Object.getPrototypeOf(h.aggregate)), h.aggregate,
    { scopes: internal.scopes.set('root', corrupted) }) as AggregateSnapshot;
  // These full materializations must never be called by the audit.
  t.mock.method(Object.getPrototypeOf(h.aggregate), 'counts', () => { throw new Error('Whole count materialization is forbidden'); });
  t.mock.method(Object.getPrototypeOf(h.aggregate), 'page', () => { throw new Error('Whole page materialization is forbidden'); });
  const results = sweep(h, { ...h.frame, aggregate: damaged });
  assert.ok(results.some(result => result.repairs.some(repair => repair.kinds.has('aggregate'))));
  const next = repairScreenAggregate(damaged, [{ task: 'T5', kind: 'aggregate' }]).next;
  assert.deepEqual(next.scopeCounts('root'), h.aggregate.scopeCounts('root'));
});


test('asynchronous audit yields while retaining one snapshot and discards evidence after the floor advances', async t => {
  const h = fixture(t), held = h.records.bundle('T5')!, title = held.task.meta.title;
  let settled = false;
  const pending = new ProjectionAudit().tickAsync(h.root, h.frame, () => seq, { limit: 30, sliceMs: 0, marks: h.marks })
    .finally(() => { settled = true; });
  await nextTurn();
  assert.equal(settled, false, 'other event loop work runs before the audit completes');
  // This silent writer commits after the audit has selected its snapshot, while its read transaction is suspended.
  h.db.prepare("UPDATE tasks SET title='Changed during audit',revision=revision+1 WHERE external_id='T5'").run();
  const beforeWrite = await pending;
  assert.equal(beforeWrite.skipped, false);
  assert.deepEqual(beforeWrite.repairs, [], 'one audit cannot mix pre-write and post-write bundles');
  const afterWrite = await new ProjectionAudit().tickAsync(h.root, h.frame, () => seq, { limit: 30, marks: h.marks });
  assert.ok(afterWrite.repairs.some(repair => repair.task === 'T5' && repair.kinds.has('records')));
  assert.equal(h.records.bundle('T5'), held);
  assert.equal(held.task.meta.title, title);
  let latest = seq;
  const stale = new ProjectionAudit().tickAsync(h.root, h.frame, () => latest, { limit: 30, sliceMs: 0, marks: h.marks });
  await nextTurn();
  latest = 1 as ChangeSeq;
  const discarded = await stale;
  assert.equal(discarded.skipped, true);
  assert.deepEqual(discarded.repairs, []);
  assert.deepEqual(discarded.reloadKeys, []);
});

const emptyPersonal: PersonalProjection = {
  person: { language: 'en', unread: {}, readAt: {}, coordinator: { readAt: null, unread: 0 } },
  presence: { running: 0, waiting: 0, error: 0 },
  host: { version: '0.0.0-test', update: null },
  coordinatorWork: { state: 'idle', unread: 0, running: false },
};
async function ownerFixture(t: TestContext, options: { finished?: string; suppressConsole?: boolean } = {}) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-audit-owner-')));
  const original = createOriginal({ tasks: 14, logs: 28, runs: 7, seed: 'projection-audit-owner' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const observer = openReadPointObserver(root);
  const db = store.connection;
  if (options.finished) store.write(conn => conn.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id=?").run(options.finished));
  if (options.suppressConsole !== false) t.mock.method(console, 'error', () => {});
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const timings: Record<string, unknown>[] = [];
  let settingsVersion = 0, envVersion = 0;
  const fileVersions = new Map<string, string>();
  const runFileVersions = new Map<string, string | null>();
  const baseConfig = emptyWorkspaceRecords(root).load(db, pv, observer.marks());
  const environment = baseConfig.environment();
  const settings = baseConfig.seatSettings();
  const owner = new ProjectionOwner({
    root, generation: 'synthetic-owner', log,
    observations: {
      configuration: () => ({
        environment: { ...environment, writable: envVersion % 2 === 0 },
        settings: { ...settings, contextWindows: { ...settings.contextWindows, [`probe-${settingsVersion}`]: 1000 + settingsVersion } },
      }),
      fileVersion: id => fileVersions.get(id) ?? '',
      runFileVersion: (id: RunId) => runFileVersions.get(id) ?? '',
    },
    personal: async () => emptyPersonal,
    locations: () => ({}),
    published: () => {},
    timing: facts => { timings.push(facts); },
  });
  t.after(async () => { await owner.close(); observer.close(); journal.close(); store.close(); closeWriter(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  await owner.start();
  const tickWith = (frame = owner.current!, limit = 30) => {
    const stats: Record<string, unknown>[] = [];
    const result = new ProjectionAudit().tick(db, frame, () => log.latest, { limit, marks: observer.marks(), timing: facts => stats.push(facts) });
    return { result, timing: stats.at(-1) ?? {} };
  };
  const write = <T = void>(keys: readonly ChangeKey[], mutate: (conn: DatabaseSync) => T) => productWrite(store, keys, mutate);
  const rawWrite = (mutate: (conn: DatabaseSync) => void) => rawControlWrite(root, mutate);
  return {
    root, store, db, observer, log, owner, timings, tickWith, productWrite: write, rawWrite,
    bumpConfig: () => { settingsVersion++; },
    bumpEnvironment: () => { envVersion++; },
    bumpFileVersion: (id: string) => {
      fileVersions.set(id, String(Number(fileVersions.get(id) ?? '0') + 1));
    },
    setRunFileVersion: (id: RunId, version: string | null) => {
      runFileVersions.set(id, version);
    },
  };
}

test('proof-backed audit sweeps cleanly with zero fallbacks and freezes published derived and frozen records', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  const frame = h.owner.current!;
  assert.equal(frame.records.isFrozen('T14'), true);
  assert.ok(frame.proof?.('T5'));
  assert.ok(frame.proof?.('T14'));
  // Published derived values and frozen records are deeply frozen.
  const derivedT5 = frame.projectedSummary('T5')!;
  const frozenT14 = frame.records.frozenBefore('T14')!;
  assert.equal(Object.isFrozen(derivedT5), true);
  assert.equal(Object.isFrozen(derivedT5.row), true);
  assert.throws(() => { (derivedT5.row as unknown as { title: string }).title = 'mutated'; }, TypeError);
  assert.equal(Object.isFrozen(frozenT14), true);
  assert.equal(Object.isFrozen(frozenT14.facts), true);
  assert.throws(() => { (frozenT14.summary as unknown as { title: string }).title = 'mutated'; }, TypeError);

  const { result, timing } = h.tickWith(frame, 30);
  assert.equal(result.skipped, false);
  assert.deepEqual(result.repairs, []);
  assert.deepEqual(result.reloadKeys, []);
  assert.equal(timing.fallbackTasks, 0);
  assert.equal(timing.aggregateFallbacks, 0);
  assert.equal(timing.rederivedTasks, 0);
  assert.equal(timing.c9Checks, 0);
});

test('proof-backed audit detects all 12 mismatch classes without falling back on proof-covered tasks', async t => {
  // 1. Resident DB record change (outside write detected at Stage 1 via data_version, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const records = h.owner.current!.records;
    const residentId = [...records.taskIds()].find(id => !records.isFrozen(id) && records.summary(id)?.kind === 'task')!;
    h.rawWrite(db => db.prepare("UPDATE tasks SET title='Silent resident edit',revision=revision+1 WHERE external_id=?").run(residentId));
    const { result, timing } = h.tickWith();
    assert.equal(result.rebuild, true);
    assert.equal(timing.fallbackTasks, 0);
    await h.owner.catchUp();
    assert.equal(h.owner.current!.records.summary(residentId)?.title, 'Silent resident edit');
  }
  // 2. Frozen DB record change (outside write detected at Stage 1 via data_version, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    h.rawWrite(db => db.prepare("UPDATE tasks SET title='Silent frozen edit',revision=revision+1 WHERE external_id='T14'").run());
    const { result, timing } = h.tickWith();
    assert.equal(result.rebuild, true);
    assert.equal(timing.fallbackTasks, 0);
    await h.owner.catchUp();
    assert.equal(h.owner.current!.records.summary('T14')?.title, 'Silent frozen edit');
  }
  // 3. Replaced published derived value (held-mismatch -> derived, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const base = h.owner.current!;
    const bad = { ...base.projectedSummary('T5')!, row: { ...base.projectedSummary('T5')!.row, title: 'Swapped derived' } };
    const damaged: PublishedFrame = { ...base, projectedSummary: id => id === 'T5' ? bad : base.projectedSummary(id) };
    const { result, timing } = h.tickWith(damaged);
    assert.ok(result.repairs.some(r => r.task === 'T5' && r.kinds.has('derived')));
    assert.equal(timing.fallbackTasks, 0);
  }
  // 4. Replaced frozen record (held-mismatch -> records, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const records = h.owner.current!.records as DatabaseWorkspaceRecords;
    const frozen = records.frozenBefore('T14')!;
    records['frozen'] = records['frozen'].set('T14', { ...frozen, summary: { ...frozen.summary, title: 'Swapped frozen' } });
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === 'T14' && r.kinds.has('records')));
    assert.equal(timing.fallbackTasks, 0);
  }
  // 5. Missing DB task (outside insert detected at Stage 1 via data_version, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const project = h.db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get() as { id: string };
    h.rawWrite(db => db.prepare(`INSERT INTO tasks(id,number,kind,parent_id,project_task_id,title,base_state,hold,lifecycle,revision,created_at,updated_at)
      VALUES (?,99,'task',?,?,'Unannounced task','todo',0,'active',1,?,?)`).run(randomUUID(), project.id, project.id, at, at));
    const { result, timing } = h.tickWith();
    assert.equal(result.rebuild, true);
    assert.equal(timing.fallbackTasks, 0);
    await h.owner.catchUp();
    assert.equal(h.owner.current!.records.summary('T99')?.title, 'Unannounced task');
  }
  // 6. Damaged ancestor aggregate totals (verifyScreenAggregate rejects -> aggregate, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const agg = h.owner.current!.aggregate as unknown as { nodes: { get(id: string): { belowActive: number } } };
    agg.nodes.get('P1').belowActive = 999;
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.kinds.has('aggregate')));
    assert.equal(timing.fallbackTasks, 0);
    assert.equal(timing.aggregateFallbacks, 1);
  }
  // 7. Damaged aggregate scope counts (verifyScreenAggregate rejects -> aggregate, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const agg = h.owner.current!.aggregate as unknown as { scopes: { get(id: string): { root: { total: number[] } } } };
    agg.scopes.get('root').root.total[6] = 999;
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.kinds.has('aggregate')));
    assert.equal(timing.fallbackTasks, 0);
    assert.equal(timing.aggregateFallbacks, 1);
  }
  // 8. Damaged membership (verifyScreenAggregate rejects -> membership, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const agg = h.owner.current!.aggregate as unknown as { members: { get(id: string): { home?: { section: string } } } };
    const target = [...h.owner.current!.records.taskIds()].find(id => agg.members.get(id)?.home?.section && agg.members.get(id)!.home!.section !== 'done')!;
    agg.members.get(target).home!.section = agg.members.get(target).home!.section === 'todo' ? 'doing' : 'todo';
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === target && r.kinds.has('membership')));
    assert.equal(timing.fallbackTasks, 0);
    assert.equal(timing.aggregateFallbacks, 1);
  }
  // 9. Damaged order (verifyScreenAggregate rejects -> order, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    type OrderIdx = { delete(key: unknown): OrderIdx };
    const agg = h.owner.current!.aggregate as unknown as { members: { get(id: string): { order?: unknown } }; homeOrder: OrderIdx };
    const target = [...h.owner.current!.records.taskIds()].find(id => agg.members.get(id)?.order)!;
    agg.homeOrder = agg.homeOrder.delete(agg.members.get(target).order);
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === target && r.kinds.has('order')));
    assert.equal(timing.fallbackTasks, 0);
    assert.equal(timing.aggregateFallbacks, 1);
  }
  // 10. Plan B #1: Corrupted historyNames on a frozen Task (records, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const records = h.owner.current!.records as DatabaseWorkspaceRecords;
    const frozen = records.frozenBefore('T14')!;
    records['frozen'] = records['frozen'].set('T14', {
      ...frozen,
      facts: { ...frozen.facts, historyNames: { ...frozen.facts.historyNames, T14: 'Corrupted history name' } },
    });
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === 'T14' && r.kinds.has('records')));
    assert.equal(timing.fallbackTasks, 0);
  }
  // 11. Plan B #2: Missing edge in a resident reverse index (every-tick verifyReverseIndexes -> records, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const records = h.owner.current!.records as DatabaseWorkspaceRecords;
    const residentId = [...records.taskIds()].find(id => !records.isFrozen(id) && records.summary(id)?.parentId)!;
    const parentId = records.summary(residentId)!.parentId!;
    type Rel = { change(k: string, v: string, s: string, add: boolean): Rel };
    const relations = records['relations'] as unknown as Record<string, Rel>;
    relations.children = relations.children.change(parentId, residentId, `${residentId}:task`, false);
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === residentId && r.kinds.has('records')));
    assert.equal(timing.fallbackTasks, 0);
  }
  // 12. Plan B #3: Published value corruption (held-mismatch for replaced resident bundle, 0 fallbackTasks)
  {
    const h = await ownerFixture(t, { finished: 'T14' });
    const records = h.owner.current!.records as DatabaseWorkspaceRecords;
    const residentId = [...records.taskIds()].find(id => !records.isFrozen(id) && records.summary(id)?.kind === 'task')!;
    const resident = records.residentTaskRecords(residentId)!;
    records['tasks'] = records['tasks'].set(residentId, {
      ...resident,
      bundle: { ...resident.bundle, task: { ...resident.bundle.task, meta: { ...resident.bundle.task.meta, title: 'Corrupted bundle' } } },
    });
    const { result, timing } = h.tickWith();
    assert.ok(result.repairs.some(r => r.task === residentId && r.kinds.has('records')));
    assert.equal(timing.fallbackTasks, 0);
  }
});

test('proof rebuild refreshes stale input tags without auditCandidate fallback and avoids re-derivation on the next sweep', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  // Trigger a config tag change without changing any derived output for frozen T14.
  h.bumpConfig();
  h.log.append([{ kind: 'config', id: 'agents' }]);
  await h.owner.catchUp();
  const frame = h.owner.current!;
  // Manually give T5 a stale proof.shelf so it must hit input-mismatch -> re-derive -> rebuild proof.
  const stale = frame.proof!('T5')!;
  const rebuiltMap = (frame as unknown as { rebuiltProofs: Map<string, typeof stale> }).rebuiltProofs;
  rebuiltMap.set('T5', { ...stale, shelf: {} });

  h.timings.length = 0;
  await h.owner.audit(30);
  const firstAudit = h.timings.find(entry => entry.step === 'projection-audit')!;
  assert.ok(firstAudit);
  assert.equal(firstAudit.repairs, 0);
  assert.equal(firstAudit.fallbackTasks, 0);
  assert.ok(Number(firstAudit.rederivedTasks) >= 1);
  assert.ok(Number(firstAudit.rebuiltProofs) >= 1);

  // Next full sweep uses the rebuilt proof: 0 re-derivations, 0 fallbacks, 0 repairs.
  h.timings.length = 0;
  await h.owner.audit(30);
  const secondAudit = h.timings.find(entry => entry.step === 'projection-audit')!;
  assert.ok(secondAudit);
  assert.equal(secondAudit.repairs, 0);
  assert.equal(secondAudit.fallbackTasks, 0);
  assert.equal(secondAudit.rederivedTasks, 0);
  assert.equal(secondAudit.rebuiltProofs, 0);
  assert.equal(secondAudit.aggregateFallbacks, 0);
});

test('undeclared server writes recover via record_changes on catch-up while outside writes trigger full rebuild via audit data_version', async t => {
  const h = await ownerFixture(t, { suppressConsole: false });
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args); });
  // P7: product write inside controlTransaction that forgot to call touch() -> range declared, delta recovery logs undeclared change.
  h.productWrite([], db => {
    db.prepare("UPDATE tasks SET title='Undeclared product write',revision=revision+1 WHERE external_id='T5'").run();
  });
  h.timings.length = 0;
  await h.owner.catchUp();
  const p7Timing = h.timings.find(entry => entry.step === 'catchUp')!;
  assert.equal(p7Timing.full, false, 'product write with missed touch must recover via delta');
  assert.equal(h.owner.current!.records.summary('T5')?.title, 'Undeclared product write');
  assert.ok(logged.some(args => args[0] === 'Projection recovered undeclared database change'
    && (args[1] as { table?: string; oldPk?: string | null; newPk?: string | null })?.table === 'tasks'));

  // Outside-server direct SQLite write -> Stage 1 detects condition (a) failure via data_version and requests full rebuild immediately.
  h.rawWrite(db => db.prepare("UPDATE tasks SET title='Outside write',revision=revision+1 WHERE external_id='T6'").run());
  const { result, timing } = h.tickWith();
  assert.equal(timing.fallbackTasks, 0);
  assert.equal(result.rebuild, true);
  assert.deepEqual(result.repairs, []);
  assert.deepEqual(result.reloadKeys, []);

  h.timings.length = 0;
  await h.owner.catchUp();
  const outsideTiming = h.timings.find(entry => entry.step === 'catchUp')!;
  assert.equal(outsideTiming.full, true, 'outside-server write must fall back to full rebuild');
  assert.equal(h.owner.current!.records.summary('T6')?.title, 'Outside write');
  assert.ok(logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
    && (args[1] as { reason?: string })?.reason === 'outside-write'));
});

test('C9 mark verifies full bundle on partial update, clears when clean, and catches a partial-read discrepancy', async t => {
  const h = await ownerFixture(t);
  const target = [...h.owner.current!.records.taskIds()].find(id => !h.owner.current!.records.isFrozen(id) && h.owner.current!.records.summary(id)?.kind === 'task')!;
  // Partial update on a resident Task sets its C9 mark.
  h.productWrite([{ kind: 'task', id: target }], db => {
    db.prepare("UPDATE tasks SET title='Partial edit',revision=revision+1 WHERE external_id=?").run(target);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.hasC9Mark?.(target), true);

  // Clean audit runs C9 full-bundle check with 0 fallbackTasks and clears the mark.
  h.timings.length = 0;
  await h.owner.audit(30);
  const firstAudit = h.timings.find(entry => entry.step === 'projection-audit')!;
  assert.equal(firstAudit.repairs, 0);
  assert.equal(firstAudit.fallbackTasks, 0);
  assert.ok(Number(firstAudit.c9Checks) >= 1);
  assert.ok(Number(firstAudit.clearedC9Marks) >= 1);
  assert.equal(h.owner.current!.hasC9Mark?.(target), false);

  // Subsequent sweep runs 0 C9 checks.
  h.timings.length = 0;
  await h.owner.audit(30);
  const secondAudit = h.timings.find(entry => entry.step === 'projection-audit')!;
  assert.equal(secondAudit.c9Checks, 0);
  assert.equal(secondAudit.fallbackTasks, 0);

  // Inject a partial-read discrepancy while C9 mark is set and proof tags still match the mutated bundle,
  // proving that the C9 full-bundle check itself (not proof or record_changes) catches it.
  h.productWrite([{ kind: 'task', id: target }], db => {
    db.prepare("UPDATE tasks SET title='Partial edit 2',revision=revision+1 WHERE external_id=?").run(target);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.hasC9Mark?.(target), true);
  const frame = h.owner.current!;
  const records = frame.records as DatabaseWorkspaceRecords;
  const resident = records.residentTaskRecords(target)!;
  const skewedBundle = { ...resident.bundle, deliverableCount: resident.bundle.deliverableCount + 7 };
  records['tasks'] = records['tasks'].set(target, { ...resident, bundle: skewedBundle });
  // Sync proof.heldRecords to the skewed bundle so proof verification returns 'ok' and ONLY C9 catches it.
  const proof = frame.proof!(target)!;
  const syncedProof = { ...proof, heldRecords: records.heldRecordTag(target)! };
  const fakeFrame: PublishedFrame = { ...frame, proof: id => id === target ? syncedProof : frame.proof?.(id) };
  const { result, timing } = h.tickWith(fakeFrame, 30);
  assert.ok(Number(timing.c9Checks) >= 1);
  assert.equal(timing.fallbackTasks, 0);
  assert.ok(result.repairs.some(r => r.task === target && r.kinds.has('records')));
  assert.equal(result.clearedC9Marks?.has(target) ?? false, false);
});

test('proof tracks seatSettings only for derivations that read it, reuses unaffected Tasks, and ignores environment-only updates', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  // Ensure all cases exist:
  // (1) resident Task with responsible placement (reads seatSettings),
  // (2) resident Task without placement (T88, does not read seatSettings),
  // (3) frozen Task without placement (T89, does not read seatSettings),
  // (4) frozen Task whose responsible placement remained (T14, reads seatSettings -> re-derives cleanly on config change).
  const p1Uuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
  h.productWrite([{ kind: 'task', id: 'T88' }, { kind: 'task', id: 'T89' }], db => {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',88,?,?,'Unplaced resident','active','todo',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), p1Uuid, p1Uuid, at, at);
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',89,?,?,'Unplaced frozen','active','done',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), p1Uuid, p1Uuid, at, at);
  });
  await h.owner.catchUp();

  const initialFrame = h.owner.current!;
  const initialRecords = initialFrame.records as DatabaseWorkspaceRecords;
  const residentWithPlacement = [...initialRecords.taskIds()].find(id =>
    !initialRecords.isFrozen(id) && initialFrame.proof?.(id)?.hasSettings);
  assert.ok(residentWithPlacement, 'expected a resident Task with placement to read seatSettings');
  assert.equal(initialRecords.isFrozen('T88'), false);
  assert.equal(initialFrame.proof?.('T88')?.hasSettings, false,
    'resident Task without placement must not record a settings input');
  assert.equal(initialRecords.isFrozen('T89'), true);
  assert.equal(initialFrame.proof?.('T89')?.hasSettings, false,
    'frozen Task without placement must not record a settings input');
  assert.equal(initialRecords.isFrozen('T14'), true);

  // Changing environment alone keeps the held settings object identity -> 0 proof mismatches.
  h.bumpEnvironment();
  h.log.append([{ kind: 'config', id: 'agents' }]);
  await h.owner.catchUp();
  const envFrame = h.owner.current!;
  assert.equal(
    (envFrame.records as DatabaseWorkspaceRecords).settingsTag(),
    initialRecords.settingsTag(),
  );
  assert.equal(envFrame.projectedSummary(residentWithPlacement), initialFrame.projectedSummary(residentWithPlacement),
    'environment-only config update must reuse even Tasks whose proof includes settings');
  const envAudit = h.tickWith(envFrame, 30);
  assert.equal(envAudit.result.repairs.length, 0);
  assert.equal(envAudit.timing.rederivedTasks, 0);
  assert.equal(envAudit.timing.fallbackTasks, 0);

  // Changing seatSettings re-derives only Tasks whose proof included `settings` and reuses all others.
  const beforeUnplacedResident = envFrame.projectedSummary('T88');
  const beforeUnplacedFrozen = envFrame.projectedSummary('T89');
  h.bumpConfig();
  h.log.append([{ kind: 'config', id: 'agents' }]);
  await h.owner.catchUp();
  const settingsFrame = h.owner.current!;
  const settingsRecords = settingsFrame.records as DatabaseWorkspaceRecords;
  assert.notEqual(settingsRecords.settingsTag(), (envFrame.records as DatabaseWorkspaceRecords).settingsTag());
  for (const id of settingsRecords.taskIds()) {
    const proof = settingsFrame.proof?.(id);
    assert.ok(proof, `expected proof on ${id}`);
    assert.equal(verifyTaskProof(settingsRecords, id, settingsFrame.projectedSummary(id), proof), 'ok',
      `expected proof ok on ${id} after settings change`);
  }
  assert.equal(settingsFrame.projectedSummary('T88'), beforeUnplacedResident,
    'resident Task without settings input must reuse its prior derived object');
  assert.equal(settingsFrame.projectedSummary('T89'), beforeUnplacedFrozen,
    'frozen Task without settings input must reuse its prior derived object');
  const updatedProof = settingsFrame.proof?.(residentWithPlacement);
  assert.ok(updatedProof?.hasSettings);
  assert.equal(updatedProof.settingsTag, settingsRecords.settingsTag(),
    'Task with placement must hold the new settings tag after catch-up');

  // Audit on the published frame needs 0 re-derivations; keeping the old proof on the placed Task catches the stale tag.
  const cleanSettingsAudit = h.tickWith(settingsFrame, 30);
  assert.equal(cleanSettingsAudit.result.repairs.length, 0);
  assert.equal(cleanSettingsAudit.timing.rederivedTasks, 0);
  assert.equal(cleanSettingsAudit.timing.fallbackTasks, 0);

  const staleSettingsProof = {
    ...envFrame.proof!(residentWithPlacement)!,
    heldDerived: settingsFrame.proof!(residentWithPlacement)!.heldDerived,
    heldRecords: settingsFrame.proof!(residentWithPlacement)!.heldRecords,
  };
  const staleSettingsFrame: PublishedFrame = {
    ...settingsFrame,
    proof: id => id === residentWithPlacement ? staleSettingsProof : settingsFrame.proof?.(id),
  };
  const settingsAudit = h.tickWith(staleSettingsFrame, 30);
  assert.equal(settingsAudit.timing.fallbackTasks, 0);
  assert.ok(Number(settingsAudit.timing.rederivedTasks) >= 1);
  assert.ok(Number(settingsAudit.timing.rebuiltProofs) >= 1);
});

test('verifyConversation passes when healthy and flags DB-only Request, missing held Run, and stale conversation row', async t => {
  const h = await ownerFixture(t);
  const convId = randomUUID(), msgId = randomUUID();
  h.productWrite([{ kind: 'conversation', id: convId }, { kind: 'request', id: msgId }, { kind: 'run', id: 'R95' }], db => {
    db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text) VALUES (?,?,\'Initial memo\')').run(convId, at);
    db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES (?,?,'new','Hello','instruction','{"kind":"human"}',?,'queued',1)`).run(msgId, convId, at);
    db.prepare('INSERT INTO runs(id,record,prompt) VALUES (95,?,\'Synthetic\')')
      .run(JSON.stringify(coordinatorRecord('R95', { requestId: msgId, conversationId: convId })));
  });
  await h.owner.catchUp();

  const healthyFrame = h.owner.current!;
  const healthyRecords = healthyFrame.records as DatabaseWorkspaceRecords;
  assert.equal(healthyRecords.verifyConversation(h.db, convId), true);
  const clean = h.tickWith(healthyFrame, 30);
  assert.deepEqual(clean.result.repairs, []);
  assert.deepEqual(clean.result.reloadKeys, []);

  // 1. Stale conversation row in memory (triggers conversation repair without record_changes).
  {
    const records = healthyRecords['fork'](pv, healthyRecords['readPointFacts'].marks);
    records['conversations'] = records['conversations'].set(convId, Object.freeze({ ...records.conversation(convId)!, memo_text: 'Stale memo' }));
    assert.equal(records.verifyConversation(h.db, convId), false);
    const { result } = h.tickWith({ ...healthyFrame, records }, 30);
    assert.ok(result.reloadKeys.some(k => k.kind === 'conversation' && k.id === convId));
    assert.ok(result.reloadKeys.some(k => k.kind === 'person' && k.id === 'coordinator'));
  }

  // 2. Run dropped from held conversationIdentities group (triggers conversation repair).
  {
    const records = healthyRecords['fork'](pv, healthyRecords['readPointFacts'].marks);
    records['conversationIdentities'] = records['conversationIdentities'].change(convId, 'run:R95', 'run:R95', false);
    assert.equal(records.verifyConversation(h.db, convId), false);
    const { result } = h.tickWith({ ...healthyFrame, records }, 30);
    assert.ok(result.reloadKeys.some(k => k.kind === 'conversation' && k.id === convId));
    assert.ok(result.reloadKeys.some(k => k.kind === 'person' && k.id === 'coordinator'));
  }

  // 3. New Request added directly to DB without catch-up (detected by verifyConversation count check too).
  {
    const extraReq = randomUUID();
    h.rawWrite(db => db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES (?,?,'new','Unseen','instruction','{"kind":"human"}',?,'queued',2)`).run(extraReq, convId, at));
    assert.equal(healthyRecords.verifyConversation(h.db, convId), false);
    // Sync readPointFacts.marks past the direct insert so Stage 1 passes and ONLY verifyConversation catches it in tickWith.
    const records = healthyRecords['fork'](pv, h.observer.marks());
    const { result } = h.tickWith({ ...healthyFrame, records }, 30);
    assert.ok(result.reloadKeys.some(k => k.kind === 'conversation' && k.id === convId));
    assert.ok(result.reloadKeys.some(k => k.kind === 'person' && k.id === 'coordinator'));
  }

  // 4. Unreadable coordinator Run (present in runErrors, absent from runs) keeps verifyConversation healthy.
  {
    h.productWrite([{ kind: 'run', id: 'R96' }], db => {
      db.prepare('INSERT INTO runs(id,record,prompt) VALUES (96,?,\'Synthetic\')')
        .run(JSON.stringify({ id: 'R96', role: 'coordinator', task: null, conversationId: convId, requestId: msgId, placementId: null, caller: null, attempt: 1, state: 'corrupted_state' }));
    });
    await h.owner.catchUp();
    const frameWithBadRun = h.owner.current!;
    const recordsWithBadRun = frameWithBadRun.records as DatabaseWorkspaceRecords;
    assert.equal(recordsWithBadRun.run('R96'), undefined);
    assert.equal(recordsWithBadRun['runErrors'].has('R96'), true);
    assert.equal(recordsWithBadRun.verifyConversation(h.db, convId), true);
    const audit = h.tickWith(frameWithBadRun, 30);
    assert.deepEqual(audit.result.reloadKeys, []);
    // Dropping the error entry too makes verifyConversation reject the missing Run.
    const dropped = recordsWithBadRun['fork'](pv, recordsWithBadRun['readPointFacts'].marks);
    dropped['runErrors'] = dropped['runErrors'].delete('R96');
    assert.equal(dropped.verifyConversation(h.db, convId), false);
  }
});

test('freezing a Task without re-deriving preserves prior proof tags so missed inputs stay detectable', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  // Keep T14 resident (unfrozen) while holding a valid derivation proof.
  await h.owner.catchUp(false, new Set(['T14']));
  const residentFrame = h.owner.current!;
  assert.equal(residentFrame.records.isFrozen('T14'), false);
  const prior = residentFrame.proof?.('T14');
  assert.ok(prior, 'expected proof on resident T14');
  let staleTarget: { kind: 'part'; task: string; part: string } | { kind: 'field'; task: string; field: string } | undefined;
  forEachProofInput(prior, {
    taskPart: (task, part) => { if (!staleTarget) staleTarget = { kind: 'part', task, part }; },
    taskSummaryField: (task, field) => { if (!staleTarget) staleTarget = { kind: 'field', task, field }; },
  });
  assert.ok(staleTarget, 'expected T14 proof to include a part or summaryField input (e.g. parent task)');
  const targetInput: { kind: 'part'; task: string; part: string } | { kind: 'field'; task: string; field: string } = staleTarget;

  // Simulate a missed derivation via ProofRecorder itself so no test relies on the flat proof layout.
  const staleTag = {};
  const expectedStaleTag = targetInput.kind === 'part' ? staleTag : recordVersionOf(staleTag);
  const recorder = new ProofRecorder('T14');
  const realRecords = residentFrame.records as DatabaseWorkspaceRecords;
  deriveTask(new DerivationReader(realRecords).recordingInto(recorder), 'T14');
  const staleRecords = new Proxy(realRecords, {
    get(target, prop, receiver) {
      if (prop === 'partTag' && targetInput.kind === 'part') {
        const expectedPart = targetInput.part;
        return (task: string, part: string) =>
          task === targetInput.task && part === expectedPart ? staleTag : target.partTag(task, part as never);
      }
      if (prop === 'summary' && targetInput.kind === 'field') {
        const expectedField = targetInput.field;
        return (task: string) => {
          const summary = target.summary(task);
          return summary && task === targetInput.task ? { ...summary, [expectedField]: staleTag } : summary;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const staleProof = recorder.finalize(staleRecords, residentFrame.projectedSummary('T14'));
  const internalFrame = (h.owner as unknown as { frame: { proofs: { set(id: string, value: typeof staleProof): unknown } } }).frame;
  internalFrame.proofs = internalFrame.proofs.set('T14', staleProof) as typeof internalFrame.proofs;

  // Trigger an unrelated write so T14 is frozen via keepSuccess without being re-derived.
  const ancestors = new Set(residentFrame.records.ancestors('T14'));
  const unrelated = [...residentFrame.records.taskIds()].find(id =>
    id !== 'T14' && !ancestors.has(id) && residentFrame.records.summary(id)?.kind === 'task')!;
  assert.ok(unrelated, 'expected an unrelated task');
  h.productWrite([{ kind: 'task', id: unrelated }], db => {
    db.prepare("UPDATE tasks SET title='Unrelated update' WHERE external_id=?").run(unrelated);
  });
  await h.owner.catchUp();

  const frozenFrame = h.owner.current!;
  assert.equal(frozenFrame.records.isFrozen('T14'), true);
  const frozenProof = frozenFrame.proof?.('T14');
  assert.ok(frozenProof, 'expected proof on frozen T14');
  let preserved = false;
  forEachProofInput(frozenProof, {
    taskPart: (_task, _part, tag) => { if (tag === expectedStaleTag) preserved = true; },
    taskSummaryField: (_task, _field, tag) => { if (tag === expectedStaleTag) preserved = true; },
  });
  assert.equal(preserved, true);
  assert.equal(
    verifyTaskProof(frozenFrame.records as DatabaseWorkspaceRecords, 'T14', frozenFrame.projectedSummary('T14'), frozenProof),
    'input-mismatch',
  );
  const audit = h.tickWith(frozenFrame, 30);
  assert.equal(audit.timing.fallbackTasks, 0);
  assert.ok(Number(audit.timing.rederivedTasks) >= 1);
  assert.ok(Number(audit.timing.rebuiltProofs) >= 1);
});

test('ordinary writes keep every Task proof ok without triggering audit re-derivations', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  const p1Uuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
  const t5Uuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='T5'").get()!.id);
  const assertAllProofsOk = (step: string) => {
    const frame = h.owner.current!;
    const records = frame.records as DatabaseWorkspaceRecords;
    for (const id of records.taskIds()) {
      const proof = frame.proof?.(id);
      assert.ok(proof, `${step}: missing proof for ${id}`);
      const verdict = verifyTaskProof(records, id, frame.projectedSummary(id), proof);
      if (verdict !== 'ok') {
        const reasons: unknown[] = [];
        forEachProofInput(proof, {
          runErrors: tag => { if (records.runErrorsTag() !== tag) reasons.push('runErrors'); },
          shelf: tag => { if (records.shelfTag() !== tag) reasons.push('shelf'); },
          taskPart: (task, part, tag) => { if (records.partTag(task, part) !== tag) reasons.push(['part', task, part]); },
          taskSummaryField: (task, field, tag) => {
            const raw = records.summary(task)?.[field];
            const actual = typeof raw === 'object' && raw !== null ? recordVersionOf(raw) : raw;
            if (actual !== tag) reasons.push(['summaryField', task, field]);
          },
          run: (run, tag) => { if (records.runTag(run) !== tag) reasons.push(['run', run]); },
          runByRequest: (request, expected) => {
            if (records.residentRunByRequest(request) !== expected) reasons.push(['runByRequest', request]);
          },
          owner: (index, key, expectedOwner, frozenTag) => {
            const resident = records.residentOwner(index, key);
            if (resident !== expectedOwner
              && !(expectedOwner && frozenTag && records.isFrozen(expectedOwner) && records.heldRecordTag(expectedOwner) === frozenTag)) {
              reasons.push(['owner', index, key]);
            }
          },
          settings: tag => { if (records.settingsTag() !== tag) reasons.push(['settings']); },
        });
        assert.equal(verdict, 'ok', `${step}: Task ${id} proof verdict was ${verdict}; reasons=${JSON.stringify(reasons)}`);
      }
    }
    const sweep = h.tickWith(frame, 50);
    assert.equal(sweep.result.repairs.length, 0, `${step}: expected 0 repairs`);
    assert.equal(sweep.timing.rederivedTasks, 0, `${step}: expected 0 audit re-derivations`);
    assert.equal(sweep.timing.fallbackTasks, 0, `${step}: expected 0 audit fallbacks`);
  };
  const step = async (label: string, keys: readonly ChangeKey[], mutate: (db: DatabaseSync) => void) => {
    h.timings.length = 0;
    h.productWrite(keys, mutate);
    await h.owner.catchUp();
    const catchUpTiming = h.timings.find(entry => entry.step === 'catchUp');
    assert.ok(catchUpTiming, `${label}: expected catchUp timing`);
    assert.equal(catchUpTiming.full, false, `${label}: ordinary write must stay in delta mode (full=false)`);
    assertAllProofsOk(label);
  };

  assertAllProofsOk('initial');

  // 1. Add parent Task T80, resident child T81, frozen child T82, and frozen grandchild T83 under P1.
  const t80Uuid = randomUUID(), t81Uuid = randomUUID(), t82Uuid = randomUUID(), t83Uuid = randomUUID();
  await step('add parent T80', [{ kind: 'task', id: 'T80' }], db => {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',80,?,?,'Parent work','active','todo',0,0,NULL,NULL,1,?,?)`).run(t80Uuid, p1Uuid, p1Uuid, at, at);
  });
  await step('add child T81', [{ kind: 'task', id: 'T81' }], db => {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',81,?,?,'Child work','active','todo',0,0,NULL,NULL,1,?,?)`).run(t81Uuid, t80Uuid, p1Uuid, at, at);
  });
  await step('add frozen child T82 and frozen grandchild T83', [{ kind: 'task', id: 'T82' }, { kind: 'task', id: 'T83' }], db => {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',82,?,?,'Frozen child','active','done',0,0,NULL,NULL,1,?,?)`).run(t82Uuid, t80Uuid, p1Uuid, at, at);
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',83,?,?,'Frozen grandchild','active','done',0,0,NULL,NULL,1,?,?)`).run(t83Uuid, t81Uuid, p1Uuid, at, at);
  });
  assert.equal(h.owner.current!.records.isFrozen('T82'), true);
  assert.equal(h.owner.current!.records.isFrozen('T83'), true);

  // 2. Parent-only and project-only field changes that do not alter descendant derivations.
  await step('parent T80 state only', [{ kind: 'task', id: 'T80' }], db => {
    db.prepare("UPDATE tasks SET base_state='doing', revision=revision+1 WHERE id=?").run(t80Uuid);
  });
  await step('parent T80 hold on', [{ kind: 'task', id: 'T80' }], db => {
    db.prepare('UPDATE tasks SET hold=1, revision=revision+1 WHERE id=?').run(t80Uuid);
  });
  await step('parent T80 hold off', [{ kind: 'task', id: 'T80' }], db => {
    db.prepare('UPDATE tasks SET hold=0, revision=revision+1 WHERE id=?').run(t80Uuid);
  });
  await step('parent T80 file observation only', [{ kind: 'files', id: 'T80' }], () => {
    h.bumpFileVersion('T80');
  });
  await step('project P1 file observation only', [{ kind: 'files', id: 'P1' }], () => {
    h.bumpFileVersion('P1');
  });
  await step('project P1 color only', [{ kind: 'task', id: 'P1' }], db => {
    const currentColor = h.owner.current!.records.summary('P1')?.color;
    const nextColor = currentColor === '#f59e0b' ? '#3b82f6' : '#f59e0b';
    db.prepare(`UPDATE tasks SET settings=json(?), revision=revision+1 WHERE id=?`).run(JSON.stringify({ color: nextColor }), p1Uuid);
  });

  // 3. State transitions + facts-only update (task_values).
  await step('start T81', [{ kind: 'task', id: 'T81' }], db => {
    db.prepare("UPDATE tasks SET base_state='doing', revision=revision+1 WHERE id=?").run(t81Uuid);
  });
  await step('update facts only (task_values)', [{ kind: 'task_value', id: 'T80' }], db => {
    db.prepare(`INSERT OR REPLACE INTO task_values(task_id,field_id,value) VALUES (?,'notes','"Parent facts"')`).run(t80Uuid);
  });

  // 3. Child starts and stops a Run (parent lists/unlists working child).
  const agentId = 'proof-agent-1';
  h.productWrite([], db => {
    db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run(agentId, at);
  });
  await step('assign placement + start Run on child T81', [
    { kind: 'placement', id: 'proof-pl-81' },
    { kind: 'request', id: 'proof-req-81' },
    { kind: 'run', id: 'R81' },
  ], db => {
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
      VALUES ('proof-pl-81','T81',?,'default',1,1,?)`).run(agentId, at);
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES ('proof-req-81','T81','proof-pl-81',1,'h1','new','Work','instruction','{"kind":"human"}',?,'queued')`).run(at);
    const { resultHead: _, ...sampleRun } = (h.owner.current!.records as DatabaseWorkspaceRecords).run('R4')!;
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (81,?,'Child run')")
      .run(JSON.stringify({ ...sampleRun, id: 'R81', task: 'T81', placementId: 'proof-pl-81', requestId: 'proof-req-81', state: 'running', ended_at: null, exit: null, caller: null }));
  });
  await step('finish Run on child T81', [{ kind: 'run', id: 'R81' }], db => {
    db.prepare("UPDATE runs SET record=json_set(record,'$.state','succeeded','$.ended_at',?,'$.exit',json('{\"code\":0,\"signal\":null}')), result='Done', result_state='present' WHERE id=81").run(at);
  });

  // 4. Add a log entry to the parent Task T80 (children read parent summary, not parent log).
  await step('append log entry on parent T80', [{ kind: 'log', id: 'proof-parent-log' }], db => {
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,0,?)').run(
      'proof-parent-log', t80Uuid,
      JSON.stringify({ id: 'proof-parent-log', kind: 'reported', at, actor: { kind: 'human' }, title: 'Parent log', description: 'Parent note', fromState: null, toState: null }),
    );
  });

  // 5. Reference another Task (T81 asks parent T80 and depends on T5) and append unrelated log entries to T80 and T5.
  await step('add question on T81 to T80 and dependency on T5', [{ kind: 'log', id: 'proof-q-log' }, { kind: 'task', id: 'T81' }], db => {
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,0,?)').run(
      'proof-q-log', t81Uuid,
      JSON.stringify({ id: 'proof-q-log', kind: 'asked', at, actor: { kind: 'placement', placementId: 'proof-pl-81' }, askedTo: 'T80', decide: [{ title: 'Option A' }], title: 'Need input', description: 'Details', fromState: null, toState: null }),
    );
    db.prepare('INSERT INTO task_dependencies(task_id,after_task_id) VALUES (?,?)').run('T81', 'T5');
  });
  await step('append unrelated log entry on referenced Task T5', [{ kind: 'log', id: 'proof-ref-log' }], db => {
    const nextOrdinal = Number(db.prepare('SELECT coalesce(max(ordinal), -1) + 1 AS n FROM task_log WHERE task_id=?').get(t5Uuid)!.n);
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run(
      'proof-ref-log', t5Uuid, nextOrdinal,
      JSON.stringify({ id: 'proof-ref-log', kind: 'reported', at, actor: { kind: 'human' }, title: 'Ref log', description: 'Unrelated entry', fromState: null, toState: null }),
    );
  });
  await step('append another unrelated log entry on question destination T80', [{ kind: 'log', id: 'proof-parent-log-2' }], db => {
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,1,?)').run(
      'proof-parent-log-2', t80Uuid,
      JSON.stringify({ id: 'proof-parent-log-2', kind: 'reported', at, actor: { kind: 'human' }, title: 'Parent log 2', description: 'More notes', fromState: null, toState: null }),
    );
  });

  // 6. Reparent T81 under P1, transition to done, then delete T81 and T80.
  await step('reparent T81 under P1', [{ kind: 'task', id: 'T81' }], db => {
    db.prepare('UPDATE tasks SET parent_id=?, revision=revision+1 WHERE id=?').run(p1Uuid, t81Uuid);
  });
  await step('complete T81 and T80', [{ kind: 'task', id: 'T81' }, { kind: 'task', id: 'T80' }], db => {
    db.prepare("UPDATE tasks SET base_state='done', revision=revision+1 WHERE id IN (?,?)").run(t81Uuid, t80Uuid);
  });
  await step('delete T81 and T80 (lifecycle=deleted)', [{ kind: 'task', id: 'T81' }, { kind: 'task', id: 'T80' }], db => {
    db.prepare("UPDATE tasks SET lifecycle='deleted', revision=revision+1 WHERE id IN (?,?)").run(t81Uuid, t80Uuid);
  });

  // Confirm a full audit sweep sees 0 re-derivations and 0 repairs.
  const sweepAudit = h.tickWith(h.owner.current!, 50);
  assert.equal(sweepAudit.result.repairs.length, 0);
  assert.equal(sweepAudit.timing.rederivedTasks, 0);
  assert.equal(sweepAudit.timing.fallbackTasks, 0);
});

test('same compares Sets deeply for object members without false mismatches', () => {
  const shared = { id: 'shared', nested: [1, 2] };
  assert.equal(same(new Set(['a', 'b']), new Set(['b', 'a'])), true);
  assert.equal(same(new Set(['a', 'b']), new Set(['a', 'c'])), false);
  assert.equal(same(new Set([{ id: 1 }, { id: 2 }]), new Set([{ id: 2 }, { id: 1 }])), true);
  assert.equal(same(new Set([shared, { id: 2 }]), new Set([shared, { id: 2 }])), true);
  assert.equal(same(new Set([{ id: 1 }, { id: 1 }]), new Set([{ id: 1 }, { id: 2 }])), false);
  assert.equal(same(new Set([{ id: 1 }]), new Set([{ id: 2 }])), false);
});

test('proof round-trip records summary spread and closingReturnOwner inputs and flags any single changed input', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  h.productWrite([{ kind: 'task', id: 'T5' }, { kind: 'task', id: 'T14' }], db => {
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
      SELECT 'proof-pl-t14','T14',agent_id,profile_key,0,1,started_at,? FROM placements WHERE task_id='T5' LIMIT 1`).run(at);
    const t5Placement = String(db.prepare("SELECT placement_id FROM requests WHERE id='fixture-request-4'").get()!.placement_id);
    db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('proof-wc-t5','T5',?)").run(at);
    db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('proof-wc-t14','T14',?)").run(at);
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'proof-close-res',task_id,placement_id,placement_revision,task_hash,'proof-wc-t5',mode,'Res close','instruction',?,submitted_at,'aborted'
      FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: t5Placement }));
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'proof-close-frz','T14','proof-pl-t14',1,task_hash,'proof-wc-t14',mode,'Frz close','instruction',?,submitted_at,'aborted'
      FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'proof-pl-t14' }));
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'proof-close-open',task_id,placement_id,placement_revision,task_hash,'proof-wc-t5',mode,'Open','instruction',?,submitted_at,'aborted'
      FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: t5Placement }));
    db.prepare(`INSERT INTO returns(id,to_task_id,outcome,request_id,created_at)
      VALUES ('proof-ret-res','T5','succeeded','proof-close-res',?)`).run(at);
    db.prepare(`INSERT INTO returns(id,to_task_id,outcome,request_id,created_at)
      VALUES ('proof-ret-frz','T14','succeeded','proof-close-frz',?)`).run(at);
    db.prepare(`INSERT INTO return_resolutions(return_id,reason,at) VALUES ('proof-ret-frz','seat_finished',?)`).run(at);
  });
  await h.owner.catchUp();

  const baseFrame = h.owner.current!;
  const baseRecords = baseFrame.records as DatabaseWorkspaceRecords;
  assert.equal(baseRecords.isFrozen('T14'), true);
  assert.equal(baseRecords.isFrozen('T5'), false);
  assert.equal(baseRecords.residentOwner('closingReturnOwner', 'proof-close-frz'), undefined,
    'frozen self-owned closing return must rely on frozenTag verification');

  // Record a synthetic derivation on T6 that spreads P1's summary and queries all three closingReturnOwner cases.
  const recorder = new ProofRecorder('T6');
  const reader = new DerivationReader(baseRecords, undefined, undefined, undefined, undefined, recorder);
  const spread = withFrozenReads(() => {
    const copy = { ...reader.summary('P1')! };
    assert.equal(reader.closedRequest('proof-close-res'), true);
    assert.equal(reader.closedRequest('proof-close-frz'), true);
    assert.equal(reader.closedRequest('proof-close-open'), false);
    return copy;
  });
  assert.equal(spread.id, 'P1');
  const heldDerived = baseFrame.projectedSummary('T6');
  const proof = recorder.finalize(baseRecords, heldDerived);
  assert.equal(verifyTaskProof(baseRecords, 'T6', heldDerived, proof), 'ok');

  // 1. Changing a field read through summary spread (P1 color) invalidates the proof.
  {
    const nextColor = baseRecords.summary('P1')?.color === '#f59e0b' ? '#3b82f6' : '#f59e0b';
    h.productWrite([{ kind: 'task', id: 'P1' }], db => {
      db.prepare('UPDATE tasks SET settings=json(?), revision=revision+1 WHERE external_id=?').run(JSON.stringify({ color: nextColor }), 'P1');
    });
    await h.owner.catchUp();
    assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', heldDerived, proof), 'input-mismatch');
  }

  // Re-anchor proof on the updated frame and verify each closingReturnOwner mutation individually.
  const anchorFrame = h.owner.current!;
  const anchorRecords = anchorFrame.records as DatabaseWorkspaceRecords;
  const anchorDerived = anchorFrame.projectedSummary('T6');
  const recordClose = (request: string, expected: boolean) => {
    const rec = new ProofRecorder('T6');
    const r = new DerivationReader(anchorRecords, undefined, undefined, undefined, undefined, rec);
    assert.equal(withFrozenReads(() => r.closedRequest(request)), expected);
    const p = rec.finalize(anchorRecords, anchorDerived);
    assert.equal(verifyTaskProof(anchorRecords, 'T6', anchorDerived, p), 'ok');
    return p;
  };
  const openProof = recordClose('proof-close-open', false);
  const residentProof = recordClose('proof-close-res', true);
  const frozenProof = recordClose('proof-close-frz', true);

  // 2. Closing an open request invalidates openProof while leaving the others intact.
  h.productWrite([{ kind: 'return', id: 'proof-ret-open' }], db => {
    db.prepare(`INSERT INTO returns(id,to_task_id,outcome,request_id,created_at)
      VALUES ('proof-ret-open','T5','succeeded','proof-close-open',?)`).run(at);
  });
  await h.owner.catchUp();
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', anchorDerived, openProof), 'input-mismatch');
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', anchorDerived, frozenProof), 'ok');

  // 3. Removing a resident closing return invalidates residentProof.
  h.productWrite([{ kind: 'return', id: 'proof-ret-res' }], db => {
    db.prepare("DELETE FROM returns WHERE id='proof-ret-res'").run();
  });
  await h.owner.catchUp();
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', anchorDerived, residentProof), 'input-mismatch');

  // 4. Deleting the frozen closing return (and keeping T14 frozen) invalidates frozenProof via frozenTag/resident mismatch.
  h.productWrite([{ kind: 'return', id: 'proof-ret-frz' }], db => {
    db.prepare("DELETE FROM return_resolutions WHERE return_id='proof-ret-frz'").run();
    db.prepare("DELETE FROM returns WHERE id='proof-ret-frz'").run();
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.records.isFrozen('T14'), true);
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', anchorDerived, frozenProof), 'input-mismatch');

  // 5. Reading closings on a frozen Task verifies against its frozen tag and invalidates when its log changes.
  const closingsFrame = h.owner.current!;
  const closingsRecords = closingsFrame.records as DatabaseWorkspaceRecords;
  const closingsDerived = closingsFrame.projectedSummary('T6');
  const closingsRec = new ProofRecorder('T6');
  const closingsReader = new DerivationReader(closingsRecords, undefined, undefined, undefined, undefined, closingsRec);
  assert.ok(Array.isArray(withFrozenReads(() => closingsReader.taskFact('T14', 'closings'))));
  const closingsProof = closingsRec.finalize(closingsRecords, closingsDerived);
  assert.equal(verifyTaskProof(closingsRecords, 'T6', closingsDerived, closingsProof), 'ok');

  h.productWrite([{ kind: 'task', id: 'T14' }], db => {
    const uuid = String(db.prepare("SELECT id FROM tasks WHERE external_id='T14'").get()!.id);
    const ordinal = Number(db.prepare('SELECT coalesce(max(ordinal),-1)+1 AS n FROM task_log WHERE task_id=?').get(uuid)!.n);
    db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run(
      'proof-t14-log', uuid, ordinal,
      JSON.stringify({ id: 'proof-t14-log', kind: 'reported', at, actor: { kind: 'human' }, fromState: null, toState: null, title: 'Log edit', description: null }),
    );
  });
  await h.owner.catchUp();
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', closingsDerived, closingsProof), 'input-mismatch');
});

test('omitted self-guarded runByRequest and closingReturnOwner inputs still fail proof via heldRecords', async t => {
  const h = await ownerFixture(t);
  const sampleRun = (h.owner.current!.records as DatabaseWorkspaceRecords).run('R4')!;
  const { resultHead: _, ...runTemplate } = sampleRun;
  const t5Placement = String(h.db.prepare("SELECT id FROM placements WHERE task_id='T5' LIMIT 1").get()!.id);
  const t6Placement = String(h.db.prepare("SELECT id FROM placements WHERE task_id='T6' LIMIT 1").get()!.id);

  // Set up:
  // - omit-req-open: T5 -> T6 with attempt 0 Run R91 and no closing return (in T5's unclosedSent).
  // - omit-req-no-run: T6-addressed Request with no Run yet.
  // - omit-req-self-closed: T5 -> T5 with closing return owned by T5 itself.
  h.productWrite([
    { kind: 'wait_cycle', id: 'omit-wc-t5' },
    { kind: 'request', id: 'omit-req-caller' },
    { kind: 'request', id: 'omit-req-open' },
    { kind: 'request', id: 'omit-req-no-run' },
    { kind: 'request', id: 'omit-req-self-closed' },
    { kind: 'run', id: 'R90' },
    { kind: 'run', id: 'R91' },
    { kind: 'return', id: 'omit-ret-self' },
  ], db => {
    db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('omit-wc-t5','T5',?)").run(at);
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'omit-req-caller','T5',?,1,task_hash,NULL,mode,'Caller','instruction','{"kind":"human"}',submitted_at,'queued'
      FROM requests WHERE id='fixture-request-4'`).run(t5Placement);
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (90,?,'Caller')").run(JSON.stringify({
      ...runTemplate, id: 'R90', task: 'T5', placementId: t5Placement, requestId: 'omit-req-caller', caller: null,
    }));
    const t5Author = JSON.stringify({ kind: 'placement', placementId: t5Placement });
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'omit-req-open','T6',?,1,task_hash,'omit-wc-t5',mode,'Open sent','instruction',?,submitted_at,'queued'
      FROM requests WHERE id='fixture-request-4'`).run(t6Placement, t5Author);
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (91,?,'Receiver')").run(JSON.stringify({
      ...runTemplate, id: 'R91', task: 'T6', placementId: t6Placement, requestId: 'omit-req-open', caller: { run: 'R90' },
    }));
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'omit-req-no-run','T6',?,1,task_hash,NULL,mode,'No run yet','instruction','{"kind":"human"}',submitted_at,'queued'
      FROM requests WHERE id='fixture-request-4'`).run(t6Placement);
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'omit-req-self-closed','T5',?,1,task_hash,'omit-wc-t5',mode,'Self closed','instruction',?,submitted_at,'queued'
      FROM requests WHERE id='fixture-request-4'`).run(t5Placement, t5Author);
    db.prepare("INSERT INTO returns(id,to_task_id,outcome,request_id,created_at) VALUES ('omit-ret-self','T5','succeeded','omit-req-self-closed',?)").run(at);
  });
  await h.owner.catchUp();

  const collectKeys = (proof: ReturnType<ProofRecorder['finalize']>) => {
    const runByRequest = new Set<string>();
    const closingReturnOwner = new Set<string>();
    forEachProofInput(proof, {
      runByRequest: request => { runByRequest.add(request); },
      owner: (index, key) => { if (index === 'closingReturnOwner') closingReturnOwner.add(key); },
    });
    return { runByRequest, closingReturnOwner };
  };
  const recordFor = (taskId: string, read: (r: DerivationReader) => void) => {
    const frame = h.owner.current!;
    const records = frame.records as DatabaseWorkspaceRecords;
    const derived = frame.projectedSummary(taskId);
    const rec = new ProofRecorder(taskId);
    const reader = new DerivationReader(records, undefined, undefined, undefined, undefined, rec);
    withFrozenReads(() => read(reader));
    const proof = rec.finalize(records, derived);
    assert.equal(verifyTaskProof(records, taskId, derived, proof), 'ok');
    return { proof, derived };
  };

  // T6: self-owned runByRequest with an existing Run is omitted; missing-Run runByRequest and parent-owned closingReturnOwner are retained.
  const t6NoRun = recordFor('T6', r => { assert.equal(r.runByRequest('omit-req-no-run'), undefined); });
  const t6OpenRun = recordFor('T6', r => { assert.equal(r.runByRequest('omit-req-open'), 'R91'); });
  const t6OtherClose = recordFor('T6', r => { assert.equal(r.closedRequest('omit-req-open'), false); });
  assert.equal(collectKeys(t6NoRun.proof).runByRequest.has('omit-req-no-run'), true);
  assert.equal(collectKeys(t6OpenRun.proof).runByRequest.has('omit-req-open'), false);
  assert.equal(collectKeys(t6OtherClose.proof).closingReturnOwner.has('omit-req-open'), true);

  // T5: caller-owned unclosed and self-owned closingReturnOwner are omitted, while child runByRequest (to T6) is retained.
  const t5UnclosedClose = recordFor('T5', r => { assert.equal(r.closedRequest('omit-req-open'), false); });
  const t5SelfClose = recordFor('T5', r => { assert.equal(r.closedRequest('omit-req-self-closed'), true); });
  const t5OtherRun = recordFor('T5', r => { assert.equal(r.runByRequest('omit-req-open'), 'R91'); });
  assert.equal(collectKeys(t5UnclosedClose.proof).closingReturnOwner.has('omit-req-open'), false);
  assert.equal(collectKeys(t5SelfClose.proof).closingReturnOwner.has('omit-req-self-closed'), false);
  assert.equal(collectKeys(t5OtherRun.proof).runByRequest.has('omit-req-open'), true);

  // 1. Inserting a Run for the retained missing-Run Request still invalidates T6 cleanly.
  h.timings.length = 0;
  h.productWrite([{ kind: 'run', id: 'R92' }], db => {
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (92,?,'First run')").run(JSON.stringify({
      ...runTemplate, id: 'R92', task: 'T6', placementId: t6Placement, requestId: 'omit-req-no-run', caller: null,
    }));
  });
  await h.owner.catchUp();
  assert.equal(h.timings.find(entry => entry.step === 'catchUp')?.full, false);
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', t6NoRun.derived, t6NoRun.proof), 'held-mismatch');
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', h.owner.current!.projectedSummary('T6'), h.owner.current!.proof!('T6')!), 'ok');

  // 2. Inserting a retry Run (attempt 1) for omitted self-addressed Request invalidates T6 via heldRecords.
  const t6BeforeRetry = recordFor('T6', r => { assert.equal(r.runByRequest('omit-req-open'), 'R91'); });
  assert.equal(collectKeys(t6BeforeRetry.proof).runByRequest.has('omit-req-open'), false);
  h.timings.length = 0;
  h.productWrite([{ kind: 'run', id: 'R93' }], db => {
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (93,?,'Retry')").run(JSON.stringify({
      ...runTemplate, id: 'R93', task: 'T6', placementId: t6Placement, requestId: 'omit-req-open',
      firstRunId: 'R91', attempt: 1, caller: { run: 'R90' },
    }));
  });
  await h.owner.catchUp();
  assert.equal(h.timings.find(entry => entry.step === 'catchUp')?.full, false);
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', t6BeforeRetry.derived, t6BeforeRetry.proof), 'held-mismatch');
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T6', h.owner.current!.projectedSummary('T6'), h.owner.current!.proof!('T6')!), 'ok');

  // 3. Closing T5's sent Request invalidates parent T5 via heldRecords, while child T6 keeps its heldRecordTag and fails via input-mismatch.
  const t5BeforeClose = recordFor('T5', r => { assert.equal(r.closedRequest('omit-req-open'), false); });
  const t6BeforeClose = recordFor('T6', r => { assert.equal(r.closedRequest('omit-req-open'), false); });
  const t6TagBeforeClose = (h.owner.current!.records as DatabaseWorkspaceRecords).heldRecordTag('T6');
  assert.equal(collectKeys(t5BeforeClose.proof).closingReturnOwner.has('omit-req-open'), false);
  assert.equal(collectKeys(t6BeforeClose.proof).closingReturnOwner.has('omit-req-open'), true);
  h.timings.length = 0;
  h.productWrite([{ kind: 'return', id: 'omit-ret-open' }], db => {
    db.prepare("INSERT INTO returns(id,to_task_id,outcome,request_id,created_at) VALUES ('omit-ret-open','T5','succeeded','omit-req-open',?)").run(at);
  });
  await h.owner.catchUp();
  assert.equal(h.timings.find(entry => entry.step === 'catchUp')?.full, false);
  const afterStep3 = h.owner.current!;
  const afterStep3Records = afterStep3.records as DatabaseWorkspaceRecords;
  assert.equal(afterStep3Records.heldRecordTag('T6'), t6TagBeforeClose);
  assert.equal(verifyTaskProof(afterStep3Records, 'T5', t5BeforeClose.derived, t5BeforeClose.proof), 'held-mismatch');
  assert.equal(verifyTaskProof(afterStep3Records, 'T6', t6BeforeClose.derived, t6BeforeClose.proof), 'input-mismatch');
  // T5 was re-derived by catchUp; T6 retains the parent-owned closingReturnOwner and catches the change on audit.
  assert.equal(verifyTaskProof(afterStep3Records, 'T5', afterStep3.projectedSummary('T5'), afterStep3.proof!('T5')!), 'ok');
  assert.equal(verifyTaskProof(afterStep3Records, 'T6', afterStep3.projectedSummary('T6'), afterStep3.proof!('T6')!), 'input-mismatch');
  const closeAudit = h.tickWith(afterStep3, 50);
  assert.equal(closeAudit.result.repairs.length, 0);
  assert.equal(closeAudit.timing.rederivedTasks, 1);
  assert.equal(closeAudit.timing.fallbackTasks, 0);

  // 4. Deleting a self-owned closing return invalidates T5 via heldRecords, and catchUp updates T5 cleanly.
  const t5BeforeDelete = recordFor('T5', r => { assert.equal(r.closedRequest('omit-req-self-closed'), true); });
  assert.equal(collectKeys(t5BeforeDelete.proof).closingReturnOwner.has('omit-req-self-closed'), false);
  h.timings.length = 0;
  h.productWrite([{ kind: 'return', id: 'omit-ret-self' }], db => {
    db.prepare("DELETE FROM returns WHERE id='omit-ret-self'").run();
  });
  await h.owner.catchUp();
  assert.equal(h.timings.find(entry => entry.step === 'catchUp')?.full, false);
  assert.equal(verifyTaskProof(h.owner.current!.records as DatabaseWorkspaceRecords, 'T5', t5BeforeDelete.derived, t5BeforeDelete.proof), 'held-mismatch');
  const afterStep4 = h.owner.current!;
  const afterStep4Records = afterStep4.records as DatabaseWorkspaceRecords;
  for (const id of afterStep4Records.taskIds()) {
    if (id === 'T6') continue;
    assert.equal(verifyTaskProof(afterStep4Records, id, afterStep4.projectedSummary(id), afterStep4.proof!(id)!), 'ok',
      `expected Task ${id} proof ok after self-owned closing return deletion`);
  }
  const sweepAudit = h.tickWith(afterStep4, 50);
  assert.equal(sweepAudit.result.repairs.length, 0);
  assert.equal(sweepAudit.timing.fallbackTasks, 0);
});

test('keepSuccess does not invoke readerFor on Tasks that cannot be frozen', async t => {
  const h = await ownerFixture(t, { finished: 'T14' });
  const residentId = [...h.owner.current!.records.taskIds()].find(
    id => !h.owner.current!.records.isFrozen(id) && h.owner.current!.records.summary(id)?.kind === 'task',
  )!;
  assert.ok(residentId, 'expected an active resident Task that cannot be frozen');

  const readerCalls = new Map<string, number>();
  const originalFreezeTask = DatabaseWorkspaceRecords.prototype.freezeTask;
  t.mock.method(DatabaseWorkspaceRecords.prototype, 'freezeTask', function (
    this: DatabaseWorkspaceRecords,
    id: string,
    readerFor?: () => unknown,
  ) {
    return originalFreezeTask.call(this, id, readerFor
      ? (() => {
        readerCalls.set(id, (readerCalls.get(id) ?? 0) + 1);
        return readerFor();
      }) as Parameters<typeof originalFreezeTask>[1]
      : undefined);
  });

  // Updating an unfreezable resident Task runs keepSuccess, which must skip readerFor completely.
  h.productWrite([{ kind: 'task', id: residentId }], db => {
    db.prepare("UPDATE tasks SET title='Still active', revision=revision+1 WHERE external_id=?").run(residentId);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.records.isFrozen(residentId), false);
  assert.equal(readerCalls.get(residentId) ?? 0, 0, 'readerFor must not be called for an unfreezable Task');

  // Once the same Task becomes freezable (finished and free of obstacles), keepSuccess calls readerFor exactly once.
  const p1Uuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
  h.productWrite([{ kind: 'task', id: 'T87' }], db => {
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',87,?,?,'Ready to freeze','active','done',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), p1Uuid, p1Uuid, at, at);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.records.isFrozen('T87'), true);
  assert.equal(readerCalls.get('T87'), 1, 'readerFor must be called once when freezing a freezable Task');
});

test('audit ignores unobserved disk writes to a running Run activity file even under a C9 mark', async t => {
  const h = await ownerFixture(t);
  const row = h.db.prepare('SELECT id, task_id FROM runs WHERE task_id IS NOT NULL ORDER BY id LIMIT 1').get() as { id: number; task_id: string };
  const runId = `R${row.id}` as RunId;
  const taskId = row.task_id;
  const folder = runFolder(h.root, runId);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.activity), JSON.stringify({
    at, kind: 'output', toolName: null, doing: null, note: { at, text: 'Initial activity' }, context: null, steps: [],
  }));
  h.setRunFileVersion(runId, 'v1');
  h.productWrite([{ kind: 'run', id: runId }, { kind: 'activity', id: runId }], db => {
    db.prepare("UPDATE runs SET record=json_set(record,'$.state','running','$.ended_at',NULL,'$.exit',NULL,'$.reason',NULL) WHERE id=?").run(row.id);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.records.bundle(taskId)?.runFiles?.get(runId)?.activity?.note?.text, 'Initial activity');

  // Establish a C9 mark on the owning Task, then write a newer activity file on disk without delivering an observation.
  h.productWrite([{ kind: 'task', id: taskId }], db => {
    db.prepare("UPDATE tasks SET title='Has C9 mark', revision=revision+1 WHERE external_id=?").run(taskId);
  });
  await h.owner.catchUp();
  assert.equal(h.owner.current!.hasC9Mark?.(taskId), true);

  writeFileSync(join(folder, RUN_FILES.activity), JSON.stringify({
    at, kind: 'output', toolName: null, doing: null, note: { at, text: 'Unobserved newer activity on disk' }, context: null, steps: [],
  }));
  const { result, timing } = h.tickWith(h.owner.current!, 30);
  assert.equal(result.skipped, false);
  assert.deepEqual(result.repairs, []);
  assert.deepEqual(result.reloadKeys, []);
  assert.equal(result.clearedC9Marks?.has(taskId), true);
  assert.equal(timing.fallbackTasks, 0);
});

test('audit detects when catch-up missed a delivered Run activity observation and repairs it', async t => {
  const h = await ownerFixture(t);
  const row = h.db.prepare('SELECT id, task_id FROM runs WHERE task_id IS NOT NULL ORDER BY id LIMIT 1').get() as { id: number; task_id: string };
  const runId = `R${row.id}` as RunId;
  const taskId = row.task_id;
  const folder = runFolder(h.root, runId);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.activity), JSON.stringify({
    at, kind: 'output', toolName: null, doing: null, note: { at, text: 'Observed v1' }, context: null, steps: [],
  }));
  h.setRunFileVersion(runId, 'v1');
  h.productWrite([{ kind: 'run', id: runId }, { kind: 'activity', id: runId }], db => {
    db.prepare("UPDATE runs SET record=json_set(record,'$.state','running','$.ended_at',NULL,'$.exit',NULL,'$.reason',NULL) WHERE id=?").run(row.id);
  });
  await h.owner.catchUp();

  // Advance only the delivered runFileVersion without changing activity.json on disk or running catch-up.
  h.setRunFileVersion(runId, 'v2');
  const first = h.tickWith(h.owner.current!, 30);
  assert.ok(first.result.repairs.some(r => r.task === taskId && r.kinds.has('records')));
  assert.ok(first.result.reloadKeys.some(k => k.kind === 'activity' && k.id === runId));

  // Once the updated file is on disk and audit schedules the repair catch-up, the published bundle reflects it and the next audit is clean.
  writeFileSync(join(folder, RUN_FILES.activity), JSON.stringify({
    at, kind: 'output', toolName: null, doing: null, note: { at, text: 'Observed v2' }, context: null, steps: [],
  }));
  await h.owner.audit(30);
  await h.owner.catchUp();
  assert.equal(h.owner.current!.records.bundle(taskId)?.runFiles?.get(runId)?.activity?.note?.text, 'Observed v2');
  const clean = h.tickWith(h.owner.current!, 30);
  assert.deepEqual(clean.result.repairs, []);
  assert.deepEqual(clean.result.reloadKeys, []);
});
