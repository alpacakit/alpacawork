/** The stored side of Task values on a fresh synthetic control database: definitions, project schemas and values. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { packagedMigrations } from '@alpacawork/db';
import { DEFAULT_SCHEMA, renderContext, SYSTEM_FIELDS } from '@alpacawork/contract';
import { migrateChecklistConditions } from '@alpacawork/backend/test-dist/control/checklist-migration.js';
import { readChecklist } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import * as storeRuntime from '@alpacawork/backend/test-dist/control/task-values-store.js';
const { readFieldCatalog, writeFieldDef, deleteFieldDef, readProjectSchemas, writeProjectSchema, readTaskValues,
  writeTaskValues, patchedValues, readValuesAt, valuesWriteTime } = storeRuntime as typeof import('../apps/backend/src/control/task-values-store.js');

const at = '2026-11-08T00:00:00Z';
function database(before?: string) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const item of packagedMigrations('control')) {
    if (item.name === before) break;
    db.exec(readFileSync(`packages/db/drizzle/control/${item.name}/migration.sql`, 'utf8')
      .replaceAll(/SELECT alpacawork_data_migration\('[^']*'\);/g, ''));
  }
  db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,settings,revision,created_at,updated_at)
    VALUES('p','project',1,NULL,NULL,'Synthetic','active','todo',0,'{"color":"#39659b"}',1,?,?),
          ('t','task',2,'p','p','Synthetic','active','doing',0,NULL,1,?,?)`).run(at, at, at, at);
  return db;
}
const problem = (kind: string) => (error: unknown) => (error as { reason?: { kind: string } }).reason?.kind === kind;

test('values are one row per field, written whole and read back by Task ID', () => {
  const db = database();
  writeTaskValues(db, 'T2', { goal: 'g', policy: ['a', 'b'] });
  assert.equal(Number(db.prepare('SELECT count(*) AS n FROM task_values').get()!.n), 2);
  assert.deepEqual(readTaskValues(db, ['T2']).get('T2'), { policy: ['a', 'b'], goal: 'g' });
  writeTaskValues(db, 'T2', { goal: 'h' });
  assert.deepEqual(readTaskValues(db).get('T2'), { goal: 'h' });
  assert.deepEqual(readTaskValues(db).get('P1'), {});
});

test('a value a write replaces or removes stays as a version, and the values read as of a time undo the later writes', () => {
  const db = database();
  db.prepare('UPDATE task_value_versions_since SET at=?').run(at);
  writeTaskValues(db, 'T2', { goal: 'g', policy: ['a'] }, '2026-11-09T00:00:00.000000+00:00');
  writeTaskValues(db, 'T2', { goal: 'g', notes: 'n' }, '2026-11-10T00:00:00.000000+00:00');
  writeFieldDef(db, { id: 'risk', title: 'リスク', type: 'text', many: true, maxChars: 200, maxItems: 5, hint: '', members: [] }, at);
  writeTaskValues(db, 'T2', { goal: 'h', notes: 'n', risk: ['r'] }, '2026-11-11T00:00:00.000000+00:00');
  deleteFieldDef(db, 'risk');
  // An unchanged field keeps no version: goal is written three times and changed once.
  assert.deepEqual(db.prepare("SELECT value FROM task_value_versions WHERE field_id='goal' ORDER BY id").all().map(row => row.value), [null, '"g"']);
  const valuesAt = (time: string) => readValuesAt(db, 'T2', time).values;
  assert.deepEqual(valuesAt('2026-11-08T12:00:00Z'), {});
  assert.deepEqual(valuesAt('2026-11-09T09:00:00+09:00'), { policy: ['a'], goal: 'g' }, 'a write is in effect from its own time');
  assert.deepEqual(valuesAt('2026-11-10T12:00:00Z'), { goal: 'g', notes: 'n' });
  assert.deepEqual(valuesAt('2026-11-11T12:00:00Z'), { goal: 'h', notes: 'n', risk: ['r'] }, 'a deleted field\'s value stays in the past');
  assert.deepEqual(valuesAt('2099-01-01T00:00:00Z'), readTaskValues(db).get('T2'));
  assert.throws(() => db.prepare('DELETE FROM task_value_versions').run(), /fixed as written/);
  assert.throws(() => db.prepare("INSERT OR REPLACE INTO task_value_versions(id,task_id,field_id,replaced_at,value) VALUES (1,'t','goal',?,'\"x\"')").run(at), /fixed as written/);
});

test('a save\'s values hold from the earliest record it appends, whatever their order and time offsets', () => {
  // A report closing a question can append a link record first that is timed after the report itself.
  assert.equal(valuesWriteTime([{ at: '2026-11-08T00:00:00.003Z' }, { at: '2026-11-08T09:00:00.002000+09:00' }]),
    '2026-11-08T09:00:00.002000+09:00');
});

test('values before the Task existed or before versions were kept are not known, and say why', () => {
  const db = database();
  // The Task begins at its created record, whatever the text order of its log times.
  db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('Lc','t',0,json_object('id','Lc','kind','created','at','2026-11-08T09:00:00+09:00','userRequested',json('false'))),
    ('Lu','t',1,json_object('id','Lu','kind','body_updated','at','2026-11-08T01:00:00Z'))`).run();
  db.prepare('UPDATE task_value_versions_since SET at=?').run('2026-11-07T00:00:00Z');
  assert.deepEqual(readValuesAt(db, 'T2', '2026-11-07T12:00:00Z'),
    { task: 'T2', at: '2026-11-07T12:00:00Z', values: null, reason: 'not-created', recordedSince: '2026-11-08T09:00:00+09:00' });
  assert.deepEqual(readValuesAt(db, 'T2', '2026-11-08T00:30:00Z').values, {});
  db.prepare('UPDATE task_value_versions_since SET at=?').run('2026-11-09T00:00:00Z');
  assert.deepEqual(readValuesAt(db, 'T2', '2026-11-08T12:00:00Z'),
    { task: 'T2', at: '2026-11-08T12:00:00Z', values: null, reason: 'not-recorded', recordedSince: '2026-11-09T00:00:00Z' });
});

test('a write checked against the schema keeps unsent fields and refuses with issues at the wrong value', () => {
  const catalog = readFieldCatalog(database()), schema = { fields: DEFAULT_SCHEMA, from: null };
  assert.deepEqual(patchedValues('T2', { goal: 'g', notes: 'n' }, { notes: null, pr: ['u'] }, schema, catalog), { goal: 'g', pr: ['u'] });
  assert.throws(() => patchedValues('T2', {}, { policy: ['x'.repeat(801)] }, schema, catalog),
    (error: { reason?: { kind: string }; issues?: { path: string }[] }) =>
      error.reason?.kind === 'values_invalid' && error.issues?.[0]?.path === 'policy.0');
});

test('a value saved under a longer limit stays readable and shown, other fields still write, and only rewriting it is refused (with the aim)', () => {
  const db = database(), catalog = readFieldCatalog(db), schema = { fields: DEFAULT_SCHEMA, from: null };
  // Saved before the limits came down: a 3000-character body and eight policy items.
  const notes = 'n'.repeat(3000), policy = Array.from({ length: 8 }, (_, i) => `方針${i}`);
  writeTaskValues(db, 'T2', { notes, policy });
  const stored = readTaskValues(db).get('T2')!;
  assert.equal(stored.notes, notes);
  assert.ok(renderContext(DEFAULT_SCHEMA, stored, catalog).includes(`## Notes\n${notes}`), 'the launch text and the tab show it whole');
  // A write names only the fields it changes: the long ones it leaves are not checked again.
  assert.deepEqual(patchedValues('T2', stored, { goal: 'g' }, schema, catalog), { ...stored, goal: 'g' });
  const refusal = (patch: object) => {
    try { patchedValues('T2', stored, patch, schema, catalog); } catch (error) { return (error as { issues: { path: string; message: string }[] }).issues; }
    assert.fail('the write went through');
  };
  assert.deepEqual(refusal({ notes }).map(issue => [issue.path, issue.message]), [['notes', 'At most 780 characters (aim for about 600)']]);
  assert.deepEqual(refusal({ policy: [...policy, '足す'] }).map(issue => [issue.path, issue.message]), [['policy', 'At most 7 items (aim for about 5)']]);
});

test('a project schema replaces whole, keeps every system field, and null inherits again', () => {
  const db = database();
  writeProjectSchema(db, 'P1', ['notes', 'goal', ...SYSTEM_FIELDS.filter(id => id !== 'notes')]);
  assert.deepEqual(readProjectSchemas(db).get('P1')?.slice(0, 2), ['notes', 'goal']);
  assert.throws(() => writeProjectSchema(db, 'P1', ['goal']), problem('project_schema_invalid'));
  assert.throws(() => writeProjectSchema(db, 'T2', [...SYSTEM_FIELDS]), problem('project_schema_invalid'));
  writeProjectSchema(db, 'P1', null);
  assert.equal(readProjectSchemas(db).has('P1'), false);
});

test('definitions: a shipped field changes only whether it is required, a used field cannot go', () => {
  const db = database();
  const goal = readFieldCatalog(db).get('goal')!;
  writeFieldDef(db, { ...goal, required: true }, at);
  assert.deepEqual(readFieldCatalog(db).get('goal'), { ...goal, required: true });
  assert.throws(() => writeFieldDef(db, { ...goal, hint: '書き方を変えた' }, at), problem('field_locked'));
  assert.throws(() => writeFieldDef(db, { ...readFieldCatalog(db).get('notes')!, many: true, maxItems: 3 }, at), problem('field_locked'));
  assert.throws(() => writeFieldDef(db, { id: 'bad', title: 'B', type: 'schema', many: false, maxChars: null, maxItems: null, hint: '',
    members: ['missing'] }, at), problem('field_definition_invalid'));
  writeFieldDef(db, { id: 'risk', title: 'リスク', type: 'text', many: true, maxChars: 200, maxItems: 5, hint: '', members: [] }, at);
  writeProjectSchema(db, 'P1', [...DEFAULT_SCHEMA, 'risk']);
  writeTaskValues(db, 'T2', { risk: ['r'] });
  assert.throws(() => deleteFieldDef(db, 'risk'), problem('field_in_use'));
  for (const id of ['notes', 'goal', 'decide_note', 'project_policy']) assert.throws(() => deleteFieldDef(db, id), problem('field_locked'));
  writeProjectSchema(db, 'P1', null);
  assert.deepEqual(deleteFieldDef(db, 'risk'), { field: 'risk', values: 1 });
  assert.equal(readFieldCatalog(db).has('risk'), false);
});

test('a field with stored values keeps its type, list shape and members; with none they may change', () => {
  const db = database();
  const risk = { id: 'risk', title: 'Risk', type: 'text', many: true, maxChars: 200, maxItems: 10, hint: '', members: [] };
  writeFieldDef(db, risk, at);
  writeTaskValues(db, 'T2', { risk: ['late'] });
  assert.throws(() => writeFieldDef(db, { ...risk, many: false, maxItems: null }, at), problem('field_has_values'));
  // A member's shape is held by the values of the field it is in, as well.
  const part = { id: 'risk_note', title: 'Note', type: 'text', many: false, maxChars: 10, maxItems: null, hint: '', members: [] };
  writeFieldDef(db, part, at);
  writeFieldDef(db, { id: 'risk_items', title: 'Risks', type: 'schema', many: true, maxChars: null, maxItems: 3, hint: '', members: ['risk_note'] }, at);
  writeTaskValues(db, 'T2', { risk: ['late'], risk_items: [{ risk_note: 'n' }] });
  assert.throws(() => writeFieldDef(db, { ...part, many: true, maxItems: 2 }, at), problem('field_has_values'));
  writeFieldDef(db, { ...risk, title: 'Risks', maxChars: 300 }, at);
  writeTaskValues(db, 'T2', {});
  writeFieldDef(db, { ...risk, many: false, maxItems: null }, at);
  assert.equal(readFieldCatalog(db).get('risk')?.many, false);
});

test('the retired field migrates recognized status words and preserves every original condition', t => {
  const db = database();
  t.after(() => db.close());
  const verified = [
    ['Open the link', ' — met (browser — manual inspection)'], ['Inspect the output', ' —充足（記録済み）'],
    ['Read the file', '— 已满足'], ['Validate the result', ' — atendida'], ['Check the report', ' — cumplida'],
    ['Read the test log', ' — met, see PR'], ['Inspect the change', ' — met — checked in the PR'],
    ['Confirm the reply', ' — 対応済み'], ['Check the input', ' — 充足・確認済み'], ['Run the check', ' — ✅'],
  ];
  const unverified = [['The result is stable', ' — not met, see PR'], ['The link works', ' — 未充足'],
    ['Record the result', ''], ['Check these two details — keyboard access and labels', ''],
    ['Dialog — OK closes it', ''], ['保存 — 完了 の表示が出る', ''], ['A — OK ではない', '']];
  const conditions = [...verified, ...unverified];
  db.prepare("INSERT INTO task_values(task_id,field_id,value) VALUES ('t','conditions',?)")
    .run(JSON.stringify(conditions.map(([text, suffix]) => text + suffix)));
  db.exec('BEGIN IMMEDIATE');
  migrateChecklistConditions(db);
  db.exec('COMMIT');
  const summary = { ok: verified.length, unchecked: unverified.length, ng: 0, excluded: 0 };
  assert.deepEqual(readChecklist(db, 'T2'), {
    task: 'T2', summary,
    groups: [{ path: null, summary,
      items: conditions.map(([text, suffix], index) => ({
        id: 'C' + (index + 1), text, pass: text,
        how: 'self', path: null, source: { kind: 'migration', original: text + suffix },
        version: 1, generation: 0, status: index < verified.length ? 'ok' : 'unchecked',
      })) }],
  });
  assert.deepEqual(readTaskValues(db, ['T2']).get('T2') ?? {}, {});
});

test('the checklist timing migration keeps event history and its integrity constraints', () => {
  const migration = '20261204034500_checklist_item_timing';
  const db = database(migration);
  try {
    const insert = db.prepare(`INSERT INTO checklist_events(seq,task_id,item,kind,at,run_id,because,detail) VALUES (?,'t',?,?,?,?,?,?)`);
    const definition = JSON.stringify({ text: 'Tests pass', pass: 'Exit zero', how: 'test', path: null, source: { kind: 'none' } });
    const trial = JSON.stringify({ version: 1, generation: 0, trial: { id: 'trial-one' } });
    insert.run(3, 1, 'added', at, 'R1', 'request-one', definition);
    insert.run(7, 1, 'ok', at, 'R2', null, trial);
    insert.run(11, 1, 'dropped', at, 'R1', 'answer-one', '{"version":1,"generation":0,"reason":"Out of scope","trigger":"found"}');
    const before = db.prepare('SELECT * FROM checklist_events ORDER BY seq').all();

    db.exec(readFileSync(`packages/db/drizzle/control/${migration}/migration.sql`, 'utf8'));

    const after = db.prepare('SELECT * FROM checklist_events ORDER BY seq').all();
    assert.deepEqual(after.map(row => ({ ...row })), before.map(row => ({ ...row, kind: row.kind === 'dropped' ? 'excluded' : row.kind })));
    assert.throws(() => insert.run(12, 1, 'added', at, null, null, definition), /UNIQUE constraint failed/);
    assert.throws(() => insert.run(12, 1, 'ok', at, null, null, trial), /UNIQUE constraint failed/);
    assert.throws(() => db.exec('UPDATE checklist_events SET run_id=NULL WHERE seq=7'), /immutable/);
    assert.throws(() => db.exec('DELETE FROM checklist_events WHERE seq=7'), /immutable/);
    insert.run(12, 2, 'added', at, 'R1', null, definition);
    insert.run(13, 2, 'started', at, 'R1', null, '{"version":1,"generation":0}');
    assert.equal(readChecklist(db, 'T2', 'C2').item?.startedAt, at);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
