/** A published reader survives later writes; the next reader agrees with a fresh read of the same database. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { runFolder, runNumber } from '@alpacawork/contract/run';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ChangeLog, ControlStore, controlDatabasePath, keepControlChanges, keepControlTables, keptTaskOf, openControlDatabase, openReadPointObserver, openServerWriter, pruneKeptTasks, recordSequence, type ChangeKey } from '@alpacawork/db';
import { productWrite } from './helpers/product-write.ts';
import { constants, DatabaseSync } from 'node:sqlite';
import { DEFAULT_SCHEMA, historyCursor } from '@alpacawork/contract';
import { HISTORY_WINDOW_MAX, type ProjectionVersion } from '@alpacawork/contract/control';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import {
  bundleContributions, emptyWorkspaceRecords, isSource, ownerLookup, recordRelationNames, resultHeadOf,
  runEdges, sourceOf, visitBundleEdges, visitRunEdges, visitSenderEdges, DatabaseWorkspaceRecords,
} from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { bundleReadsForKey, conversationTaskColumns, joinedMessagesAt, readPoint, recordChangeTriggerSpecs, recordColumnRules, recordKeys, type RecordChangeRow } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { unobservedColumns } from './helpers/control-write-inventory.ts';
import { finishRecords } from '@alpacawork/backend/test-dist/receiver/record-work.js';
import { aggregateFactsOf } from '@alpacawork/backend/test-dist/receiver/workspace-aggregate-facts.js';
import { readTask } from '@alpacawork/backend/test-dist/control/task-store.js';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { ProjectionOwner } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { affected, deriveTask, recordsSource, taskViewRun } from '@alpacawork/backend/test-dist/receiver/screen-derive.js';
import { ProjectedHistory, projectedView as buildView } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { answerOnFrame } from '@alpacawork/backend/test-dist/receiver/task-read-entries.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { coordinatorRecord } from './runs-fixtures.ts';
import { RunStore } from '@alpacawork/runs';
import type { PublishedFrame, RunFileRecord } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { FrozenReadOutsideOperation, FrozenRecordsMoved, withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';

const projectedView = (...args: Parameters<typeof buildView>) => withFrozenReads(() => buildView(...args));
const columnRules: Readonly<Record<string, readonly { columns: string; fixedBy?: string; ownerLink?: true }[]>> = recordColumnRules;
const pv = (n: number) => n as ProjectionVersion;
const at = '2026-11-16T00:00:00.000Z';
function fixture(t: TestContext) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-records-')));
  const original = createOriginal({ tasks: 14, logs: 28, runs: 7, seed: 'workspace-records' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
  const observer = openReadPointObserver(root);
  t.after(() => { observer.close(); db.close(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  const load = () => emptyWorkspaceRecords(root).load(db, pv(1), observer.marks());
  const loadFrozen = () => {
    const records = load();
    for (const id of records.taskIds()) withFrozenReads(() => records.freezeTask(id));
    return records;
  };
  return { root, db, observer, load, loadFrozen };
}
test('record reads declare their SQLite column dependencies', t => {
  const h = fixture(t);
  const convId = '00000000-0000-4000-8000-000000000048';
  const taskUuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='T5'").get()!.id);
  const projUuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T14'").run();
  h.db.prepare(`INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at)
    SELECT 'fixture-record-dependencies','T5','work_changed',l.id,?
    FROM task_log l JOIN tasks t ON t.id=l.task_id WHERE t.external_id='T14' LIMIT 1`).run(at);
  h.db.prepare('INSERT INTO project_fields(project_task_id,position,field_id) VALUES (?,0,?)').run(projUuid, 'notes');
  h.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(convId, at);
  h.db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
    VALUES ('fixture-conv-req',?,'new','Synthetic coordinator message','instruction','{"kind":"human"}',?,'queued',1)`).run(convId, at);
  h.db.prepare('INSERT INTO runs(id,record,prompt) VALUES (99,?,\'Synthetic coordinator\')')
    .run(JSON.stringify(coordinatorRecord('R99', { requestId: 'fixture-conv-req', conversationId: convId })));
  h.db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (99,'fixture-coord-att','{}')").run();
  h.db.prepare("INSERT INTO task_dialogues(task_uuid,request_id) VALUES (?,'fixture-conv-req')").run(taskUuid);
  h.db.prepare(`INSERT INTO coordinator_refusals(request_id,task_uuid,problem_json,refused_at)
    VALUES ('fixture-conv-req',?,'{"code":"denied"}',?)`).run(taskUuid, at);
  h.db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (4,'{}')").run();
  const live = h.load(), frozen = h.loadFrozen();
  assert.ok(frozen.isFrozen('T14'));
  frozen.seal(h.db, h.observer);
  const store = new RunStore(h.root, { busyTimeoutMs: 0 }, true, h.db);
  const columns = new Set<string>(), bundleConversationColumns = new Set<string>(), declared = new Set(Object.entries(columnRules).flatMap(([table, rules]) =>
    rules.flatMap(rule => rule.columns.split(' ').map(column => `${table}.${column}`))));
  let readingBundle = false;
  // A view's columns are read through its tables, which SQLite reports too; only those tables carry ledger columns.
  const views = new Set(h.db.prepare("SELECT name FROM sqlite_master WHERE type='view'").all().map(row => String(row.name)));
  h.db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ && table && column && !views.has(table) && table !== 'json_each' && table !== 'record_changes' && table !== 'sqlite_sequence' && table !== 'sqlite_master' && table !== 'sqlite_schema') {
      columns.add(`${table}.${column}`);
      if (readingBundle && table === 'coordinator_conversations') bundleConversationColumns.add(column);
    }
    return constants.SQLITE_OK;
  });
  try {
    readingBundle = true;
    for (const id of live.taskIds()) {
      const bundle = live.bundle(id)!;
      live['readBundle'](h.db, store, bundle, new Set(Object.keys(bundle) as (keyof typeof bundle)[]));
    }
    readingBundle = false;
    live['readSchema'](h.db, 'P1');
    live['readRunFact'](h.db, store, 'R4');
    live['readRunFact'](h.db, store, 'R99');
    live['readIdentity'](h.db, { kind: 'conversation', id: convId });
    live['readIdentity'](h.db, { kind: 'request', id: 'fixture-conv-req' });
    live['readIdentity'](h.db, { kind: 'run', id: 'R99' });
    assert.equal(live.verifyConversation(h.db, convId), true);
    withFrozenReads(() => {
      const bundle = frozen.bundle('T14')!;
      for (const log of bundle.task.meta.log) {
        frozen.reverseValues('logOwner', log.id);
        frozen.reverseOwner('logOwner', log.id);
      }
      // Query a request ID absent from resident identities so `closingReturnOwner` executes its SQLite lookup under the authorizer.
      frozen.closingReturnOwner('fixture-frozen-closing-check');
    });
    const lookups: Record<string, (db: DatabaseSync, ids: readonly string[]) => unknown> = ownerLookup;
    for (const [kind, lookup] of Object.entries(lookups)) lookup(h.db, [kind === 'run' ? 'R1' : 'T14']);
  } finally {
    h.db.setAuthorizer(null);
    store.close();
  }
  assert.ok(columns.has('tasks.title') && columns.has('run_inputs.attempt_id') && columns.has('task_log.entry'));
  assert.ok(columns.has('project_fields.field_id'), 'project_fields.field_id');
  assert.ok(!columns.has('coordinator_conversations.visible_turns'), 'coordinator_conversations.visible_turns must not be read by projection');
  assert.deepEqual([...columns].filter(column => !declared.has(column)).sort(), []);
  assert.deepEqual([...bundleConversationColumns].sort(), [...conversationTaskColumns].sort(),
    'Task bundle reads from coordinator_conversations must match ledger-declared conversationTaskColumns');
  // Ledger columns and unobservedColumns must be strictly disjoint.
  const overlap: string[] = [];
  for (const [table, hidden] of Object.entries(unobservedColumns)) {
    const ledgerCols = new Set((columnRules[table] ?? []).flatMap(rule => rule.columns.split(' ')));
    for (const column of hidden) if (ledgerCols.has(column)) overlap.push(`${table}.${column}`);
  }
  assert.deepEqual(overlap, []);
});

test('record owner columns are protected by SQLite or explicitly owned by an insertion path', t => {
  const h = fixture(t);
  const applicationOwners = new Set(['placements.task_id', 'returns.to_task_id', 'run_attempts.run_no',
    'run_inputs.attempt_id', 'runs.task_id']);
  const unguarded = new Set<string>();
  for (const [table, rules] of Object.entries(columnRules)) for (const rule of rules) {
    if (!rule.ownerLink) continue;
    const triggers = h.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=?").all(table);
    for (const column of rule.columns.split(' ')) {
      const guarded = triggers.some(trigger => String(rule.fixedBy).includes(String(trigger.name)) &&
        /BEFORE UPDATE/i.test(String(trigger.sql)) && /RAISE\(ABORT/i.test(String(trigger.sql)) &&
        (new RegExp(`\\bNEW\\.${column}\\s+IS NOT\\s+OLD\\.${column}\\b`, 'i').test(String(trigger.sql)) ||
          /BEFORE UPDATE ON \w+(?: WHEN OLD\.event_sequence IS NOT NULL)?\s+BEGIN\s+SELECT RAISE\(ABORT/i.test(String(trigger.sql)) ||
          new RegExp(`BEFORE UPDATE OF[^\\n]*\\b${column}\\b`, 'i').test(String(trigger.sql))));
      if (!guarded) unguarded.add(`${table}.${column}`);
    }
  }
  // Run ownership is derived from record and additionally checked by RunStore. Keep it in the approved
  // list of application-owned columns so it cannot silently lose the existing SQL constraint either.
  assert.ok(!unguarded.has('runs.task_id'));
  assert.deepEqual(unguarded, new Set([...applicationOwners].filter(column => column !== 'runs.task_id')));
});

test('reverse relations agree with complete records through each thaw', t => {
  const h = fixture(t);
  h.db.exec(`UPDATE tasks SET base_state='done',hold=0 WHERE kind='task';
    INSERT INTO return_resolutions(return_id,reason,at) SELECT id,'migrated_handled',created_at FROM returns;
    INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (1,'fixture-attempt-1','{}'),(2,'fixture-attempt-2','{}');
    INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES
      ('fixture-input-self','fixture-attempt-2',2,'synthetic','taken',1),
      ('fixture-input-other','fixture-attempt-2',1,'synthetic','taken',0)`);
  log(h.db, 'T6', 'fixture-edge-question', { kind: 'asked', askedTo: 'T5', runId: 'R4',
    decide: [{ choice: 'Synthetic choice' }], actor: { kind: 'placement', placementId: 'fixture-placement-2' } });
  log(h.db, 'T6', 'fixture-edge-withdrawal', { kind: 'question_withdrawn', questionId: 'fixture-edge-question' });
  const conversationId = '00000000-0000-4000-8000-000000000148';
  h.db.exec(`
    INSERT INTO task_dependencies(task_id,after_task_id) VALUES ('T6','T5');
    INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at)
      VALUES ('fixture-edge-return','T5','question','fixture-edge-question','${at}');
    INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at,consumed_at)
      VALUES ('fixture-edge-return','fixture-request-4','${at}','${at}','${at}');
    INSERT INTO coordinator_conversations(id,started_at) VALUES ('${conversationId}','${at}');
    INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state) VALUES
      ('fixture-edge-message','${conversationId}','new','Synthetic message','instruction','{"kind":"human"}','${at}','queued'),
      ('fixture-edge-joined','${conversationId}','new','Synthetic joined message','instruction','{"kind":"human"}','${at}','queued');
    INSERT INTO task_dialogues(task_uuid,request_id)
      SELECT id,'fixture-edge-joined' FROM tasks WHERE external_id='T6';
    INSERT INTO project_fields(project_task_id,position,field_id)
      SELECT id,0,'notes' FROM tasks WHERE external_id='P1';
    INSERT INTO tasks(id,kind,number,parent_id,title,lifecycle,base_state,hold,settings,revision,created_at,updated_at)
      SELECT 'fixture-nested-project','project',15,id,'Fixture project','active','todo',0,settings,1,'${at}','${at}'
      FROM tasks WHERE external_id='P1';
  `);
  const receiving = coordinatorRecord('R8', { conversationId, requestId: 'fixture-edge-message', state: 'succeeded', ended_at: at });
  const joined = coordinatorRecord('R9', { conversationId, requestId: 'fixture-edge-joined', state: 'joined', into: 'R8', ended_at: at });
  const addRun = h.db.prepare('INSERT INTO runs(id,record) VALUES (?,?)');
  addRun.run(8, JSON.stringify(receiving)); addRun.run(9, JSON.stringify(joined));
  const full = h.load();
  let frozen = h.loadFrozen(), version = 1;
  const ids = [...frozen.taskIds()].filter(id => frozen.isFrozen(id));
  assert.ok(['T2', 'T3', 'T4', 'T5', 'T6'].every(id => ids.includes(id)));
  const compare = (left: DatabaseWorkspaceRecords, right: DatabaseWorkspaceRecords) => withFrozenReads(() => {
    const expected = left['relations'], actual = right['relations'];
    const owners = ['logOwner', 'requestOwner', 'placementOwner', 'returnOwner'] as const;
    for (const index of recordRelationNames) {
      const keys = new Set([...expected[index]?.['rows'].keys() ?? [], ...actual[index]?.['rows'].keys() ?? []]);
      assert.ok(keys.size > 0, `fixture has no key in ${index}`);
      for (const id of keys)
        assert.deepEqual([...right.reverseValues(index, id)].sort(), [...left.reverseValues(index, id)].sort(), `${index}[${id}]`);
    }
    for (const index of owners) for (const id of expected[index]!['rows'].keys())
      assert.equal(right.reverseOwner(index, id), left.reverseOwner(index, id), `${index}[${id}] owner`);
  });
  let resident = full;
  compare(resident, frozen);
  for (const id of ids) {
    h.db.prepare("UPDATE tasks SET base_state='doing',revision=revision+1 WHERE external_id=?").run(id);
    const keys = [{ kind: 'task', id }] as const;
    resident = resident.advance(h.db, keys, pv(++version)).next;
    frozen = frozen.advance(h.db, keys, pv(version)).next;
    assert.ok(!frozen.isFrozen(id));
    compare(resident, frozen);
  }
});

test('a Run tally publishes without closing the record read fence', t => {
  const h = fixture(t);
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T5'").run();
  const records = h.loadFrozen(), journal = new ChangeLog();
  assert.ok(records.isFrozen('T5'));
  records.seal(h.db, h.observer);
  const tally = { kind: 'tally', id: 'R4' } as const;
  const before = withFrozenReads(() => records.bundle('T5'));
  journal.append([tally]);
  assert.deepEqual(withFrozenReads(() => records.bundle('T5')), before);
  const after = records.advance(h.db, [tally], pv(2));
  assert.equal(after.next.tallyReady('R4'), true);
  assert.ok(after.next.isFrozen('T5'));
});
test('a finished Task opens from frozen records and a write publishes its new view and History', async t => {
  const h = fixture(t), journal = new ChangeLog(), history = new ProjectedHistory();
  h.db.prepare("UPDATE tasks SET base_state='done',title='Frozen fixture',hold=0,revision=revision+1 WHERE external_id='T14'").run();
  const closeWriter = openServerWriter(h.root);
  const writer = new ControlStore(h.root), changes = keepControlChanges(h.root, journal);
  const owner = new ProjectionOwner({ root: h.root, generation: 'freeze-regression', log: journal,
    locations: () => ({}), published: () => {}, personal: async () => ({
      person: { settings: null, snippets: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null }) });
  try {
    await owner.start();
    const before = owner.current!;
    assert.equal((before.records as DatabaseWorkspaceRecords).isFrozen('T14'), true);
    assert.equal(projectedView(before, 'T14').task.title, 'Frozen fixture');
    assert.throws(() => before.records.bundle('T14'), FrozenReadOutsideOperation);
    assert.throws(() => before.derived('T14'), FrozenReadOutsideOperation);
    assert.equal(withFrozenReads(() => history.read(before, 'T14')).sourcePv, before.pv);
    assert.equal(projectedView(before, 'T14').deliverableCount, 0);
    await writeDeliverable(writer, { kind: 'human' }, randomUUID(), { kind: 'declare', task: 'T14', name: 'Report' });
    assert.throws(() => projectedView(before, 'T14'), /newer publication/);
    const deliverable = await owner.read(journal.latest);
    assert.equal(projectedView(deliverable, 'T14').deliverableCount, 1);
    const field = { ...deliverable.records.catalog().get('notes')!, id: 'frozen_field', title: 'Frozen field', required: false };
    productWrite(writer, [{ kind: 'field_def', id: field.id }, { kind: 'project_field', id: 'P1' }], db => {
      db.prepare('INSERT INTO field_defs(id,definition,updated_at) VALUES (?,?,?)').run(field.id, JSON.stringify(field), at);
      for (const [position, name] of [...DEFAULT_SCHEMA, field.id].entries())
        db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES ((SELECT id FROM tasks WHERE external_id='P1'),?,?)")
          .run(position, name);
    });
    const schemaFloor = journal.latest;
    assert.throws(() => projectedView(deliverable, 'T14'), /newer publication/);
    const schema = await owner.read(schemaFloor);
    assert.equal((schema.records as DatabaseWorkspaceRecords).isFrozen('T14'), true);
    assert.ok(schema.requiredPv.view.T14 > before.requiredPv.view.T14);
    assert.ok(projectedView(schema, 'T14').values.fields.includes(field.id));

    productWrite(writer, [{ kind: 'field_def', id: field.id }], db => {
      db.prepare('UPDATE field_defs SET definition=? WHERE id=?').run(JSON.stringify({ ...field, title: 'Updated field' }), field.id);
    });
    const fieldFloor = journal.latest;
    // `field_defs` is held in memory on the publication (never read from SQLite by frozen reads),
    // so `schema` stays at its own read point without tripping the frozen-read fence.
    assert.equal(schema.records.catalog().get(field.id)?.title, 'Frozen field');
    assert.ok(projectedView(schema, 'T14').values.fields.includes(field.id));
    const definition = await owner.read(fieldFloor);
    assert.equal((definition.records as DatabaseWorkspaceRecords).isFrozen('T14'), true);
    assert.ok(definition.requiredPv.view.T14 > schema.requiredPv.view.T14);
    assert.equal(definition.records.catalog().get(field.id)?.title, 'Updated field');

    productWrite(writer, [{ kind: 'task', id: 'T14' }], db => {
      db.prepare("UPDATE tasks SET base_state='doing',title='Reopened fixture',hold=0,revision=revision+1 WHERE external_id='T14'").run();
    });
    const floor = journal.latest;
    assert.throws(() => projectedView(definition, 'T14'), /newer publication/);
    const after = await owner.read(floor);
    assert.equal(projectedView(after, 'T14').task.title, 'Reopened fixture');
    assert.equal((after.records as DatabaseWorkspaceRecords).isFrozen('T14'), false);
    assert.ok(after.requiredPv.view.T14 > before.requiredPv.view.T14);
    assert.ok(after.requiredPv.history.T14 > before.requiredPv.history.T14);
  } finally { await owner.close(); changes.close(); writer.close(); closeWriter(); }
});
test('the last response retry keeps visited Tasks available and the next publication releases their records', async t => {
  const h = fixture(t), journal = new ChangeLog();
  const visit = 'T9', racing = 'T14', untouched = 'T10';
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id IN (?,?,?)").run(visit, racing, untouched);
  const closeWriter = openServerWriter(h.root);
  const store = new ControlStore(h.root), changes = keepControlChanges(h.root, journal);
  const owner = new ProjectionOwner({ root: h.root, generation: 'retry-release', log: journal, locations: () => ({}),
    published: () => {}, personal: async () => ({
      person: { settings: null, snippets: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null }) });
  t.after(async () => { await owner.close(); changes.close(); store.close(); closeWriter(); });
  await owner.start();
  const first = owner.current!;
  for (const id of [visit, racing, untouched]) assert.ok(first.records.frozenVersion(id));
  const rewrite = (id: string, title: string) => {
    productWrite(store, [{ kind: 'task', id }], db => {
      db.prepare('UPDATE tasks SET title=?,revision=revision+1 WHERE external_id=?').run(title, id);
    });
    return journal.latest;
  };
  let attempts = 0;
  const answer = await answerOnFrame({ readFrame: (floor, retain, after) => owner.read(floor, undefined, retain, after) }, async frame => {
    const view = buildView(frame, visit);
    if (++attempts <= 3) {
      await nextTurn().then(() => rewrite(racing, `Changed on retry ${attempts}`));
    }
    return { view, other: buildView(frame, racing) };
  });
  assert.equal(attempts, 4);
  assert.equal(answer.view.task.id, visit);
  assert.equal(answer.other.task.title, 'Changed on retry 3');
  const last = owner.current!;
  assert.equal(last.records.frozenVersion(visit), undefined);
  assert.ok(last.records.frozenVersion(untouched));
  assert.throws(() => projectedView(first, racing), FrozenRecordsMoved);

  const next = await owner.read(rewrite('T8', 'Unrelated publication'));
  assert.ok(next.records.frozenVersion(visit));
  assert.equal(next.requiredPv.view[visit], last.requiredPv.view[visit]);
  assert.equal(projectedView(next, visit).task.title, answer.view.task.title);
});

function normalize(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Map) return [...value].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([key, value]) => [key, normalize(value)]);
  if (value instanceof Set) return [...value].sort();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, normalize(value)]));
  return value;
}
function snapshot(records: DatabaseWorkspaceRecords) {
  const ids = [...records.taskIds()].sort();
  const runs = ids.flatMap(id => records.bundle(id)!.runs.map(run => run.id));
  return normalize({ tasks: ids.map(id => ({ id, bundle: records.bundle(id), parent: records.parent(id), children: records.children(id),
    ancestors: records.ancestors(id), subtree: [...records.subtree(id)], project: records.projectOf(id), scopes: records.scopes(id),
    dependents: records.dependents(id), senders: records.sendersTo(id), targets: records.targetsFromAll(id), causes: records.returnsByCauseTask(id),
    questions: records.questionsByDestination(id), histories: records.historyReferrers(id), sent: records.sentRequests(id),
    schema: records.bundle(id)!.task.meta.kind === 'project' ? records.schemaOf(id) : null,
    schemaUsers: records.schemaUsers(id) })),
    runs: runs.map(id => [id, records.run(id), records.runOwner(id), records.runReferrers(id), records.joinedMessages(id), records.inputsByInstruction(id)]),
    logOwners: ids.flatMap(id => records.bundle(id)!.task.meta.log.map(log => [log.id, records.logOwner(log.id)])),
    placements: ids.flatMap(id => records.bundle(id)!.placements.map(p => [p.id, records.placementOwner(p.id), records.placementWritesTo(p.id)])),
    requests: ids.flatMap(id => records.bundle(id)!.requests.map(q => [q.id, records.requestOwner(q.id), records.runByRequest(q.id),
      records.closedRequest(q.id), records.deliveriesByWakeRequest(q.id)])),
    returns: ids.flatMap(id => records.bundle(id)!.returns.map(r => [r.id, records.returnOwner(r.id)])),
    fields: records.catalog(), fieldUsers: [...records.catalog().keys()].sort().map(id => [id, records.fieldUsers(id)]),
    shelf: records.shelf().catalog(), shelfRevision: records.shelf().revision, environment: records.environment(), settings: records.seatSettings() });
}
function log(db: DatabaseSync, task: string, id: string, extra: object = {}) {
  const uuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task)!.id);
  const ordinal = Number(db.prepare('SELECT coalesce(max(ordinal),-1)+1 AS n FROM task_log WHERE task_id=?').get(uuid)!.n);
  db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,?,?)').run(id, uuid, ordinal, JSON.stringify({
    id, kind: 'reported', at, actor: { kind: 'human' }, fromState: null, toState: null, title: 'Synthetic observation', description: 'Synthetic details', ...extra }));
}

test('activity updates list patches without aging the opened view, while batched record changes still age it', async t => {
  const h = fixture(t), journal = new ChangeLog();
  h.db.prepare("UPDATE tasks SET base_state='doing',revision=revision+1 WHERE external_id='T5'").run();
  h.db.prepare("UPDATE runs SET record=json_set(record,'$.state','running','$.ended_at',NULL,'$.exit',NULL,'$.reason',NULL) WHERE id=4").run();
  let files: RunFileRecord = { activity: null, errorCause: undefined };
  const closeWriter = openServerWriter(h.root);
  const store = new ControlStore(h.root), changes = keepControlChanges(h.root, journal);
  const owner = new ProjectionOwner({ root: h.root, generation: 'activity-regression', log: journal,
    observations: { runFiles: run => run.id === 'R4' ? files : { activity: null, errorCause: undefined } },
    locations: () => ({}), published: () => {}, personal: async () => ({
      person: { settings: null, snippets: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null }) });
  try {
    await owner.start();
    let before = owner.current!;
    const task = before.records.runOwner('R4')!;
    const context = { observedAt: at, usedTokens: 13_000, compacted: false, windowTokens: 200_000, windowFrom: 'reported' as const };
    for (const [index, kind] of (['output', 'output', 'tool_start', 'tool_end'] as const).entries()) {
      files = { activity: { at: new Date(Date.parse(at) + index * 1000).toISOString(),
        kind, toolName: kind.startsWith('tool') ? 'Synthetic tool' : null,
        doing: null, note: { at, text: `Synthetic output ${index}` }, context, steps: [] }, errorCause: index === 3 ? 'weekly_limit' : undefined };
      const keys: ChangeKey[] = [{ kind: 'activity', id: 'R4' }];
      const after = await owner.read(journal.append(keys));
      const impact = affected({ before: before.records, after: after.records, keys, owners: new Set([task]) });
      assert.deepEqual([...impact.tasks.get(task)!], ['row'], 'activity reaches only the list');
      assert.equal(after.requiredPv.view[task], before.requiredPv.view[task], 'activity must not request a detail reload');
      assert.deepEqual(after.derived(task)!.placements, before.derived(task)!.placements);
      assert.deepEqual(after.derived(task)!.runs.map(taskViewRun), before.derived(task)!.runs.map(taskViewRun));
      const patch = after.patch!;
      assert.deepEqual(patch.requiredPv.view.upsert, {});
      assert.deepEqual(patch.tasks.upsert, [], 'activity leaves the list row facts intact');
      assert.deepEqual(patch.placements, { upsert: [], remove: [] });
      const { steps: _steps, ...summary } = files.activity;
      const activity = { ...summary, context: { usedTokens: 13_000, windowTokens: 200_000 }, latestStep: null };
      if (files.errorCause) {
        const run = patch.runs.upsert.find(run => run.id === 'R4');
        assert.deepEqual(run?.activity, activity);
        assert.equal(run?.errorCause, files.errorCause);
      } else {
        assert.deepEqual(patch.runs, { upsert: [], remove: [], activity: { R4: activity } });
      }
      before = after;
    }
    assert.ok(files.activity);
    files = { ...files, activity: { ...files.activity, context: { ...context, observedAt: '2026-11-16T00:00:09.000Z' } } };
    const unchanged = await owner.read(journal.append([{ kind: 'activity', id: 'R4' }]));
    assert.equal(unchanged.rev, before.rev, 'a newer reading with the same context counts does not publish a patch');
    assert.equal(unchanged.patch, null);
    // Activity in the same publication must never suppress a real record change.
    for (const kind of ['log', 'run'] as const) {
      const keys: ChangeKey[] = [{ kind: 'activity', id: 'R4' }];
      if (kind === 'log') {
        keys.push({ kind: 'log', id: 'synthetic-activity-report' });
        productWrite(store, keys, db => { log(db, task, 'synthetic-activity-report'); });
      } else {
        keys.push({ kind: 'run', id: 'R4' });
        productWrite(store, keys, db => {
          db.prepare("UPDATE runs SET record=json_set(record,'$.state','succeeded','$.ended_at',?) WHERE id=4").run(at);
        });
      }
      const after = await owner.read(journal.latest);
      const impact = affected({ before: before.records, after: after.records, keys, owners: new Set([task]) });
      for (const facet of ['view', 'seat', 'push', 'membership'] as const) assert.ok(impact.tasks.get(task)?.has(facet));
      assert.ok(after.requiredPv.view[task]! > before.requiredPv.view[task]!);
      before = after;
    }
  } finally { await owner.close(); changes.close(); store.close(); closeWriter(); }
});

test('key advances preserve old publications and agree with full reads across Task, Run, return, input and schema changes', t => {
  const h = fixture(t);
  let records = h.load(), version = 1;
  for (const id of records.taskIds()) assert.deepEqual(records.bundle(id)!.task, readTask(h.db, id));
  const original = records, originalSnapshot = snapshot(original);
  const step = (keys: ChangeKey[], write: () => void) => {
    const before = records, held = snapshot(before);
    h.db.exec('BEGIN'); try { write(); h.db.exec('COMMIT'); } catch (error) { h.db.exec('ROLLBACK'); throw error; }
    const change = records.advance(h.db, keys, pv(++version)); records = change.next;
    assert.deepEqual(snapshot(before), held, 'the previous publication remains readable');
    assert.deepEqual(snapshot(records), snapshot(emptyWorkspaceRecords(h.root).load(h.db, pv(version), h.observer.marks())), JSON.stringify(keys));
    return change;
  };
  const untouched = records.bundle('T14'), taskLog = records.bundle('T5')!.task.meta.log;
  step([{ kind: 'task_value', id: 'T5' }], () => h.db.prepare(`UPDATE task_values SET value=? WHERE task_id=(SELECT id FROM tasks WHERE external_id='T5') AND field_id='notes'`).run(JSON.stringify('Changed synthetic note')));
  assert.equal(records.bundle('T14'), untouched);
  assert.equal(records.bundle('T5')!.task.meta.log, taskLog);
  step([{ kind: 'task', id: 'T5' }], () => h.db.prepare(`UPDATE tasks SET title='New synthetic title',revision=revision+1,parent_id=(SELECT id FROM tasks WHERE external_id='T3') WHERE external_id='T5'`).run());
  assert.equal(records.parent('T5'), 'T3'); assert.ok(records.children('T3').includes('T5'));
  step([{ kind: 'log', id: 'question' }], () => log(h.db, 'T3', 'question', { kind: 'asked', askedTo: 'T4', decide: [{ choice: 'Synthetic choice' }], actor: { kind: 'placement', placementId: 'fixture-placement-2' } }));
  assert.deepEqual(records.questionsByDestination('T4'), ['T3']);
  assert.ok(records.placementWritesTo('fixture-placement-2').includes('T3'));
  assert.ok(records.historyReferrers('T4').includes('T3'));
  step([{ kind: 'dependency', id: 'T5' }], () => h.db.prepare("INSERT INTO task_dependencies(task_id,after_task_id) VALUES ('T5','T3')").run());
  assert.deepEqual(records.dependents('T3'), ['T5']);
  const otherRun = records.run('R1');
  step([{ kind: 'run', id: 'R4' }], () => h.db.prepare('UPDATE runs SET record=json_set(record,\'$.usage\',json(?)) WHERE id=4')
    .run(JSON.stringify({ conversation: null, run: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2 }, includesEarlier: false })));
  assert.equal(records.run('R1'), otherRun);
  assert.ok(resultHeadOf(records.run('R4')!)!.startsWith('Synthetic result 4.'));
  assert.equal(resultHeadOf(records.run('R4')!)!.length, 300);
  assert.ok(records.sendersTo('T5').includes('T2'));
  assert.ok(records.targetsFromAll('T2').includes('T5'));
  step([{ kind: 'return', id: 'new-close' }], () => h.db.prepare("INSERT INTO returns(id,request_id,to_task_id,outcome,boundary_run_id,created_at) VALUES ('new-close','fixture-request-4','T2','succeeded',4,?)").run(at));
  assert.equal(records.closedRequest('fixture-request-4'), true);
  assert.ok(!records.sendersTo('T5').includes('T2'));
  step([{ kind: 'delivery', id: 'new-close:fixture-request-1' }], () => h.db.prepare("INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at) VALUES ('new-close','fixture-request-1',?)").run(at));
  assert.deepEqual(records.deliveriesByWakeRequest('fixture-request-1'), ['new-close']);
  step([{ kind: 'delivery', id: 'new-close:fixture-request-1' }], () => h.db.prepare("DELETE FROM return_deliveries WHERE return_id='new-close'").run());
  const removed = step([{ kind: 'return', id: 'new-close' }], () => h.db.prepare("DELETE FROM returns WHERE id='new-close'").run());
  assert.ok(removed.owners.has('T2')); assert.equal(records.closedRequest('fixture-request-4'), false);
  const inputChange = step([{ kind: 'input', id: 'synthetic-input' }, { kind: 'attempt', id: '4' }], () => {
    h.db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (4,'attempt-four','{}')").run();
    h.db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('synthetic-input','attempt-four',2,'digest','uncertain',0)").run();
  });
  assert.deepEqual([...inputChange.owners].sort(), ['T3', 'T5']);
  assert.ok(records.bundle('T5')!.inputs.uncertain.get('fixture-placement-5')!.has('R2'));
  assert.deepEqual(records.inputsByInstruction('R2'), ['synthetic-input']);
  const changedInstruction = step([{ kind: 'input', id: 'synthetic-input' }], () => h.db.prepare("UPDATE run_inputs SET instruction_run_no=3 WHERE input_id='synthetic-input'").run());
  assert.deepEqual([...changedInstruction.owners].sort(), ['T3', 'T4', 'T5']);
  assert.deepEqual(records.inputsByInstruction('R2'), []);
  assert.deepEqual(records.inputsByInstruction('R3'), ['synthetic-input']);
  step([{ kind: 'input', id: 'synthetic-input' }], () => h.db.prepare("DELETE FROM run_inputs WHERE input_id='synthetic-input'").run());
  assert.deepEqual(records.inputsByInstruction('R3'), []);
  step([{ kind: 'attempt', id: 'attempt-four' }], () => h.db.prepare("UPDATE run_attempts SET diagnostic='{}' WHERE run_no=4").run());
  assert.ok(records.bundle('T5')!.inputs.closed.has('R4'));
  h.db.prepare("INSERT INTO agents(id,created_at) VALUES ('moving-agent',?)").run(at);
  step([{ kind: 'placement', id: 'moving-placement' }], () => h.db.prepare("INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('moving-placement','T3','moving-agent','fixture',0,1,?)").run(at));
  const moved = step([{ kind: 'placement', id: 'moving-placement' }], () => h.db.prepare("UPDATE placements SET task_id='T4' WHERE id='moving-placement'").run());
  assert.deepEqual([...moved.owners].sort(), ['T3', 'T4']);
  step([{ kind: 'placement', id: 'moving-placement' }], () => h.db.prepare("DELETE FROM placements WHERE id='moving-placement'").run());
  const custom = { ...records.catalog().get('notes')!, id: 'synthetic_field', title: 'Synthetic field', required: false };
  step([{ kind: 'field_def', id: custom.id }, { kind: 'project_field', id: 'P1' }], () => {
    h.db.prepare('INSERT INTO field_defs(id,definition,updated_at) VALUES (?,?,?)').run(custom.id, JSON.stringify(custom), at);
    for (const [position, field] of [...DEFAULT_SCHEMA, custom.id].entries()) h.db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES ((SELECT id FROM tasks WHERE external_id='P1'),?,?)").run(position, field);
  });
  assert.deepEqual(records.fieldUsers(custom.id), ['P1']); assert.deepEqual(records.schemaUsers('P1'), ['P1']);
  step([{ kind: 'task', id: 'P15' }], () => h.db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
    SELECT ?,'project',15,id,NULL,'Nested synthetic project',lifecycle,base_state,hold,user_requested,settings,1,created_at,updated_at FROM tasks WHERE external_id='P1'`).run(randomUUID()));
  assert.deepEqual(records.fieldUsers(custom.id), ['P1', 'P15']);
  assert.deepEqual(records.schemaUsers('P1'), ['P1', 'P15']);
  step([{ kind: 'task', id: 'T16' }], () => h.db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
    SELECT ?,'task',16,p.id,p.id,t.title,t.lifecycle,t.base_state,t.hold,t.user_requested,NULL,1,t.created_at,t.updated_at FROM tasks t JOIN tasks p ON p.external_id='P15' WHERE t.external_id='T14'`).run(randomUUID()));
  assert.deepEqual(records.scopes('T16'), ['root', 'P1', 'P15']);
  step([{ kind: 'project_field', id: 'P15' }], () => {
    for (const [position, field] of DEFAULT_SCHEMA.entries()) h.db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES ((SELECT id FROM tasks WHERE external_id='P15'),?,?)").run(position, field);
  });
  assert.deepEqual(records.fieldUsers(custom.id), ['P1']);
  assert.deepEqual(records.schemaUsers('P15'), ['P15']);
  step([{ kind: 'task', id: 'P15' }], () => h.db.prepare("UPDATE tasks SET lifecycle='archived',revision=revision+1 WHERE external_id='P15'").run());
  assert.deepEqual(records.scopes('T16'), ['root']);
  step([{ kind: 'project_field', id: 'P15' }], () => h.db.prepare("DELETE FROM project_fields WHERE project_task_id=(SELECT id FROM tasks WHERE external_id='P15')").run());
  assert.deepEqual(records.fieldUsers(custom.id), ['P1', 'P15']);
  step([{ kind: 'project_field', id: 'P1' }], () => h.db.prepare("DELETE FROM project_fields WHERE project_task_id=(SELECT id FROM tasks WHERE external_id='P1')").run());
  step([{ kind: 'field_def', id: custom.id }], () => h.db.prepare('DELETE FROM field_defs WHERE id=?').run(custom.id));
  assert.deepEqual(snapshot(original), originalSnapshot);
});

test('joined coordinator messages and every key owner retain their Task links across later coordinator completion', t => {
  const h = fixture(t), conversation = randomUUID(), message = randomUUID(), joined = randomUUID();
  const uuid = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='T3'").get()!.id);
  const direct = String(h.db.prepare("SELECT id FROM tasks WHERE external_id='T14'").get()!.id);
  let records = h.load();
  h.db.exec('BEGIN');
  h.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(conversation, at);
  for (const request of [message, joined]) h.db.prepare("INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state) VALUES (?,?,'new','Synthetic message','instruction','{\"kind\":\"human\"}',?,'queued')").run(request, conversation, at);
  const actual = coordinatorRecord('R8', { requestId: message, conversationId: conversation, state: 'running', started_at: at });
  const proxy = coordinatorRecord('R9', { requestId: joined, conversationId: conversation, state: 'joined', into: 'R8', ended_at: at });
  h.db.prepare('INSERT INTO runs(id,record,prompt) VALUES (8,?,\'Synthetic\')').run(JSON.stringify(actual));
  h.db.prepare('INSERT INTO runs(id,record,prompt) VALUES (9,?,\'Synthetic\')').run(JSON.stringify(proxy));
  h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES (?,?)').run(uuid, joined);
  h.db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES (?,?)').run(direct, message);
  h.db.exec('COMMIT');
  records = records.advance(h.db, [{ kind: 'conversation', id: conversation }, { kind: 'run', id: 'R8' }, { kind: 'run', id: 'R9' },
    { kind: 'dialogue', id: `${uuid}:${joined}` }, { kind: 'dialogue', id: `${direct}:${message}` }], pv(2)).next;
  assert.deepEqual(records.joinedMessages('R8'), [joined]); assert.deepEqual(records.dialogueTasks(joined), ['T3']);
  for (const key of [{ kind: 'activity', id: 'R8' }, { kind: 'config', id: 'settings' }] as const) {
    const refreshed = records.advance(h.db, [key], pv(3));
    assert.ok(refreshed.owners.has('T14'), `${key.kind} must follow the running coordinator's own Request`);
    assert.ok(refreshed.owners.has('T3'), `${key.kind} must also follow the joined Request`);
  }
  const before = records;
  const answerFiles = [{ state: 'ready' as const, href: './result.txt', name: 'result.txt', size: 12 }];
  h.db.prepare("UPDATE runs SET record=?,result='Synthetic answer',result_state='present' WHERE id=8")
    .run(JSON.stringify({ ...actual, state: 'succeeded', ended_at: at, answerFiles }));
  records = records.advance(h.db, [{ kind: 'run', id: 'R8' }], pv(3)).next;
  assert.equal(before.bundle('T3')!.dialogues[0]!.answer, null);
  assert.equal(records.bundle('T3')!.dialogues[0]!.answer, 'Synthetic answer');
  assert.deepEqual(snapshot(records), snapshot(emptyWorkspaceRecords(h.root).load(h.db, pv(3), h.observer.marks())));
  const { execution, ...shown } = records.coordinatorRun(joined)!;
  assert.deepEqual(shown, { agent: proxy.agent, modelId: null, effort: null });
  assert.equal(execution?.id, 'R8');

  const links = (frame: DatabaseWorkspaceRecords) => frame.bundle('T3')!.dialogues[0]!.answerFiles;
  assert.deepEqual(links(records), { requestId: message, files: answerFiles });
  h.db.prepare('UPDATE requests SET coordinator_files_expired_at=? WHERE id=?').run(at, message);
  const afterExpiry = records.advance(h.db, [{ kind: 'request', id: message }], pv(4)).next;
  assert.equal(links(afterExpiry), undefined);
  assert.deepEqual(links(records), { requestId: message, files: answerFiles });
  assert.deepEqual(snapshot(afterExpiry), snapshot(emptyWorkspaceRecords(h.root).load(h.db, pv(4), h.observer.marks())));

  const checks: [keyof typeof ownerLookup, string, string | null][] = [
    ['task', 'T3', 'T3'], ['task_value', 'T3', 'T3'], ['dependency', 'T3', 'T3'], ['stop_epoch', 'T3', 'T3'],
    ['log', 'fixture-log-2', 'T3'], ['placement', 'fixture-placement-3', 'T3'], ['wait_cycle', 'fixture-cycle', 'T2'],
    ['request', 'fixture-request-2', 'T3'], ['start_grant', 'fixture-request-2', 'T3'], ['run', 'R2', 'T3'], ['attempt', '2', 'T3'],
    ['return', 'fixture-return-2', 'T2'], ['resolution', 'fixture-return-2', 'T2'], ['delivery', 'fixture-return-2:fixture-request-1', 'T2'],
    ['dialogue', `${uuid}:${joined}`, 'T3'], ['refusal', `${joined}:${uuid}`, 'T3'], ['project_field', 'P1', 'P1'],
    ['request', joined, null], ['run', 'R9', null], ['conversation', conversation, null],
  ];
  for (const [kind, id, task] of checks) assert.equal(ownerLookup[kind](h.db, [id]).get(id)?.task, task, `${String(kind)}:${id}`);
});

test('an unrelated malformed schema does not block a Run change; a failed advance leaves its published facts intact', t => {
  const h = fixture(t), before = h.load(), held = snapshot(before);
  h.db.prepare("INSERT INTO field_defs(id,definition,updated_at) VALUES ('broken','{\"id\":\"broken\"}',?)").run(at);
  const after = before.advance(h.db, [{ kind: 'run', id: 'R4' }], pv(2)).next;
  assert.equal(after.catalog(), before.catalog());
  assert.deepEqual(snapshot(before), held);
  assert.throws(() => after.advance(h.db, [{ kind: 'field_def', id: 'broken' }], pv(3)));
  assert.equal(after.bundle('T14'), before.bundle('T14'));
  assert.equal(after.pv, pv(2));
});

test('folder observations, Request ordering and personal count facts all read the published snapshot', t => {
  const h = fixture(t);
  const files = new Map<string, RunFileRecord>();
  const fileVersions = new Map<string, string>();
  const config = { environment: { root: h.root, profiles: [], attachmentBytes: 1024, writable: true, errors: [] },
    settings: { profiles: new Set(['synthetic']), automaticLimit: 3 } };
  const observations = { runFiles: (run: { id: string }) => files.get(run.id) ?? { activity: null, errorCause: undefined },
    fileVersion: (task: string) => fileVersions.get(task) ?? '', configuration: () => config };
  const before = emptyWorkspaceRecords(h.root, observations).load(h.db, pv(1), h.observer.marks());
  const activity = { at, kind: 'output' as const, toolName: null, doing: null, note: { at, text: 'Synthetic output' }, context: null, steps: [] };
  files.set('R4', { activity, errorCause: 'weekly_limit' });
  const after = before.advance(h.db, [{ kind: 'activity', id: 'R4' }], pv(2)).next;
  assert.equal(before.bundle('T5')!.runFiles!.get('R4')!.activity, null);
  assert.equal(after.bundle('T5')!.runFiles!.get('R4')!.activity!.note!.text, 'Synthetic output');
  assert.equal(after.bundle('T5')!.runFiles!.get('R4')!.errorCause, 'weekly_limit');
  assert.equal(after.bundle('T14'), before.bundle('T14'));
  activity.note.text = 'Later synthetic output';
  assert.equal(after.bundle('T5')!.runFiles!.get('R4')!.activity!.note!.text, 'Synthetic output');
  activity.note.text = 'Synthetic output';
  assert.deepEqual(snapshot(after), snapshot(emptyWorkspaceRecords(h.root, observations).load(h.db, pv(2), h.observer.marks())));
  for (const id of ['z-earlier', 'a-later']) h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
    VALUES (?,'T5','fixture-placement-5',1,?,'new','Synthetic request','instruction','{"kind":"human"}',?,'queued')`).run(id, '0'.repeat(64), at);
  const withRequests = after.advance(h.db, [{ kind: 'request', id: 'z-earlier' }, { kind: 'request', id: 'a-later' }], pv(3)).next;
  const requested = withRequests.bundle('T5')!.requests.filter(request => ['z-earlier', 'a-later'].includes(request.id));
  assert.deepEqual(requested.map(request => request.id), ['a-later', 'z-earlier']);
  assert.deepEqual(aggregateFactsOf(withRequests, 'T5'), { scopes: ['root', 'P1'], listed: true, menuRunning: false });
  fileVersions.set('T5', 'first');
  const withFiles = withRequests.advance(h.db, [{ kind: 'files', id: 'T5' }], pv(4)).next;
  assert.equal(withRequests.bundle('T5')!.fileVersion, '');
  assert.equal(withFiles.bundle('T5')!.fileVersion, 'first');
  fileVersions.set('T5', 'later');
  assert.equal(withFiles.bundle('T5')!.fileVersion, 'first');
  config.environment.attachmentBytes = 2048; config.settings.profiles.add('later');
  const withConfig = withFiles.advance(h.db, [{ kind: 'config', id: 'config.yaml' }], pv(5)).next;
  assert.equal(withFiles.environment().attachmentBytes, 1024);
  assert.equal(withFiles.seatSettings().profiles.has('later'), false);
  assert.equal(withConfig.environment().attachmentBytes, 2048);
  assert.equal(withConfig.seatSettings().profiles.has('later'), true);
  assert.equal(withConfig.bundle('T5'), withFiles.bundle('T5'));
});

test('mixed Task updates read each modified Request once for its owner', t => {
  const h = fixture(t), before = h.load();
  const { resultHead: _, ...run } = before.run('R7')!;
  h.db.prepare(`UPDATE requests SET delivery_state='aborted' WHERE id='fixture-request-3'`).run();
  h.db.prepare(`INSERT INTO runs(id,record,prompt) VALUES (8,?,'Synthetic retry')`).run(
    JSON.stringify({ ...run, id: 'R8', firstRunId: run.id, attempt: 1 }));

  const requests = t.mock.method(RunStore.prototype, 'getRequest');
  const after = before.advance(h.db, [{ kind: 'request', id: 'fixture-request-3' }, { kind: 'run', id: 'R8' }], pv(2)).next;

  assert.equal(after.bundle('T4')!.requests.find(request => request.id === 'fixture-request-3')?.deliveryState, 'aborted');
  assert.equal(after.bundle('T8')!.requests.find(request => request.id === 'fixture-request-7')?.runId, 'R8');
  const changed = requests.mock.calls.map(({ arguments: [id] }) => id)
    .filter(id => id === 'fixture-request-3' || id === 'fixture-request-7').sort();
  assert.deepEqual(changed, ['fixture-request-3', 'fixture-request-7']);
});

test('History reverse references cover exactly the Tasks named across all own and direct-child events', async t => {
  const h = fixture(t);
  log(h.db, 'T6', 'named-question', { kind: 'asked', askedTo: 'T4', decide: [{ choice: 'Synthetic choice' }], actor: { kind: 'placement', placementId: 'fixture-placement-2' } });
  log(h.db, 'T5', 'named-dependency', { kind: 'dependencies_changed', dependencies: { after: ['T4'], previous: ['T6'] } });
  h.db.prepare("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id='T3') WHERE external_id='T7'").run();
  h.db.prepare("UPDATE runs SET record=json_set(record,'$.state','joined','$.into','R4') WHERE id=3").run();
  log(h.db, 'T7', 'named-cause', { toState: 'done', runId: 'R4' });
  h.db.prepare("INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at) VALUES ('named-return','T4','question','named-question',?)").run(at);
  h.db.prepare("INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at) VALUES ('named-return','fixture-request-3',?)").run(at);
  const records = h.load();
  // The oracle is the History a reader opens: the Tasks each one names, over its whole window.
  const { ProjectedHistory } = await import('@alpacawork/backend/test-dist/receiver/task-reads.js');
  const histories = new ProjectedHistory();
  const frame = { generation: 'history-reference-oracle', pv: pv(1), records, requiredPv: { history: {} } } as unknown as PublishedFrame;
  const expected = new Map<string, Set<string>>();
  for (const id of records.taskIds()) {
    const all = histories.events(frame, id);
    const window = histories.read(frame, id, all.length ? { mode: 'since', since: historyCursor(all.at(-1)!), keep: HISTORY_WINDOW_MAX } : { mode: 'latest' });
    assert.equal(window.hasOlder, false, `${id}'s whole History is read`);
    // What a turn's work says itself is a place alone in the window; its Task's change still reaches the work.
    for (const name of new Set([...Object.keys(window.tasks ?? {}), ...window.events.map(event => event.taskId)])) {
      const refs = expected.get(name) ?? new Set<string>(); refs.add(id); expected.set(name, refs);
    }
  }
  for (const id of records.taskIds()) assert.deepEqual(records.historyReferrers(id), [...expected.get(id) ?? []].sort(), id);
});

test('frozen History reopens previously read windows without loading unchanged records', async t => {
  const h = fixture(t), history = new ProjectedHistory(), journal = new ChangeLog();
  const task = 'T3', child = 'T7', parent = 'P1', cause = 'T6';
  log(h.db, task, 'history-parent', { kind: 'dependencies_changed', dependencies: { after: [parent], previous: [] } });
  log(h.db, 'T6', 'history-source', { kind: 'asked', askedTo: 'T7',
    decide: [{ choice: 'Synthetic choice' }], actor: { kind: 'placement', placementId: 'fixture-placement-6' } });
  log(h.db, 'T7', 'history-follow-up', { kind: 'asked', askedTo: 'T3', runId: 'R6',
    decide: [{ choice: 'Synthetic choice' }], actor: { kind: 'placement', placementId: 'fixture-placement-7' } });
  log(h.db, 'T7', 'history-follow-up-withdrawn', { kind: 'question_withdrawn', questionId: 'history-follow-up' });
  h.db.exec(`UPDATE tasks SET base_state='done',hold=0 WHERE kind='task';
    INSERT INTO return_resolutions(return_id,reason,at) SELECT id,'migrated_handled',created_at FROM returns;
    INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at) VALUES ('history-delivery','T7','question','history-source','${at}');
    INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at,received_at,consumed_at)
      VALUES ('history-delivery','fixture-request-6','${at}','${at}','${at}')`);
  const closeWriter = openServerWriter(h.root);
  const store = new ControlStore(h.root), changes = keepControlChanges(h.root, journal);
  const owner = new ProjectionOwner({ root: h.root, log: journal, history, generation: 'history-reopen',
    locations: () => ({}), published: () => {}, personal: async () => ({
      person: { settings: null, notices: null, snippets: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null }) });
  t.after(async () => { await owner.close(); changes.close(); store.close(); closeWriter(); });
  await owner.start();
  const first = owner.current!;
  assert.ok(first.records.frozenVersion(task));
  assert.ok(first.records.frozenVersion(child));
  const read = (frame: PublishedFrame) => withFrozenReads(() => history.read(frame, task));
  const opened = read(first);
  assert.ok(opened.events.some(event => event.causes?.some(item => item.taskId === cause)));
  const older = { mode: 'older', before: historyCursor(opened.events[0]!), limit: 1 } as const;
  const firstOlder = withFrozenReads(() => history.read(first, task, older));
  assert.ok(firstOlder.events.length);
  const publish = async (id: string, title: string) => {
    productWrite(store, [{ kind: 'task', id }], db => {
      db.prepare('UPDATE tasks SET title=?,revision=revision+1 WHERE external_id=?').run(title, id);
    });
    return owner.read(journal.latest);
  };
  const unrelated = await publish('T11', 'Unrelated title');
  const reads = t.mock.method(Object.getPrototypeOf(unrelated.records), 'readFrozenBundle');
  const withCurrentPv = { ...opened, sourcePv: unrelated.pv };
  assert.deepEqual(read(unrelated), withCurrentPv);
  const previousWindow = withFrozenReads(() => history.read(unrelated, task, older));
  assert.deepEqual(previousWindow, { ...firstOlder, sourcePv: unrelated.pv });
  assert.equal(reads.mock.callCount(), 0);

  const updated = await publish(cause, 'Renamed cause task');
  assert.equal(read(updated).tasks?.[cause]?.title, 'Renamed cause task');
  for (const [id, title] of [[child, 'Renamed child task'], [parent, 'Renamed parent project']] as const) {
    assert.notEqual(opened.tasks?.[id]?.title, undefined);
    assert.equal(read(await publish(id, title)).tasks?.[id]?.title, title);
  }
  const lifecycle = async (state: 'doing' | 'done') => {
    productWrite(store, [{ kind: 'task', id: task }], db => {
      db.prepare('UPDATE tasks SET base_state=?,revision=revision+1 WHERE external_id=?').run(state, task);
    });
    return owner.read(journal.latest);
  };
  const resident = await lifecycle('doing');
  assert.equal(resident.records.frozenVersion(task), undefined);
  read(resident);
  const frozen = await lifecycle('done');
  assert.ok(frozen.records.frozenVersion(task));
  const fresh = new ProjectedHistory();
  const windows = [{ mode: 'latest' } as const, older];
  const expected = windows.map(window => withFrozenReads(() => fresh.read(frozen, task, window)));
  const simultaneous = await Promise.all(windows.map(window => withFrozenReads(() => history.readAsync(frozen, task, window))));
  assert.deepEqual(simultaneous, expected);
  const next = await publish('T11', 'Another unrelated title');
  reads.mock.resetCalls();
  const reopened = await Promise.all(windows.map(window => withFrozenReads(() => history.readAsync(next, task, window))));
  assert.deepEqual(reopened, expected.map(value => ({ ...value, sourcePv: next.pv })));
  assert.equal(reads.mock.callCount(), 0);
});

test('a frozen Task only reloads when activity changes its Run file facts', async t => {
  const h = fixture(t), journal = new ChangeLog();
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id IN ('T5','T14')").run();
  let files: RunFileRecord = { activity: null, errorCause: undefined };
  const options = {
    root: h.root, generation: 'activity-while-frozen', log: journal, locations: () => ({}), published: () => {},
    observations: { runFiles: (run: { id: string }) => run.id === 'R4' ? files : { activity: null, errorCause: undefined } },
    personal: async () => ({
      person: { settings: null, snippets: null, coordinator: null }, presence: { state: 'away' as const }, host: null, coordinatorWork: null,
    }),
  };
  const owner = new ProjectionOwner(options);
  t.after(() => owner.close());
  await owner.start();
  const before = owner.current!;
  const beforeVersions = new Map([...before.records.taskIds()].map(id => [id, before.records.frozenVersion(id)]));
  assert.ok(beforeVersions.get('T5'));
  assert.ok(beforeVersions.get('T14'));

  const frozenReads = t.mock.method(Object.getPrototypeOf(before.records), 'readFrozenBundle');
  const taskReads = t.mock.method(RunStore.prototype, 'readReturnPage');
  const publish = () => owner.read(journal.append([{ kind: 'activity', id: 'R4' }]));
  const unchanged = await publish();
  assert.equal(frozenReads.mock.callCount(), 0);
  assert.equal(taskReads.mock.callCount(), 0);
  assert.equal(unchanged.records.frozenVersion('T5'), beforeVersions.get('T5'));
  assert.deepEqual(unchanged.requiredPv, before.requiredPv);
  taskReads.mock.restore();
  frozenReads.mock.restore();

  files = { activity: null, errorCause: 'weekly_limit' };
  const after = await publish();
  assert.notEqual(after.records.frozenVersion('T5'), beforeVersions.get('T5'));
  assert.equal(after.records.runErrorCause('T5', 'R4'), 'weekly_limit');
  for (const [id, version] of beforeVersions)
    if (id !== 'T5' && version) assert.equal(after.records.frozenVersion(id), version, id);

  const full = new ProjectionOwner({ ...options, log: new ChangeLog(), readOnly: () => true });
  t.after(() => full.close());
  const freeze = t.mock.method(DatabaseWorkspaceRecords.prototype, 'freezeTask', () => false);
  try { await full.start(); } finally { freeze.mock.restore(); }
  const compare = (frame: PublishedFrame) => withFrozenReads(() => {
    const { sourcePv: _viewVersion, ...view } = buildView(frame, 'T5');
    const history = new ProjectedHistory().read(frame, 'T5');
    return { view, events: history.events };
  });
  assert.deepEqual(compare(after), compare(full.current!));
});

test('a context window written in the settings reaches every working Run\'s ring on the settings change alone', t => {
  const h = fixture(t);
  h.db.prepare(`UPDATE runs SET record=json_set(record,'$.state','running','$.ended_at',NULL,'$.exit',NULL,'$.reason',NULL,
    '$.agent','codex','$.launch.adapter','codex','$.launch.values',json('{"model":"gpt-6.2-sol"}')) WHERE id=4`).run();
  mkdirSync(runFolder(h.root, 'R4'), { recursive: true });
  writeFileSync(join(runFolder(h.root, 'R4'), 'activity.json'), JSON.stringify({ at, kind: 'output', toolName: null, doing: null, note: null,
    context: { usedTokens: 150_000, compacted: false, observedAt: at }, steps: [] }));
  const before = emptyWorkspaceRecords(h.root).load(h.db, pv(1), h.observer.marks());
  const window = (records: DatabaseWorkspaceRecords) => records.bundle('T5')!.runFiles!.get('R4')!.activity!.context;
  assert.deepEqual([window(before)!.windowTokens, window(before)!.windowFrom], [475_000, 'default']);
  const file = join(h.root, 'config.yaml'), config = parse(readFileSync(file, 'utf8')) ?? {};
  config.agents = { ...config.agents, codex: { ...config.agents?.codex, context: { 'gpt-6.2-sol': { window: 300_000 } } } };
  writeFileSync(file, stringify(config));
  const after = before.advance(h.db, [{ kind: 'config', id: 'config.yaml' }], pv(2)).next;
  assert.deepEqual([window(after)!.windowTokens, window(after)!.windowFrom], [300_000, 'setting']);
});

test('record_changes triggers in SQLite match recordChangeTriggerSpecs and watch rowid, ledger columns, and unique columns without table functions or WITHOUT ROWID', t => {
  const h = fixture(t);
  const expected = recordChangeTriggerSpecs().map(spec => ({
    name: spec.name,
    table: spec.table,
    sql: spec.sql.replace(/\s+/g, ' ').trim(),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const actual = h.db.prepare(
    "SELECT name, tbl_name AS tbl, sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'record_changes_%' ORDER BY name",
  ).all().map(row => ({
    name: String(row.name),
    table: String(row.tbl),
    sql: String(row.sql).replace(/\s+/g, ' ').trim(),
  }));
  // 3 triggers (i/u/d) per ledger table.
  assert.equal(actual.length, Object.keys(recordColumnRules).length * 3);
  assert.deepEqual(actual, expected);
  for (const trigger of actual) {
    assert.ok(!/\bpragma_/i.test(trigger.sql), `${trigger.name}: trigger must not use pragma table-valued functions`);
  }
  const byName = new Map(actual.map(item => [item.name, item]));
  for (const [table, rules] of Object.entries(columnRules)) {
    const tableSql = String(h.db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)!.sql);
    assert.ok(!/\bwithout\s+rowid\b/i.test(tableSql), `${table}: ledger tables must not be WITHOUT ROWID`);
    assert.doesNotThrow(() => h.db.prepare(`SELECT rowid FROM "${table}" LIMIT 0`).all(), `${table}: rowid must be selectable`);

    const updateTrigger = byName.get(`record_changes_${table}_u`);
    assert.ok(updateTrigger, `${table}: missing UPDATE trigger`);
    const whenMatch = /\bWHEN\s+([\s\S]+?)\s+BEGIN\b/i.exec(updateTrigger.sql);
    assert.ok(whenMatch, `${table}: UPDATE trigger missing WHEN clause`);
    const whenClause = whenMatch[1]!;
    const watches = (col: string) => whenClause.includes(`OLD.${col} IS NOT NEW.${col}`);
    assert.ok(watches('rowid'), `${table}: UPDATE trigger must watch rowid`);
    for (const col of rules.flatMap(rule => rule.columns.split(' ')).map(c => c === 'ROWID' ? 'rowid' : c)) {
      assert.ok(watches(col), `${table}: UPDATE trigger must watch ledger column ${col}`);
    }
    const tableCols = (h.db.prepare(`PRAGMA table_xinfo("${table}")`).all() as { name: string }[]).map(c => c.name);
    const indexes = h.db.prepare(`PRAGMA index_list("${table}")`).all() as { name: string; unique: number }[];
    for (const idx of indexes) {
      if (idx.unique !== 1) continue;
      const idxCols = h.db.prepare(`PRAGMA index_info("${idx.name}")`).all() as { cid: number; name: string | null }[];
      for (const info of idxCols) {
        if (info.name !== null) {
          assert.ok(watches(info.name), `${table}: UPDATE trigger must watch unique index column ${idx.name}.${info.name}`);
        } else {
          const idxSql = String(h.db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=?").get(idx.name)?.sql ?? '');
          const exprPart = idxSql.slice(idxSql.indexOf('('));
          for (const col of tableCols) {
            if (new RegExp(`\\b${col}\\b`).test(exprPart)) {
              assert.ok(watches(col), `${table}: UPDATE trigger must watch expression unique index column ${idx.name}.${col}`);
            }
          }
        }
      }
    }
  }
});

test('no-op UPDATEs emit zero record_changes rows', t => {
  const h = fixture(t);
  const count = () => Number(h.db.prepare('SELECT count(*) AS n FROM record_changes').get()!.n);
  h.db.exec('DELETE FROM record_changes');
  assert.equal(count(), 0);
  h.db.prepare("UPDATE tasks SET title=title, base_state=base_state, hold=hold, revision=revision WHERE external_id='T5'").run();
  h.db.prepare("UPDATE requests SET delivery_state=delivery_state, ai_stack=ai_stack WHERE id='fixture-request-4'").run();
  h.db.prepare('UPDATE runs SET record=record, result_state=result_state WHERE id=4').run();
  h.db.prepare("UPDATE placements SET responsible=responsible, revision=revision WHERE task_id='T5'").run();
  assert.equal(count(), 0);
});

test('record_changes covers every ledger table and column across INSERT, UPDATE, DELETE, owner move, INSERT OR REPLACE, and cascading DELETE', t => {
  const h = fixture(t);
  t.mock.method(console, 'error', () => {});
  const uuidOf = (ext: string) => String(h.db.prepare('SELECT id FROM tasks WHERE external_id=?').get(ext)!.id);
  const p1Uuid = uuidOf('P1'), t5Uuid = uuidOf('T5'), t6Uuid = uuidOf('T6');
  const convId = '00000000-0000-4000-8000-000000000302';
  let version = 1;
  let held = h.load();
  const touchedTables = new Set<string>();
  const touchedColumns = new Map<string, Set<string>>();
  const markCols = (table: string, cols: readonly string[]) => {
    const set = touchedColumns.get(table) ?? new Set<string>();
    for (const c of cols) set.add(c);
    touchedColumns.set(table, set);
  };

  // Helper: execute one mutation, then verify:
  // (a) every changed (task, part) in fresh bundles, every changed project schema, and every changed conversation
  //     is covered by the decoded `record_changes` resolution;
  // (b) `advance(db, [], pv)` (with zero declared keys) matches a fresh full `load(db, pv)` identically.
  const verifyStep = (label: string, table: string, cols: readonly string[], mutate: () => void) => {
    touchedTables.add(table);
    markCols(table, cols);
    const beforeLoad = h.load();
    const beforeSeq = held.resolvedSeq();
    mutate();
    const unseen = h.db.prepare(
      'SELECT seq, tbl, op, old_pk, new_pk, old_link, new_link FROM record_changes WHERE seq > ? ORDER BY seq',
    ).all(beforeSeq) as unknown as RecordChangeRow[];
    assert.ok(unseen.length > 0, `${label}: expected record_changes row(s) after seq ${beforeSeq}`);
    assert.ok(unseen.some(row => row.tbl === table), `${label}: expected trigger row for table ${table}`);

    // Compute (a): the resolved (task, part) / schema / conversation set purely from `record_changes`.
    const resolvedParts = new Map<string, Set<string>>();
    const resolvedSchemas = new Set<string>();
    const resolvedConversations = new Set<string>();
    const resolvedKeys = new Set<string>();
    const addParts = (task: string, list: readonly string[]) => {
      const set = resolvedParts.get(task) ?? new Set<string>();
      for (const p of list) set.add(p);
      resolvedParts.set(task, set);
    };
    const joined = joinedMessagesAt(h.db);
    for (const row of unseen) {
      const decoded = held.decodeRecordChange(h.db, row);
      const normalized = recordKeys(h.db, decoded.keys);
      for (const key of normalized) {
        resolvedKeys.add(`${key.kind}:${key.id}`);
        if (key.kind === 'project_field') resolvedSchemas.add(key.id);
        if (key.kind === 'conversation') resolvedConversations.add(key.id);
        const owner = key.kind in ownerLookup ? ownerLookup[key.kind as keyof typeof ownerLookup](h.db, [key.id]).get(key.id) : undefined;
        const previousOwner = held['identities'].get(`${key.kind}:${key.id}`)?.primary;
        const owners = [...new Set([
          ...(owner?.task ? [owner.task] : []),
          ...(previousOwner?.task ? [previousOwner.task] : []),
          ...decoded.extraOwners,
        ])];
        const messages = [...new Set([
          ...(owner?.coordinator ? [owner.coordinator] : []),
          ...(previousOwner?.coordinator ? [previousOwner.coordinator] : []),
        ])];
        for (const [task, list] of bundleReadsForKey(h.db, key, owners, {
          messages,
          messageTasks: id => held.messageTasks(id),
          joinedToRequest: id => joined({ request: id }),
        })) addParts(task, list);
      }
      for (const reqId of decoded.closedRequests) {
        const sender = h.db.prepare(`SELECT caller.task_id FROM runs r JOIN runs caller ON caller.id=CAST(substr(r.caller_run,2) AS INTEGER)
          WHERE r.request_id=? AND r.attempt=0`).get(reqId);
        if (sender?.task_id != null) addParts(String(sender.task_id), ['unclosedSent']);
      }
    }

    const freshLoad = h.load();
    const allTasks = new Set([...beforeLoad.taskIds(), ...freshLoad.taskIds()]);
    for (const id of allTasks) {
      const beforeBundle = beforeLoad.bundle(id), afterBundle = freshLoad.bundle(id);
      if (!beforeBundle || !afterBundle) {
        assert.ok(resolvedParts.has(id) || unseen.some(row => row.tbl === 'tasks' && (row.old_pk === id || row.new_pk === id)),
          `${label}: created/deleted task ${id} missing from decoded resolution`);
        continue;
      }
      for (const part of Object.keys(afterBundle) as (keyof typeof afterBundle & string)[]) {
        if (part === 'fileVersion') continue;
        if (JSON.stringify(normalize(beforeBundle[part])) !== JSON.stringify(normalize(afterBundle[part]))) {
          const acceptedParts = part === 'resultStates' ? ['runs']
            : part === 'headRunIds' ? ['runs', 'placements', 'requests']
            : part === 'runFiles' ? ['runs', 'runFiles']
            : part === 'returnCauseTasks' ? ['returns']
            : part === 'checklistVerdictVersions' ? ['checklist']
            : [part];
          const got = resolvedParts.get(id);
          assert.ok(acceptedParts.some(p => got?.has(p)),
            `${label}: changed (${id}, ${part}) missing from decoded resolution (${JSON.stringify([...got ?? []])})`);
        }
      }
      if (afterBundle.task.meta.kind === 'project'
        && JSON.stringify(beforeLoad.schemaOf(id)) !== JSON.stringify(freshLoad.schemaOf(id))) {
        assert.ok(resolvedSchemas.has(id), `${label}: changed project schema ${id} missing from decoded resolution`);
      }
    }
    const convSnap = (records: DatabaseWorkspaceRecords, cid: string) => ({
      conversation: records.conversation(cid),
      records: records['conversationIdentities'].values(cid).map((key: string) => {
        const colon = key.indexOf(':'), kind = key.slice(0, colon), identity = key.slice(colon + 1);
        return [key, kind === 'request' ? records['coordinatorRequests'].get(identity) : records['runs'].get(identity)] as const;
      }),
    });
    const allConvs = new Set([...beforeLoad.conversationIds(), ...freshLoad.conversationIds()]);
    for (const cid of allConvs) {
      const before = convSnap(beforeLoad, cid), after = convSnap(freshLoad, cid);
      const oldRows = new Map<string, unknown>(before.records), newRows = new Map<string, unknown>(after.records);
      for (const key of new Set([...oldRows.keys(), ...newRows.keys()])) {
        if (oldRows.has(key) !== newRows.has(key)
          || JSON.stringify(normalize(oldRows.get(key))) !== JSON.stringify(normalize(newRows.get(key)))) {
          assert.ok(resolvedKeys.has(key), `${label}: missing changed record ${key}`);
        }
      }
      if (JSON.stringify(normalize(before.conversation)) !== JSON.stringify(normalize(after.conversation))) {
        assert.ok(resolvedConversations.has(cid), `${label}: changed conversation ${cid} missing from decoded resolution`);
      }
    }

    // Verify (b): advancing with ZERO declared keys recovers the exact fresh full-load snapshot.
    held = held.advance(h.db, [], pv(++version), [], { changes: { rows: unseen, sequence: recordSequence(h.db) }, marks: h.observer.marks() }).next;
    assert.deepEqual(snapshot(held), snapshot(freshLoad), `${label}: advance([], record_changes) snapshot mismatch`);
    for (const cid of allConvs) {
      assert.deepEqual(normalize(convSnap(held, cid)), normalize(convSnap(freshLoad, cid)),
        `${label}: conversation ${cid} mismatch`);
      assert.equal(held.verifyConversation(h.db, cid), true, `${label}: verifyConversation(${cid})`);
    }
    return unseen;
  };

  // 1. tasks: INSERT, UPDATE every mutable column, owner/parent move, DELETE
  const tempTaskUuid = randomUUID();
  verifyStep('tasks INSERT', 'tasks', ['id', 'number', 'external_id', 'kind', 'project_task_id', 'created_at', 'parent_id', 'title', 'lifecycle', 'base_state', 'hold', 'state', 'user_requested', 'settings', 'analysis_subject', 'revision', 'updated_at'], () => {
    h.db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',90,?,?,'Temp task','active','todo',0,0,NULL,NULL,1,?,?)`).run(tempTaskUuid, p1Uuid, p1Uuid, at, at);
  });
  verifyStep('tasks UPDATE mutable columns + parent_id move', 'tasks', ['parent_id', 'title', 'lifecycle', 'base_state', 'hold', 'state', 'user_requested', 'analysis_subject', 'revision', 'updated_at'], () => {
    h.db.prepare(`UPDATE tasks SET parent_id=?, title='Renamed temp', lifecycle='archived', base_state='done', hold=1, user_requested=1,
      analysis_subject='{"kind":"task","task":"T5"}', revision=2, updated_at='2026-11-17T00:00:00.000Z' WHERE id=?`).run(t5Uuid, tempTaskUuid);
  });
  verifyStep('tasks UPDATE project settings', 'tasks', ['settings', 'revision'], () => {
    h.db.prepare(`UPDATE tasks SET settings='{"color":"#112233"}', revision=revision+1 WHERE id=?`).run(p1Uuid);
  });
  // Identifier change: changing tasks.number rewrites external_id (T90 -> T91); fixed column emits op='X' with both old_pk and new_pk.
  const renameRows = verifyStep('tasks UPDATE number (identifier change)', 'tasks', ['number', 'external_id'], () => {
    h.db.prepare('UPDATE tasks SET number=91, revision=revision+1 WHERE id=?').run(tempTaskUuid);
  });
  assert.ok(renameRows.some(row => row.tbl === 'tasks' && row.op === 'X' && row.old_pk === 'T90' && row.new_pk === 'T91'),
    'fixed-column identifier change must record op=X with both old_pk and new_pk');
  assert.equal(held.summary('T90'), undefined, 'old external_id must be removed after catch-up');
  assert.ok(held.summary('T91'), 'new external_id must exist after catch-up');
  verifyStep('tasks DELETE', 'tasks', ['external_id'], () => {
    h.db.prepare('DELETE FROM tasks WHERE id=?').run(tempTaskUuid);
  });

  // 2. task_values: INSERT, UPDATE, INSERT OR REPLACE, DELETE
  const unusedField = 'cov_unused_field';
  h.db.prepare('INSERT INTO field_defs(id,definition,updated_at) VALUES (?,?,?)').run(
    unusedField, JSON.stringify({ ...held.catalog().get('notes')!, id: unusedField, title: 'Coverage field', required: false }), at);
  held = h.load();
  verifyStep('task_values INSERT', 'task_values', ['task_id', 'field_id', 'value'], () => {
    h.db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,?,'"First note"')`).run(t5Uuid, unusedField);
  });
  verifyStep('task_values UPDATE', 'task_values', ['value'], () => {
    h.db.prepare(`UPDATE task_values SET value='"Updated note"' WHERE task_id=? AND field_id=?`).run(t5Uuid, unusedField);
  });
  verifyStep('task_values INSERT OR REPLACE', 'task_values', ['task_id', 'field_id', 'value'], () => {
    h.db.prepare(`INSERT OR REPLACE INTO task_values(task_id,field_id,value) VALUES (?,?,'"Replaced note"')`).run(t5Uuid, unusedField);
  });
  verifyStep('task_values DELETE', 'task_values', ['task_id', 'field_id'], () => {
    h.db.prepare('DELETE FROM task_values WHERE task_id=? AND field_id=?').run(t5Uuid, unusedField);
  });

  // 3. task_dependencies: INSERT, UPDATE, DELETE
  verifyStep('task_dependencies INSERT', 'task_dependencies', ['task_id', 'after_task_id'], () => {
    h.db.prepare("INSERT INTO task_dependencies(task_id,after_task_id) VALUES ('T5','T3')").run();
  });
  verifyStep('task_dependencies UPDATE owner/target', 'task_dependencies', ['task_id', 'after_task_id'], () => {
    h.db.prepare("UPDATE task_dependencies SET task_id='T6', after_task_id='T4' WHERE task_id='T5' AND after_task_id='T3'").run();
  });
  verifyStep('task_dependencies DELETE', 'task_dependencies', ['task_id', 'after_task_id'], () => {
    h.db.prepare("DELETE FROM task_dependencies WHERE task_id='T6' AND after_task_id='T4'").run();
  });

  // 4. task_log & 5. log_texts: INSERT
  verifyStep('task_log INSERT', 'task_log', ['ROWID', 'id', 'task_id', 'ordinal', 'entry', 'request_id', 'note_title', 'note_description', 'event_sequence'], () => {
    log(h.db, 'T5', 'cov-log-1', { kind: 'answered', questionId: 'cov-q-1' });
  });
  verifyStep('log_texts INSERT', 'log_texts', ['log_id', 'text'], () => {
    h.db.prepare("INSERT INTO log_texts(log_id,text) VALUES ('cov-log-1','Full answer body')").run();
  });

  // 6. result_decisions: INSERT
  verifyStep('result_decisions INSERT', 'result_decisions', ['ROWID', 'id', 'task_id', 'source_id', 'at', 'origin', 'actor_kind', 'actor_task_id', 'actor_placement_id', 'actor_run_id', 'actor_context', 'subject_request_id', 'subject_run_id', 'subject_log_id', 'question_id', 'code', 'cause', 'aspects', 'note'], () => {
    h.db.prepare(`INSERT INTO result_decisions(id,task_id,source_id,at,origin,actor_kind,code,aspects,note)
      VALUES ('cov-dec-1','T5','cov-log-1',?,'review','user','adopted','[]',NULL)`).run(at);
  });

  // 7. placements: INSERT, UPDATE mutable cols, owner move, INSERT OR REPLACE, DELETE
  const agentId = 'cov-agent-1';
  h.db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run(agentId, at);
  verifyStep('placements INSERT', 'placements', ['id', 'task_id', 'started_at', 'agent_id', 'ai_prefix', 'ended_at', 'profile_key', 'responsible', 'revision'], () => {
    h.db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
      VALUES ('cov-pl-1','T5',?,'default',0,1,?,NULL)`).run(agentId, at);
  });
  verifyStep('placements UPDATE mutable + owner move', 'placements', ['task_id', 'agent_id', 'ai_prefix', 'ended_at', 'profile_key', 'responsible', 'revision'], () => {
    h.db.prepare(`UPDATE placements SET task_id='T6', ai_prefix='["p"]', ended_at=?, profile_key='alt', revision=2 WHERE id='cov-pl-1'`).run(at);
  });
  const replaceRows = verifyStep('placements INSERT OR REPLACE', 'placements', ['id', 'task_id', 'revision'], () => {
    h.db.prepare(`INSERT OR REPLACE INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
      VALUES ('cov-pl-1','T5',?,'default',0,3,?,NULL)`).run(agentId, at);
  });
  // With PRAGMA recursive_triggers=ON, INSERT OR REPLACE emits both the deleted row ('D' with old_link) and the inserted row ('I').
  assert.ok(replaceRows.some(row => row.tbl === 'placements' && row.op === 'D' && row.old_pk === 'cov-pl-1' && row.old_link === 'T6'),
    'INSERT OR REPLACE must emit a DELETE row naming the prior owner');
  assert.ok(replaceRows.some(row => row.tbl === 'placements' && row.op === 'I' && row.new_pk === 'cov-pl-1' && row.new_link === 'T5'),
    'INSERT OR REPLACE must emit an INSERT row naming the new owner');
  verifyStep('placements DELETE', 'placements', ['id', 'task_id'], () => {
    h.db.prepare("DELETE FROM placements WHERE id='cov-pl-1'").run();
  });

  // Frozen owner + INSERT OR REPLACE: frozen Tasks drop non-retained identities, so the DELETE trigger's old_link
  // is required to evict the replaced placement from the frozen owner's bundle.
  {
    const frozenUuid = randomUUID();
    h.db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
      VALUES (?,'task',92,?,?,'Frozen owner','active','done',0,0,NULL,NULL,1,?,?)`).run(frozenUuid, p1Uuid, p1Uuid, at, at);
    h.db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
      VALUES ('cov-frozen-pl','T92',?,'default',0,1,?,?)`).run(agentId, at, at);
    const frozenSetupRows = h.db.prepare(
      'SELECT seq, tbl, op, old_pk, new_pk, old_link, new_link FROM record_changes WHERE seq > ? ORDER BY seq',
    ).all(held.resolvedSeq()) as unknown as RecordChangeRow[];
    held = held.advance(h.db, [], pv(++version), [], {
      changes: { rows: frozenSetupRows, sequence: recordSequence(h.db) },
      marks: h.observer.marks(),
    }).next;
    assert.equal(withFrozenReads(() => held.freezeTask('T92')), true, 'T92 should freeze cleanly');
    assert.equal(held.isFrozen('T92'), true);

    const frozenReplaceRows = verifyStep('placements INSERT OR REPLACE from frozen owner', 'placements', ['id', 'task_id', 'revision'], () => {
      h.db.prepare(`INSERT OR REPLACE INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
        VALUES ('cov-frozen-pl','T5',?,'default',0,2,?,NULL)`).run(agentId, at);
    });
    assert.ok(frozenReplaceRows.some(row => row.tbl === 'placements' && row.op === 'D' && row.old_pk === 'cov-frozen-pl' && row.old_link === 'T92'));
    assert.equal(withFrozenReads(() => held.bundle('T92')!.placements.some(pl => pl.id === 'cov-frozen-pl')), false,
      'replaced placement must be removed from the frozen prior owner');
    assert.equal(held.bundle('T5')!.placements.some(pl => pl.id === 'cov-frozen-pl'), true);

    verifyStep('placements DELETE frozen replacement cleanup', 'placements', ['id', 'task_id'], () => {
      h.db.prepare("DELETE FROM placements WHERE id='cov-frozen-pl'").run();
    });
    verifyStep('tasks DELETE frozen owner cleanup', 'tasks', ['external_id'], () => {
      h.db.prepare('DELETE FROM tasks WHERE id=?').run(frozenUuid);
    });
  }

  // 8. wait_cycles: INSERT, UPDATE closed_at, DELETE
  verifyStep('wait_cycles INSERT', 'wait_cycles', ['id', 'task_id', 'opened_at', 'closed_at'], () => {
    h.db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('cov-wc-1','T5',?)").run(at);
  });
  verifyStep('wait_cycles UPDATE closed_at', 'wait_cycles', ['closed_at'], () => {
    h.db.prepare("UPDATE wait_cycles SET closed_at=? WHERE id='cov-wc-1'").run(at);
  });
  verifyStep('wait_cycles DELETE', 'wait_cycles', ['id', 'task_id'], () => {
    h.db.prepare("DELETE FROM wait_cycles WHERE id='cov-wc-1'").run();
  });

  // 9. coordinator_conversations: INSERT, UPDATE all ledger cols, and verify visible_turns emits 0 rows
  verifyStep('coordinator_conversations INSERT', 'coordinator_conversations', ['id', 'started_at', 'cleared_at', 'memo_text', 'memo_updated_at', 'memo_through_turn_no'], () => {
    h.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(convId, at);
  });
  verifyStep('coordinator_conversations UPDATE', 'coordinator_conversations', ['cleared_at', 'memo_text', 'memo_updated_at', 'memo_through_turn_no'], () => {
    h.db.prepare(`UPDATE coordinator_conversations SET cleared_at=?, memo_text='Memo', memo_updated_at=?, memo_through_turn_no=1 WHERE id=?`).run(at, at, convId);
  });
  {
    const beforeSeq = held.resolvedSeq();
    h.db.prepare('UPDATE coordinator_conversations SET visible_turns=99 WHERE id=?').run(convId);
    const rows = h.db.prepare('SELECT * FROM record_changes WHERE seq > ?').all(beforeSeq);
    assert.deepEqual(rows, [], 'updating only visible_turns must emit zero record_changes rows');
  }

  // 10. requests: INSERT task + coordinator, UPDATE mutable cols, DELETE
  verifyStep('requests INSERT task request', 'requests', ['ROWID', 'id', 'task_id', 'conversation_id', 'about_run_id', 'answers_question', 'author', 'body', 'head_run_id', 'mode', 'placement_id', 'placement_revision', 'purpose', 'reason', 'reply_to', 'submitted_at', 'task_hash', 'wait_cycle_id', 'delivery_state'], () => {
    h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT 'cov-req-1',task_id,placement_id,placement_revision,task_hash,mode,'Coverage req',purpose,'{"kind":"human"}',submitted_at,'queued'
      FROM requests WHERE id='fixture-request-4'`).run();
  });
  const convReqRows = verifyStep('requests INSERT coordinator request', 'requests', ['conversation_id', 'coordinator_files_expired_at', 'coordinator_tasks_set', 'coordinator_input', 'coordinator_turn_no', 'ai_stack', 'ai_explicit', 'ai_prefix'], () => {
    h.db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES ('cov-creq-1',?,'new','Coordinator msg','instruction','{"kind":"human"}',?,'queued',1)`).run(convId, at);
  });
  assert.deepEqual([...new Set(convReqRows.map(row => row.tbl))], ['requests'],
    'adding a coordinator Request must emit only requests rows (visible_turns trigger must not emit coordinator_conversations)');
  verifyStep('requests UPDATE mutable columns', 'requests', ['delivery_state', 'coordinator_files_expired_at', 'coordinator_tasks_set', 'coordinator_input', 'coordinator_turn_no', 'ai_stack', 'ai_explicit', 'ai_prefix'], () => {
    h.db.prepare(`UPDATE requests SET delivery_state='aborted', coordinator_files_expired_at=?, coordinator_tasks_set=1, coordinator_input='{}', coordinator_turn_no=2, ai_stack='["claude"]', ai_explicit=1, ai_prefix='["c"]' WHERE id='cov-creq-1'`).run(at);
  });

  // 11. task_dialogues & 12. coordinator_refusals: INSERT & DELETE
  verifyStep('task_dialogues INSERT', 'task_dialogues', ['task_uuid', 'request_id'], () => {
    h.db.prepare("INSERT INTO task_dialogues(task_uuid,request_id) VALUES (?,'cov-creq-1')").run(t5Uuid);
  });
  verifyStep('coordinator_refusals INSERT', 'coordinator_refusals', ['request_id', 'task_uuid', 'refused_at', 'problem_json', 'code_only'], () => {
    h.db.prepare(`INSERT INTO coordinator_refusals(request_id,task_uuid,problem_json,refused_at)
      VALUES ('cov-creq-1',?,'{"code":"denied"}',?)`).run(t5Uuid, at);
  });
  verifyStep('coordinator_refusals DELETE', 'coordinator_refusals', ['request_id', 'task_uuid'], () => {
    h.db.prepare("DELETE FROM coordinator_refusals WHERE request_id='cov-creq-1' AND task_uuid=?").run(t5Uuid);
  });
  verifyStep('task_dialogues DELETE', 'task_dialogues', ['task_uuid', 'request_id'], () => {
    h.db.prepare("DELETE FROM task_dialogues WHERE task_uuid=? AND request_id='cov-creq-1'").run(t5Uuid);
  });

  // 13. runs & 14. run_usage_observations & 15. run_attempts & 16. run_inputs
  const { resultHead: _, ...baseRun } = held.run('R4')!;
  verifyStep('runs INSERT', 'runs', ['id', 'task_id', 'placement_id', 'request_id', 'caller_run', 'conversation_id', 'attempt', 'record', 'result', 'result_state', 'state', 'into_id'], () => {
    h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (90,?,'Synthetic')").run(JSON.stringify({ ...baseRun, id: 'R90', requestId: 'cov-req-1', caller: null }));
  });
  verifyStep('runs UPDATE record + result + result_state', 'runs', ['record', 'result', 'result_state', 'state', 'into_id'], () => {
    h.db.prepare("UPDATE runs SET record=json_set(record,'$.state','succeeded','$.ended_at',?), result='Done', result_state='present' WHERE id=90").run(at);
  });
  verifyStep('run_usage_observations INSERT', 'run_usage_observations', ['run_no', 'evidence'], () => {
    h.db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (90,'{\"tokens\":10}')").run();
  });
  verifyStep('run_usage_observations UPDATE', 'run_usage_observations', ['evidence'], () => {
    h.db.prepare("UPDATE run_usage_observations SET evidence='{\"tokens\":20}' WHERE run_no=90").run();
  });
  verifyStep('run_attempts INSERT', 'run_attempts', ['run_no', 'attempt_id', 'diagnostic'], () => {
    h.db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (90,'cov-att-1','{}')").run();
  });
  verifyStep('run_attempts UPDATE diagnostic', 'run_attempts', ['diagnostic'], () => {
    h.db.prepare("UPDATE run_attempts SET diagnostic='{\"code\":\"warn\"}' WHERE attempt_id='cov-att-1'").run();
  });
  verifyStep('run_inputs INSERT', 'run_inputs', ['input_id', 'attempt_id', 'instruction_run_no', 'content_digest', 'initial', 'state', 'receipt_json'], () => {
    h.db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('cov-inp-1','cov-att-1',90,'d1','reserved',0)").run();
  });
  verifyStep('run_inputs UPDATE state + receipt_json', 'run_inputs', ['state', 'receipt_json'], () => {
    h.db.prepare("UPDATE run_inputs SET state='taken', receipt_json='{\"ok\":true}' WHERE input_id='cov-inp-1'").run();
  });
  verifyStep('run_inputs DELETE', 'run_inputs', ['input_id', 'attempt_id'], () => {
    h.db.prepare("DELETE FROM run_inputs WHERE input_id='cov-inp-1'").run();
  });
  // Rowid-alias UPDATEs: run_attempts.run_no and run_usage_observations.run_no are INTEGER PRIMARY KEY aliases for rowid.
  // Updating via `SET rowid=...` must fire the table's UPDATE trigger and resolve both the old and new Run owners.
  {
    verifyStep('placements + requests + runs INSERT second run on T6 for rowid alias moves', 'runs', ['id', 'task_id', 'record'], () => {
      h.db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
        VALUES ('cov-pl-t6','T6',?,'default',0,1,?,NULL)`).run(agentId, at);
      h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES ('cov-req-t6','T6','cov-pl-t6',1,'h6','new','Coverage req T6','instruction','{"kind":"human"}',?,'queued')`).run(at);
      h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (92,?,'Synthetic second run')")
        .run(JSON.stringify({ ...baseRun, id: 'R92', task: 'T6', placementId: 'cov-pl-t6', requestId: 'cov-req-t6', caller: null }));
    });
    const attemptMoveRows = verifyStep('run_attempts UPDATE rowid alias', 'run_attempts', ['run_no', 'attempt_id'], () => {
      h.db.prepare('UPDATE run_attempts SET rowid=92 WHERE rowid=90').run();
    });
    assert.ok(attemptMoveRows.some(row => row.tbl === 'run_attempts' && row.op === 'U' && row.old_link === 'R90' && row.new_link === 'R92'),
      'UPDATE run_attempts SET rowid must emit an update row with old and new run_no links');
    const usageMoveRows = verifyStep('run_usage_observations UPDATE rowid alias', 'run_usage_observations', ['run_no'], () => {
      h.db.prepare('UPDATE run_usage_observations SET rowid=92 WHERE rowid=90').run();
    });
    assert.ok(usageMoveRows.some(row => row.tbl === 'run_usage_observations' && row.op === 'U' && row.old_pk === 'R90' && row.new_pk === 'R92'),
      'UPDATE run_usage_observations SET rowid must emit an update row with old and new run_no pks');
    verifyStep('run_attempts DELETE after rowid move', 'run_attempts', ['attempt_id', 'run_no'], () => {
      h.db.prepare("DELETE FROM run_attempts WHERE attempt_id='cov-att-1'").run();
    });
    // Cascading DELETE: deleting runs(id=92) cascades ON DELETE CASCADE into run_usage_observations(run_no=92)!
    verifyStep('runs cascading DELETE into run_usage_observations', 'run_usage_observations', ['run_no'], () => {
      h.db.prepare('DELETE FROM runs WHERE id=92').run();
    });
    verifyStep('runs DELETE original run', 'runs', ['id'], () => {
      h.db.prepare('DELETE FROM runs WHERE id=90').run();
    });
    verifyStep('cleanup second run request and placement', 'placements', ['id', 'task_id'], () => {
      h.db.prepare("DELETE FROM requests WHERE id='cov-req-t6'").run();
      h.db.prepare("DELETE FROM placements WHERE id='cov-pl-t6'").run();
    });
  }

  // Coordinator Run: INSERT, UPDATE (record + result + result_state), run_usage_observations, cascading DELETE
  verifyStep('runs INSERT coordinator run', 'runs', ['id', 'conversation_id', 'request_id', 'record', 'state'], () => {
    h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (91,?,'Synthetic coordinator run')")
      .run(JSON.stringify(coordinatorRecord('R91', { requestId: 'cov-creq-1', conversationId: convId })));
  });
  verifyStep('runs UPDATE coordinator run record + result + result_state', 'runs', ['record', 'result', 'result_state', 'state'], () => {
    h.db.prepare("UPDATE runs SET record=json_set(record,'$.state','succeeded','$.ended_at',?), result='Coordinator done', result_state='present' WHERE id=91").run(at);
  });
  verifyStep('run_usage_observations INSERT coordinator run', 'run_usage_observations', ['run_no', 'evidence'], () => {
    h.db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (91,'{\"tokens\":15}')").run();
  });
  verifyStep('run_usage_observations UPDATE coordinator run', 'run_usage_observations', ['evidence'], () => {
    h.db.prepare("UPDATE run_usage_observations SET evidence='{\"tokens\":25}' WHERE run_no=91").run();
  });
  verifyStep('runs cascading DELETE coordinator run into run_usage_observations', 'run_usage_observations', ['run_no'], () => {
    h.db.prepare('DELETE FROM runs WHERE id=91').run();
  });
  verifyStep('requests DELETE', 'requests', ['id'], () => {
    h.db.prepare("DELETE FROM requests WHERE id IN ('cov-req-1','cov-creq-1')").run();
  });
  verifyStep('coordinator_conversations DELETE', 'coordinator_conversations', ['id'], () => {
    h.db.prepare('DELETE FROM coordinator_conversations WHERE id=?').run(convId);
  });

  // 17. returns & 18. return_deliveries & 19. return_resolutions
  verifyStep('returns INSERT', 'returns', ['id', 'to_task_id', 'request_id', 'boundary_run_id', 'outcome', 'cause_log_id', 'created_at', 'hold_reason'], () => {
    h.db.prepare("INSERT INTO returns(id,to_task_id,outcome,cause_log_id,created_at) VALUES ('cov-ret-1','T6','work_changed','cov-log-1',?)").run(at);
  });
  verifyStep('returns UPDATE hold_reason', 'returns', ['hold_reason'], () => {
    h.db.prepare(`UPDATE returns SET hold_reason='{"code":"waiting","reason":null}' WHERE id='cov-ret-1'`).run();
  });
  // A loan: T2 lends its child T6 to its child T5, whose instruction to T6 returns to T5 until the loan ends; then the
  // lender T2 holds that instruction, and its unprocessed result moves to T2.
  verifyStep('requests INSERT loan and borrowed instruction', 'requests', ['lent_task_id', 'loan_request_id'], () => {
    h.db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('cov-cycle-t5','T5',?)").run(at);
    h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id,lent_task_id)
      SELECT 'cov-loan',task_id,placement_id,placement_revision,task_hash,mode,'Lend T6',purpose,author,submitted_at,'queued',wait_cycle_id,'T6'
      FROM requests WHERE id='fixture-request-4'`).run();
    h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,wait_cycle_id,loan_request_id)
      SELECT use.id,q.task_id,q.placement_id,q.placement_revision,q.task_hash,q.mode,'Borrowed work',q.purpose,'{"kind":"placement","placementId":"fixture-placement-5"}',q.submitted_at,'queued','cov-cycle-t5','cov-loan'
      FROM requests q, (SELECT 'cov-borrowed' AS id UNION ALL SELECT 'cov-borrowed-open') use WHERE q.id='fixture-request-5'`).run();
  });
  verifyStep('returns INSERT borrowed result', 'returns', ['request_id'], () => {
    h.db.prepare("INSERT INTO returns(id,request_id,to_task_id,outcome,created_at) VALUES ('cov-ret-loan','cov-borrowed','T5','succeeded',?)").run(at);
  });
  verifyStep('requests UPDATE loan end', 'requests', ['loan_ended_at'], () => {
    h.db.prepare("UPDATE requests SET loan_ended_at=? WHERE id='cov-loan'").run(at);
  });
  verifyStep('returns UPDATE owner move to the lender', 'returns', ['to_task_id'], () => {
    h.db.prepare("UPDATE returns SET to_task_id='T2' WHERE id='cov-ret-loan'").run();
  });
  // An open borrowed instruction runs again after the loan ended: the lender's sent list follows its new Run.
  verifyStep('runs INSERT after the loan ended', 'runs', ['id', 'request_id', 'caller_run'], () => {
    h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (93,?,'Synthetic borrowed run')")
      .run(JSON.stringify({ ...baseRun, id: 'R93', task: 'T6', placementId: 'fixture-placement-6', requestId: 'cov-borrowed-open', caller: { run: 'R4' } }));
  });
  verifyStep('runs retry after the loan ended', 'runs', ['record', 'state', 'attempt'], () => {
    h.db.prepare("UPDATE runs SET record=json_set(record,'$.state','failed','$.reason','exit','$.ended_at',?) WHERE id=93").run(at);
    h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (94,?,'Synthetic borrowed retry')")
      .run(JSON.stringify({ ...baseRun, id: 'R94', task: 'T6', placementId: 'fixture-placement-6', requestId: 'cov-borrowed-open', caller: { run: 'R4' }, attempt: 1 }));
  });
  verifyStep('return_deliveries INSERT', 'return_deliveries', ['return_id', 'wake_request_id', 'reserved_at', 'received_at', 'consumed_at', 'released_at', 'release_reason'], () => {
    h.db.prepare("INSERT INTO return_deliveries(return_id,wake_request_id,reserved_at) VALUES ('cov-ret-1','fixture-request-5',?)").run(at);
  });
  verifyStep('return_deliveries UPDATE consumed', 'return_deliveries', ['received_at', 'consumed_at'], () => {
    h.db.prepare("UPDATE return_deliveries SET received_at=?, consumed_at=? WHERE return_id='cov-ret-1' AND wake_request_id='fixture-request-5'").run(at, at);
  });
  verifyStep('return_deliveries UPDATE released', 'return_deliveries', ['consumed_at', 'released_at', 'release_reason'], () => {
    h.db.prepare("UPDATE return_deliveries SET consumed_at=NULL, released_at=?, release_reason='done' WHERE return_id='cov-ret-1' AND wake_request_id='fixture-request-5'").run(at);
  });
  verifyStep('return_resolutions INSERT', 'return_resolutions', ['return_id', 'reason', 'at'], () => {
    h.db.prepare("INSERT INTO return_resolutions(return_id,reason,at) VALUES ('cov-ret-1','question_closed',?)").run(at);
  });
  verifyStep('return_resolutions DELETE', 'return_resolutions', ['return_id'], () => {
    h.db.prepare("DELETE FROM return_resolutions WHERE return_id='cov-ret-1'").run();
  });
  verifyStep('return_deliveries DELETE', 'return_deliveries', ['return_id', 'wake_request_id'], () => {
    h.db.prepare("DELETE FROM return_deliveries WHERE return_id='cov-ret-1'").run();
  });
  verifyStep('returns DELETE', 'returns', ['id', 'to_task_id'], () => {
    h.db.prepare("DELETE FROM returns WHERE id='cov-ret-1'").run();
  });

  // 20. deliverables & 21. deliverable_versions & 22. checklist_events & 23. verdict_versions
  let delivId = 0, verId = 0, checkSeq = 0;
  verifyStep('deliverables INSERT', 'deliverables', ['id', 'task_id', 'for_item', 'dropped_at', 'name'], () => {
    delivId = Number(h.db.prepare("INSERT INTO deliverables(task_id,name,note,created_at) VALUES (?,'Cov deliverable','',?)").run(t5Uuid, at).lastInsertRowid);
  });
  verifyStep('deliverable_versions INSERT', 'deliverable_versions', ['deliverable_id', 'id', 'number'], () => {
    verId = Number(h.db.prepare("INSERT INTO deliverable_versions(deliverable_id,number,created_at,source) VALUES (?,1,?,'person')").run(delivId, at).lastInsertRowid);
  });
  verifyStep('checklist_events INSERT', 'checklist_events', ['task_id', 'seq', 'at', 'because', 'detail', 'item', 'kind', 'run_id'], () => {
    h.db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,detail) VALUES (?,1,'added',?,'{"text":"Check","pass":"Pass","how":"self"}')`).run(t6Uuid, at);
    checkSeq = Number(h.db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,detail) VALUES (?,1,'ok',?,'{"note":"Verified"}')`).run(t6Uuid, at).lastInsertRowid);
  });
  verifyStep('verdict_versions INSERT', 'verdict_versions', ['event_seq', 'role', 'version_id'], () => {
    h.db.prepare("INSERT INTO verdict_versions(event_seq,version_id,role) VALUES (?,?,'subject')").run(checkSeq, verId);
  });
  verifyStep('deliverables UPDATE name + dropped_at (propagates to verdict reader T6)', 'deliverables', ['name', 'dropped_at'], () => {
    h.db.prepare("UPDATE deliverables SET name='Renamed cov deliverable', dropped_at=?, drop_reason='obsolete' WHERE id=?").run(at, delivId);
  });

  // 24. project_fields: INSERT, UPDATE position/field_id, INSERT OR REPLACE, DELETE
  verifyStep('project_fields INSERT', 'project_fields', ['project_task_id', 'position', 'field_id'], () => {
    h.db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES (?,0,'goal')").run(p1Uuid);
    h.db.prepare("INSERT INTO project_fields(project_task_id,position,field_id) VALUES (?,1,'notes')").run(p1Uuid);
  });
  verifyStep('project_fields UPDATE order', 'project_fields', ['position', 'field_id'], () => {
    h.db.prepare("UPDATE project_fields SET field_id='conclusion' WHERE project_task_id=? AND position=0").run(p1Uuid);
    h.db.prepare("UPDATE project_fields SET position=2 WHERE project_task_id=? AND position=1").run(p1Uuid);
  });
  verifyStep('project_fields INSERT OR REPLACE', 'project_fields', ['project_task_id', 'position', 'field_id'], () => {
    h.db.prepare("INSERT OR REPLACE INTO project_fields(project_task_id,position,field_id) VALUES (?,2,'goal')").run(p1Uuid);
  });
  verifyStep('project_fields DELETE', 'project_fields', ['project_task_id', 'position'], () => {
    h.db.prepare('DELETE FROM project_fields WHERE project_task_id=?').run(p1Uuid);
  });

  // Assert EVERY table and EVERY column in `recordColumnRules` was exercised!
  assert.deepEqual([...touchedTables].sort(), Object.keys(recordColumnRules).sort());
  for (const [table, rules] of Object.entries(recordColumnRules) as [string, readonly { readonly columns: string }[]][]) {
    const expectedCols = new Set(rules.flatMap(rule => rule.columns.split(' ')));
    const covered = touchedColumns.get(table) ?? new Set<string>();
    const missing = [...expectedCols].filter(col => !covered.has(col));
    assert.deepEqual(missing, [], `uncovered columns in ${table}`);
  }
});

test('sourceOf and isSource agree across two-part, three-part, empty, and colon-bearing inputs', () => {
  const cases: readonly [string, string, string?][] = [
    ['T5', 'log'],
    ['T5', 'task'],
    ['T5', 'requests', 'req-1'],
    ['T5', 'returns', 'ret-1'],
    ['run', 'R12'],
    ['sender', 'R12'],
    ['schema', 'P1'],
    ['', 'log'],
    ['T5', ''],
    ['T5', 'requests', ''],
    ['a:b', 'c'],
    ['a', 'b:c'],
    ['a:b', 'c:d', 'e:f'],
  ];
  for (const [a, b, c] of cases) {
    const built = sourceOf(a, b, c);
    assert.equal(isSource(built, a, b, c), true, `exact match for ${built}`);
    assert.equal(isSource(`${built}x`, a, b, c), false, `extra suffix rejected for ${built}`);
    assert.equal(isSource(`x${built}`, a, b, c), false, `extra prefix rejected for ${built}`);
    assert.equal(isSource(built.slice(0, -1), a, b, c), false, `truncated string rejected for ${built}`);
    if (c === undefined) assert.equal(isSource(`${built}:extra`, a, b), false);
    else assert.equal(isSource(sourceOf(a, b), a, b, c), false);
  }
  assert.equal(isSource('a:b:c', 'a:b', 'c'), 'a:b:c' === sourceOf('a:b', 'c'));
  assert.equal(isSource('a:b:c', 'a', 'b:c'), 'a:b:c' === sourceOf('a', 'b:c'));
  assert.equal(isSource('a:b:c', 'a', 'b', 'c'), 'a:b:c' === sourceOf('a', 'b', 'c'));
  assert.equal(isSource('a-b:c', 'a', 'b', 'c'), false);
});

test('visitor edge rules match bundleContributions, runEdges, and resident reverse indexes exactly', t => {
  const syntheticBundle = {
    task: {
      id: 'T9',
      meta: {
        parentId: 'P1',
        log: [
          {
            id: 'L1', runId: 'R1', askedTo: 'T2',
            actor: { kind: 'main', message: 'M1' },
            dependencies: { after: ['T3'], previous: ['T4'] },
          },
          {
            id: 'L2', runId: null, askedTo: null,
            actor: { kind: 'placement', placementId: 'PL1' },
          },
        ],
      },
    },
    placements: [{ id: 'PL1' }],
    after: ['T3'],
    requests: [
      { id: 'REQ1', author: { kind: 'main', message: 'M2' } },
      { id: 'REQ2', author: { kind: 'placement', placementId: 'PL2' } },
    ],
    returns: [
      { id: 'RET1', requestId: 'REQ1', causeLogId: 'L1', deliveries: [{ wakeRequestId: 'REQ2' }] },
      { id: 'RET2', requestId: 'REQ2', causeLogId: 'L2', deliveries: [] },
    ],
    returnCauseTasks: new Map([['RET1', 'T8']]),
    dialogues: [{ messageId: 'M3' }],
  } as unknown as Parameters<typeof visitBundleEdges>[0];

  const visitedBundle: [string, readonly [string, string, string]][] = [];
  visitBundleEdges(syntheticBundle, (index, key, value, a, b, c) => {
    visitedBundle.push([sourceOf(a, b, c), [index, key, value]]);
  });
  const expectedBundle: [string, readonly [string, string, string]][] = [
    ['T9:log', ['logOwner', 'L1', 'T9']],
    ['T9:log', ['runWritesTo', 'R1', 'T9']],
    ['T9:log', ['messageTasks', 'M1', 'T9']],
    ['T9:log', ['questionsByDestination', 'T2', 'T9']],
    ['T9:log', ['historyReferrers', 'T2', 'T9']],
    ['T9:log', ['historyReferrers', 'T3', 'T9']],
    ['T9:log', ['historyReferrers', 'T4', 'T9']],
    ['T9:log', ['logOwner', 'L2', 'T9']],
    ['T9:log', ['placementWritesTo', 'PL1', 'T9']],
    ['T9:task', ['children', 'P1', 'T9']],
    ['T9:placements', ['placementOwner', 'PL1', 'T9']],
    ['T9:placements', ['placementsByTask', 'T9', 'PL1']],
    ['T9:requests:REQ1', ['requestsByReceiver', 'T9', 'REQ1']],
    ['T9:requests:REQ1', ['requestOwner', 'REQ1', 'T9']],
    ['T9:requests:REQ1', ['messageTasks', 'M2', 'T9']],
    ['T9:requests:REQ2', ['requestsByReceiver', 'T9', 'REQ2']],
    ['T9:requests:REQ2', ['requestOwner', 'REQ2', 'T9']],
    ['T9:requests:REQ2', ['placementWritesTo', 'PL2', 'T9']],
    ['T9:returns:RET1', ['returnOwner', 'RET1', 'T9']],
    ['T9:returns:RET1', ['closedRequests', 'REQ1', 'RET1']],
    ['T9:returns:RET1', ['returnsByCauseLog', 'L1', 'RET1']],
    ['T9:returns:RET1', ['returnCauseLog', 'RET1', 'L1']],
    ['T9:returns:RET1', ['returnsByCauseTask', 'T8', 'RET1']],
    ['T9:returns:RET1', ['deliveriesByWakeRequest', 'REQ2', 'RET1']],
    ['T9:returns:RET2', ['returnOwner', 'RET2', 'T9']],
    ['T9:returns:RET2', ['closedRequests', 'REQ2', 'RET2']],
    ['T9:returns:RET2', ['returnsByCauseLog', 'L2', 'RET2']],
    ['T9:returns:RET2', ['returnCauseLog', 'RET2', 'L2']],
    ['T9:after', ['dependents', 'T3', 'T9']],
    ['T9:dialogues', ['dialogueTasks', 'M3', 'T9']],
    ['T9:dialogues', ['messageTasks', 'M3', 'T9']],
  ];
  assert.deepEqual(visitedBundle, expectedBundle);
  assert.deepEqual(bundleContributions(syntheticBundle), expectedBundle);

  const taskRun = {
    id: 'R10', requestId: 'REQ1', task: 'T9', placementId: 'PL1', role: 'owner', state: 'running',
    caller: { run: 'R2' }, resumes: 'R2', into: 'R3',
  } as unknown as Parameters<typeof visitRunEdges>[0];
  const coordRun = {
    id: 'R11', requestId: 'REQ9', task: null, placementId: '', role: 'coordinator', state: 'joined',
    into: 'M9',
  } as unknown as Parameters<typeof visitRunEdges>[0];
  const collectRun = (run: Parameters<typeof visitRunEdges>[0]) => {
    const out: [string, readonly [string, string, string]][] = [];
    visitRunEdges(run, (index, key, value, a, b, c) => { out.push([sourceOf(a, b, c), [index, key, value]]); });
    return out;
  };
  assert.deepEqual(collectRun(taskRun), [
    ['run:R10', ['runByRequest', 'REQ1', 'R10']],
    ['run:R10', ['runsByTask', 'T9', 'R10']],
    ['run:R10', ['runsByPlacement', 'PL1', 'R10']],
    ['run:R10', ['runReferrers', 'R2', 'R10']],
    ['run:R10', ['runReferrers', 'R3', 'R10']],
    ['run:R10', ['requestsByCaller', 'R2', 'REQ1']],
  ]);
  assert.deepEqual(runEdges(taskRun), collectRun(taskRun).map(([, edge]) => edge));
  assert.deepEqual(collectRun(coordRun), [
    ['run:R11', ['runByRequest', 'REQ9', 'R11']],
    ['run:R11', ['runReferrers', 'M9', 'R11']],
    ['run:R11', ['joinedMessages', 'M9', 'REQ9']],
  ]);
  assert.deepEqual(runEdges(coordRun), collectRun(coordRun).map(([, edge]) => edge));

  const h = fixture(t);
  const loaded = h.load();
  // Sender edge rule: a Run with a caller emits ('sender', run.id) -> ['requesterTasks', callerTask, run.task].
  const callerTask = loaded.runOwner('R2');
  assert.ok(callerTask);
  const visitedSender: [string, readonly [string, string, string]][] = [];
  visitSenderEdges(taskRun, loaded['runs'], (index, key, value, a, b, c) => {
    visitedSender.push([sourceOf(a, b, c), [index, key, value]]);
  });
  assert.deepEqual(visitedSender, [['sender:R10', ['requesterTasks', callerTask, 'T9']]]);
  assert.deepEqual(loaded['senderEdges'](taskRun), visitedSender.map(([, edge]) => edge));
  const noSender: [string, readonly [string, string, string]][] = [];
  visitSenderEdges(coordRun, loaded['runs'], (index, key, value, a, b, c) => {
    noSender.push([sourceOf(a, b, c), [index, key, value]]);
  });
  assert.deepEqual(noSender, []);
  for (const id of loaded.taskIds()) {
    assert.equal(loaded.verifyReverseIndexes(id), true, `verifyReverseIndexes(${id}) on fresh load`);
  }
});

test('closingReturnOwner resolves resident, frozen, and unclosed requests without reading frozen bundles', t => {
  const h = fixture(t);
  // Make T14 freezable (finished) and add a self-owned closing return on frozen T14 so freezing drops the edge from
  // resident `relations.closedRequests` and exercises the single-row SQLite lookup path.
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T14'").run();
  h.db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
    SELECT 'closing-pl-t14','T14',agent_id,profile_key,0,1,started_at,? FROM placements WHERE task_id='T5' LIMIT 1`).run(at);
  const t5Placement = String(h.db.prepare("SELECT placement_id FROM requests WHERE id='fixture-request-4'").get()!.placement_id);
  h.db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('closing-wc-t5','T5',?)").run(at);
  h.db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('closing-wc-t14','T14',?)").run(at);
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
    SELECT 'closing-req-resident',task_id,placement_id,placement_revision,task_hash,'closing-wc-t5',mode,'Resident close','instruction',?,submitted_at,'aborted'
    FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: t5Placement }));
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
    SELECT 'closing-req-frozen','T14','closing-pl-t14',1,task_hash,'closing-wc-t14',mode,'Frozen close','instruction',?,submitted_at,'aborted'
    FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'closing-pl-t14' }));
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
    SELECT 'closing-req-open','T14','closing-pl-t14',1,task_hash,'closing-wc-t14',mode,'Open req','instruction',?,submitted_at,'aborted'
    FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'closing-pl-t14' }));
  h.db.prepare(`INSERT INTO returns(id,to_task_id,outcome,request_id,created_at)
    VALUES ('closing-ret-resident','T5','succeeded','closing-req-resident',?)`).run(at);
  h.db.prepare(`INSERT INTO returns(id,to_task_id,outcome,request_id,created_at)
    VALUES ('closing-ret-frozen','T14','succeeded','closing-req-frozen',?)`).run(at);
  h.db.prepare(`INSERT INTO return_resolutions(return_id,reason,at) VALUES ('closing-ret-frozen','seat_finished',?)`).run(at);

  const records = h.load();
  records.seal(h.db, h.observer);
  assert.equal(withFrozenReads(() => records.freezeTask('T14')), true, 'T14 should freeze');
  assert.equal(records.isFrozen('T5'), false);
  assert.equal(records.isFrozen('T14'), true);
  assert.equal(records.residentOwner('closingReturnOwner', 'closing-req-frozen'), undefined,
    'frozen self-owned closing return must not stay in resident closedRequests');

  t.mock.method(DatabaseWorkspaceRecords.prototype, 'historyRecords', () => {
    throw new Error('closingReturnOwner must not thaw frozen bundles via historyRecords');
  });

  withFrozenReads(() => {
    assert.equal(records.closingReturnOwner('closing-req-resident'), 'T5');
    assert.equal(records.closedRequest('closing-req-resident'), true);

    assert.equal(records.closingReturnOwner('closing-req-frozen'), 'T14');
    assert.equal(records.closedRequest('closing-req-frozen'), true);

    assert.equal(records.closingReturnOwner('closing-req-open'), undefined);
    assert.equal(records.closedRequest('closing-req-open'), false);
  });
});

test('openSent and deriveTask evaluate closureOf on a frozen destination without reading task_log from SQLite', t => {
  const h = fixture(t);
  h.db.prepare("UPDATE tasks SET base_state='doing',hold=0 WHERE external_id='T5'").run();
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T14'").run();
  const baseRunRow = h.db.prepare("SELECT id, placement_id, record FROM runs WHERE task_id='T5' LIMIT 1").get() as {
    id: number; placement_id: string; record: string;
  };
  const baseRun = JSON.parse(baseRunRow.record) as Record<string, unknown>;
  const doneAt = '2026-11-16T00:05:00.000Z';
  h.db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
    SELECT 'open-sent-pl-t14','T14',agent_id,profile_key,0,1,started_at,? FROM placements WHERE id=?`).run(doneAt, baseRunRow.placement_id);
  h.db.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('open-sent-wc-t5','T5',?)").run(at);
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
    SELECT 'open-sent-req-t14','T14','open-sent-pl-t14',1,task_hash,'open-sent-wc-t5',mode,'Frozen target request','instruction',?,?,'queued'
    FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: baseRunRow.placement_id }), at);
  h.db.prepare("INSERT INTO runs(id,record,prompt) VALUES (95,?,'Synthetic')").run(JSON.stringify({
    ...baseRun, id: 'R95', task: 'T14', placementId: 'open-sent-pl-t14', role: 'owner', requestId: 'open-sent-req-t14',
    caller: { run: `R${baseRunRow.id}` }, state: 'succeeded', ended_at: doneAt,
  }));
  log(h.db, 'T14', 'L-open-sent-done', { at: doneAt, toState: 'done' });

  const records = h.load();
  records.seal(h.db, h.observer);
  assert.equal(withFrozenReads(() => records.freezeTask('T14')), true, 'T14 should freeze');
  assert.equal(records.isFrozen('T5'), false);
  assert.equal(records.isFrozen('T14'), true);
  assert.ok(records.sentRequests('T5').some(req => req.id === 'open-sent-req-t14'),
    'T5 should have an unclosed sent Request targeting frozen T14');

  t.mock.method(DatabaseWorkspaceRecords.prototype, 'historyRecords', () => {
    throw new Error('openSent must not thaw frozen bundles via historyRecords');
  });
  let readTaskLog = false;
  h.db.setAuthorizer((action, table) => {
    if (action === constants.SQLITE_READ && table === 'task_log') readTaskLog = true;
    return constants.SQLITE_OK;
  });
  try {
    withFrozenReads(() => {
      assert.equal(records.closedRequest('open-sent-req-t14'), false);
      const open = recordsSource(records).openSent('T5');
      assert.equal(open.some(req => req.id === 'open-sent-req-t14'), false,
        'closing candidate in frozen facts should close the sent Request');
      assert.equal(deriveTask(records, 'T5').id, 'T5');
    });
  } finally {
    h.db.setAuthorizer(null);
  }
  assert.equal(readTaskLog, false, 'derivation through closedRequests and openSent must not read task_log from SQLite');
});

test('changesSince falls back to record-rows-missing when rows after resolvedChangeSeq were pruned', t => {
  const h = fixture(t);
  const closeWriter = openServerWriter(h.root);
  const store = new ControlStore(h.root);
  const observer = openReadPointObserver(h.root);
  t.after(() => { observer.close(); store.close(); closeWriter(); });

  const before = emptyWorkspaceRecords(h.root).load(h.db, pv(1), observer.marks());
  const beforeSeq = before.resolvedSeq();
  store.write(db => db.prepare("UPDATE tasks SET title='After snapshot',revision=revision+1 WHERE external_id='T5'").run());
  const intact = before.changesSince(h.db, observer.marks());
  assert.equal(intact.kind, 'described');
  assert.equal(intact.rows.length, 1);
  assert.ok(intact.sequence > beforeSeq);

  store.write(db => db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(intact.sequence));
  const pruned = before.changesSince(h.db, observer.marks());
  assert.deepEqual(pruned, { kind: 'undescribed', reason: 'record-rows-missing' });
});

test('finished automation Runs leave no resident record, owner identity, or input edges across delta, prune, and full reload', t => {
  const h = fixture(t);
  const closeWriter = openServerWriter(h.root);
  const control = new ControlStore(h.root);
  const runStore = new RunStore(h.root, { busyTimeoutMs: 1000 });
  const observer = openReadPointObserver(h.root);
  let resident: DatabaseWorkspaceRecords | undefined;
  const releaseKept = keepControlTables(h.root, task => task === null || resident?.residentTaskRecords(task) !== undefined);
  t.after(() => {
    releaseKept();
    observer.close();
    runStore.close();
    control.close();
    closeWriter();
  });

  const convId = '00000000-0000-4000-8000-000000000099';
  const coordReqId = 'screen-filter-coord-req';
  const taskRunId = 'R4';
  const coordRunId = 'R99';
  control.write(db => {
    db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(convId, at);
    db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES (?,?,'new','Coordinator message','instruction','{"kind":"human"}',?,'queued',1)`).run(coordReqId, convId, at);
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (99,?,'Coordinator prompt')")
      .run(JSON.stringify(coordinatorRecord(coordRunId, { requestId: coordReqId, conversationId: convId })));
    db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (4,'screen-task-att','{}')").run();
    db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('screen-task-inp','screen-task-att',4,'d-task','taken',1)").run();
    db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (99,'screen-coord-att','{}')").run();
    db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('screen-coord-inp','screen-coord-att',99,'d-coord','taken',1)").run();
  });

  resident = emptyWorkspaceRecords(h.root).load(h.db, pv(1), observer.marks());
  const autoRun = runStore.write(tx => tx.createAutomationRun({
    agent: 'codex',
    session: null,
    launch: tx.runtimeGet(taskRunId)!.launch,
    automation: {
      kind: 'agent',
      automationId: 'A1',
      runNumber: 1,
      previewId: null,
      operationId: 'op-1',
      projectId: 'P1',
      deadlineAt: '2026-12-31T00:00:00.000Z',
    },
  }, 'Automation prompt'));
  const autoRunNo = runNumber(autoRun.id);
  const autoAttId = 'screen-auto-att';
  const autoInpId = 'screen-auto-inp';
  control.write(db => {
    db.prepare('INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (?,?,?)').run(autoRunNo, autoAttId, '{}');
    db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES (?,?,?,'d-auto','taken',1)")
      .run(autoInpId, autoAttId, autoRunNo);
  });
  runStore.write(tx => {
    const running = { ...tx.runtimeGet(autoRun.id)!, state: 'running' as const, started_at: at };
    tx.update(running);
    tx.finish({ ...running, state: 'succeeded', ended_at: '2026-11-16T00:01:00.000Z' }, { state: 'present', text: 'Done' });
  });

  const changes = resident.changesSince(h.db, observer.marks());
  assert.equal(changes.kind, 'described');
  const advanced = resident.advance(h.db, [
    { kind: 'run', id: autoRun.id },
    { kind: 'attempt', id: autoAttId },
    { kind: 'input', id: autoInpId },
  ], pv(2), [], { changes, marks: observer.marks() });
  resident = advanced.next;
  pruneKeptTasks(h.root);

  const assertCleanOfAutomation = (records: DatabaseWorkspaceRecords, phase: string) => {
    const nullKept = keptTaskOf<{ records: Map<unknown, unknown> }>(h.root, null, 'run_records', () => ({ records: new Map() }))!;
    assert.equal(nullKept.records.has(autoRunNo), false, `${phase}: automation Run must not enter null kept-table cache`);
    assert.equal(nullKept.records.has(99), true, `${phase}: coordinator Run stays in null kept-table cache`);
    assert.equal(runStore.runtimeDecidingGet(autoRun.id), null, `${phase}: runtimeDecidingGet excludes automation Runs`);
    assert.equal(nullKept.records.has(autoRunNo), false, `${phase}: runtimeDecidingGet must not cache automation Runs`);
    assert.equal(records.run(autoRun.id), undefined, `${phase}: automation Run excluded from records.run`);
    assert.equal(records['runs'].get(autoRun.id), undefined, `${phase}: automation Run excluded from resident runs map`);
    assert.ok(records.run(taskRunId), `${phase}: Task Run remains resident`);
    assert.ok(records['runs'].get(coordRunId), `${phase}: coordinator Run remains resident`);
    assert.ok(records.coordinatorRun(coordReqId), `${phase}: coordinator Run remains queryable by message`);
    assert.equal(records['identities'].get(`run:${autoRun.id}`), undefined, `${phase}: automation run identity not retained`);
    assert.equal(records['identities'].get(`attempt:${autoAttId}`), undefined, `${phase}: automation attempt identity not retained`);
    assert.equal(records['identities'].get(`input:${autoInpId}`), undefined, `${phase}: automation input identity not retained`);
    assert.ok(records['identities'].get(`run:${taskRunId}`), `${phase}: Task Run identity retained`);
    assert.ok(records['identities'].get(`run:${coordRunId}`), `${phase}: coordinator Run identity retained`);
    assert.ok(records['identities'].get('attempt:screen-coord-att'), `${phase}: coordinator attempt identity retained`);
    assert.ok(records['identities'].get('input:screen-coord-inp'), `${phase}: coordinator input identity retained`);
    assert.equal(records['inputEdges'].get(autoInpId), undefined, `${phase}: automation inputEdges not retained`);
    assert.deepEqual([...records['relations'].inputsByAttempt.values(autoAttId)], [], `${phase}: automation inputsByAttempt empty`);
    assert.ok(records['inputEdges'].get('screen-coord-inp'), `${phase}: coordinator inputEdges retained`);
    assert.deepEqual([...records['relations'].inputsByAttempt.values('screen-coord-att')], ['screen-coord-inp'], `${phase}: coordinator inputsByAttempt retained`);
  };

  assertCleanOfAutomation(resident, 'after delta + prune');

  const reloaded = emptyWorkspaceRecords(h.root).load(h.db, pv(3), observer.marks());
  resident = reloaded;
  pruneKeptTasks(h.root);
  assertCleanOfAutomation(reloaded, 'after full reload + prune');
});

test('writing an automation Run and its attempt, input, and usage rows does not reject frozen reads on the prior frame', t => {
  const h = fixture(t);
  const closeWriter = openServerWriter(h.root);
  const control = new ControlStore(h.root);
  const runStore = new RunStore(h.root, { busyTimeoutMs: 1000 });
  const observer = openReadPointObserver(h.root);
  t.after(() => { observer.close(); runStore.close(); control.close(); closeWriter(); });

  control.write(db => db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T14'").run());
  const records = emptyWorkspaceRecords(h.root).load(h.db, pv(1), observer.marks());
  records.seal(h.db, observer);
  assert.equal(withFrozenReads(() => records.freezeTask('T14')), true, 'T14 should freeze');

  const autoRun = runStore.write(tx => tx.createAutomationRun({
    agent: 'codex',
    session: null,
    launch: tx.runtimeGet('R4')!.launch,
    automation: {
      kind: 'agent',
      automationId: 'A1',
      runNumber: 1,
      previewId: null,
      operationId: 'op-frozen-fence',
      projectId: 'P1',
      deadlineAt: '2026-12-31T00:00:00.000Z',
    },
  }, 'Automation prompt'));
  const autoRunNo = runNumber(autoRun.id);
  const assertFrozenReadable = (stage: string) => {
    const history = withFrozenReads(() => records.historyRecords('T14'));
    assert.ok(history && history.task.id === 'T14', `${stage}: frozen historyRecords must stay readable on prior frame`);
  };

  assertFrozenReadable('after automation run insert');

  control.write(db => {
    db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (?,'auto-fence-att','{}')").run(autoRunNo);
    db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('auto-fence-inp','auto-fence-att',?,'d-fence','taken',1)").run(autoRunNo);
    db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (?,'{}')").run(autoRunNo);
  });
  assertFrozenReadable('after automation attempt, input, and usage observation inserts');

  runStore.write(tx => {
    const running = { ...tx.runtimeGet(autoRun.id)!, state: 'running' as const, started_at: at };
    tx.update(running);
  });
  assertFrozenReadable('after automation run update to running');

  runStore.write(tx => {
    const running = tx.runtimeGet(autoRun.id)!;
    tx.finish({ ...running, state: 'succeeded', ended_at: '2026-11-16T00:01:00.000Z' }, { state: 'present', text: 'Done' });
  });
  assertFrozenReadable('after automation run finish');
});

test('ordinary coordinator updates scope Task reads to affected links while conversation visibility changes refresh all linked Tasks', t => {
  const h = fixture(t);
  const closeWriter = openServerWriter(h.root);
  const control = new ControlStore(h.root);
  const observer = openReadPointObserver(h.root);
  t.after(() => { observer.close(); control.close(); closeWriter(); });

  const convId = '00000000-0000-4000-8000-000000000401';
  const answerFiles = [{ state: 'ready' as const, href: './result.txt', name: 'result.txt', size: 12 }];
  const insertMessage = (db: DatabaseSync, id: string, turnNo: number, taskExt?: string) => {
    db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
      VALUES (?,?,'new','Synthetic message','instruction','{"kind":"human"}',?,'queued',?)`).run(id, convId, at, turnNo);
    if (taskExt) {
      db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) SELECT id,? FROM tasks WHERE external_id=?').run(id, taskExt);
    }
  };
  control.write(db => {
    db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T14'").run();
    db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(convId, at);
    insertMessage(db, 'scoped-msg-frozen', 1, 'T14');
    db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES (98,?,'Synthetic','Prior answer','present')")
      .run(JSON.stringify(coordinatorRecord('R98', { requestId: 'scoped-msg-frozen', conversationId: convId, state: 'succeeded', started_at: at, ended_at: at, answerFiles })));
    insertMessage(db, 'scoped-msg-host', 2, 'T3');
    insertMessage(db, 'scoped-msg-joined', 3, 'T5');
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (99,?,'Synthetic')")
      .run(JSON.stringify(coordinatorRecord('R99', { requestId: 'scoped-msg-host', conversationId: convId, state: 'running', started_at: at })));
    db.prepare("INSERT INTO runs(id,record,prompt) VALUES (100,?,'Synthetic')")
      .run(JSON.stringify(coordinatorRecord('R100', { requestId: 'scoped-msg-joined', conversationId: convId, state: 'joined', into: 'R99', ended_at: at })));
    db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (99,'scoped-att-99','{}')").run();
    db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('scoped-inp-100','scoped-att-99',100,'digest','taken',0)").run();
  });

  let version = 1;
  let records = emptyWorkspaceRecords(h.root).load(h.db, pv(version), observer.marks());
  records.seal(h.db, observer);
  assert.equal(withFrozenReads(() => records.freezeTask('T14')), true, 'T14 should freeze');

  const advance = (label: string, declared: readonly ChangeKey[], mutate: (db: DatabaseSync) => void,
    expectFence: 'readable' | 'moved') => {
    const before = records;
    const beforeT14Version = before.frozenVersion('T14');
    const beforeT3 = before.bundle('T3');
    const beforeT5 = before.bundle('T5');
    control.write(mutate);
    if (expectFence === 'readable') {
      assert.equal(withFrozenReads(() => before.bundle('T14'))?.task.id, 'T14',
        `${label}: prior frozen T14 must stay readable`);
    } else {
      assert.throws(() => withFrozenReads(() => before.bundle('T14')), FrozenRecordsMoved,
        `${label}: prior frozen T14 must fence on visibility change`);
    }
    const changes = before.changesSince(h.db, observer.marks());
    assert.equal(changes.kind, 'described', `${label}: expected described record_changes`);
    const result = before.advance(h.db, declared, pv(++version), [], { changes, marks: observer.marks() });
    records = result.next;
    records.seal(h.db, observer);
    const fresh = emptyWorkspaceRecords(h.root).load(h.db, pv(version), observer.marks());
    assert.deepEqual(withFrozenReads(() => snapshot(records)), snapshot(fresh), `${label}: snapshot mismatch`);
    assert.equal(records.verifyConversation(h.db, convId), true, `${label}: verifyConversation`);
    return { result, beforeT14Version, beforeT3, beforeT5 };
  };

  // 1. Unrelated message, Run, attempt, and input in the same conversation must not touch linked Tasks.
  {
    const { result, beforeT14Version, beforeT3, beforeT5 } = advance('unrelated message + run + attempt + input', [
      { kind: 'request', id: 'scoped-msg-other' },
      { kind: 'run', id: 'R101' },
      { kind: 'attempt', id: 'scoped-att-101' },
      { kind: 'input', id: 'scoped-inp-101' },
    ], db => {
      insertMessage(db, 'scoped-msg-other', 4);
      db.prepare("INSERT INTO runs(id,record,prompt) VALUES (101,?,'Synthetic')")
        .run(JSON.stringify(coordinatorRecord('R101', { requestId: 'scoped-msg-other', conversationId: convId, state: 'running', started_at: at })));
      db.prepare("INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (101,'scoped-att-101','{}')").run();
      db.prepare("INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES ('scoped-inp-101','scoped-att-101',101,'digest','taken',1)").run();
    }, 'readable');
    assert.deepEqual([...result.owners], [], 'unrelated coordinator writes must not reload any Task');
    assert.equal(result.keys.some(key => key.kind === 'conversation'), false, 'unrelated coordinator writes must not fan out to a conversation key');
    assert.equal(records.isFrozen('T14'), true);
    assert.equal(records.frozenVersion('T14'), beforeT14Version);
    assert.equal(records.bundle('T3'), beforeT3);
    assert.equal(records.bundle('T5'), beforeT5);
  }

  // 2. Host Run completion and retry answer refresh only the host and joined message Tasks, leaving T14 untouched.
  {
    const { result, beforeT14Version } = advance('host run answer', [{ kind: 'run', id: 'R99' }], db => {
      db.prepare("UPDATE runs SET record=json_set(record,'$.state','succeeded','$.ended_at',?,'$.answerFiles',json(?)), result='First answer', result_state='present' WHERE id=99")
        .run(at, JSON.stringify(answerFiles));
    }, 'readable');
    assert.deepEqual([...result.owners].sort(), ['T3', 'T5']);
    assert.equal(result.keys.some(key => key.kind === 'conversation'), false);
    assert.equal(records.isFrozen('T14'), true);
    assert.equal(records.frozenVersion('T14'), beforeT14Version);
    assert.equal(records.bundle('T3')!.dialogues[0]!.answer, 'First answer');
    assert.equal(records.bundle('T5')!.dialogues[0]!.answer, 'First answer');
    assert.deepEqual(records.bundle('T5')!.dialogues[0]!.answerFiles, { requestId: 'scoped-msg-host', files: answerFiles });
  }
  {
    const { result, beforeT14Version } = advance('retry run answer', [{ kind: 'run', id: 'R102' }], db => {
      db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES (102,?,'Retry','Retry answer','present')")
        .run(JSON.stringify(coordinatorRecord('R102', {
          requestId: 'scoped-msg-host', conversationId: convId, state: 'succeeded', started_at: at, ended_at: at, firstRunId: 'R99', attempt: 1, answerFiles,
        })));
    }, 'readable');
    assert.deepEqual([...result.owners].sort(), ['T3', 'T5']);
    assert.equal(result.keys.some(key => key.kind === 'conversation'), false);
    assert.equal(records.isFrozen('T14'), true);
    assert.equal(records.frozenVersion('T14'), beforeT14Version);
    assert.equal(records.bundle('T3')!.dialogues[0]!.answer, 'Retry answer');
    assert.equal(records.bundle('T5')!.dialogues[0]!.answer, 'Retry answer');
  }

  // 3. Conversation metadata updates (memo, started_at) keep visibility unchanged and reload 0 Tasks even with an explicit conversation key.
  {
    const { result, beforeT14Version, beforeT3, beforeT5 } = advance('conversation memo update', [{ kind: 'conversation', id: convId }], db => {
      db.prepare("UPDATE coordinator_conversations SET memo_text='Updated memo', memo_updated_at=?, memo_through_turn_no=4, started_at='2026-11-15T00:00:00.000Z' WHERE id=?")
        .run(at, convId);
    }, 'readable');
    assert.deepEqual([...result.owners], [], 'memo update must not reload any Task');
    assert.equal(records.isFrozen('T14'), true);
    assert.equal(records.frozenVersion('T14'), beforeT14Version);
    assert.equal(records.bundle('T3'), beforeT3);
    assert.equal(records.bundle('T5'), beforeT5);
    assert.equal(records.conversation(convId)?.memo_text, 'Updated memo');
  }

  // 4. Expiring attachments on one host Request refreshes only its host and joined Tasks.
  {
    const { result, beforeT14Version } = advance('host attachment expiry', [{ kind: 'request', id: 'scoped-msg-host' }], db => {
      db.prepare("UPDATE requests SET coordinator_files_expired_at=? WHERE id='scoped-msg-host'").run(at);
    }, 'readable');
    assert.deepEqual([...result.owners].sort(), ['T3', 'T5']);
    assert.equal(result.keys.some(key => key.kind === 'conversation'), false);
    assert.equal(records.isFrozen('T14'), true);
    assert.equal(records.frozenVersion('T14'), beforeT14Version);
    assert.equal(records.bundle('T3')!.dialogues[0]!.answerFiles, undefined);
    assert.equal(records.bundle('T5')!.dialogues[0]!.answerFiles, undefined);
    assert.deepEqual(withFrozenReads(() => records.bundle('T14'))!.dialogues[0]!.answerFiles, { requestId: 'scoped-msg-frozen', files: answerFiles });
  }

  // 5. Clearing the conversation changes visibility, fences frozen reads, and refreshes every linked Task.
  {
    const { result } = advance('conversation clear', [{ kind: 'conversation', id: convId }], db => {
      db.prepare('UPDATE coordinator_conversations SET cleared_at=? WHERE id=?').run(at, convId);
    }, 'moved');
    assert.deepEqual([...result.owners].sort(), ['T14', 'T3', 'T5']);
    assert.equal(withFrozenReads(() => records.bundle('T14'))!.dialogues[0]!.answerFiles, undefined);
    assert.equal(records.conversation(convId)?.cleared_at, at);
  }
});
