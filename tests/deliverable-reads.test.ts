import { readCheckItemHistory, readDeliverableChecks } from '@alpacawork/backend/test-dist/control/deliverable-checks-read.js';
import { prepareVersion, type VersionInput } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import type { DeliverableMutation } from '@alpacawork/backend/test-dist/control/deliverables.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DIFF_LIMITS } from '@alpacawork/contract/report-diff';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { ControlStore } from '@alpacawork/db';
import { compareDeliverableVersions, listDeliverables, listDeliverableVersions, readDeliverable,
  writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';

const human = { kind: 'human' } as const;
const denied = { kind: 'program', stage: 'condition', project: null, previewActor: human, attemptId: 'test' } as const;
const file = (label: string, text: string) => ({
  label, role: 'whole', kind: 'file', path: label + '.txt', bytes: Buffer.from(text),
} as const);

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'deliverable-reads-'));
  const original = createOriginal({ ...profiles.small, seed: 'deliverable-reads' }, join(temp, 'cache')).root;
  const root = join(temp, 'workspace');
  copyWorkspace(original, root);
  const store = new ControlStore(root);
  t.after(() => { store.close(); removeWorkspace(root); removeWorkspace(original); rmSync(temp, { recursive: true }); });
  const row = store.connection.prepare('SELECT t.external_id,t.id,r.id AS run FROM runs r JOIN tasks t ON t.external_id=r.task_id LIMIT 1').get()!;
  const write = async (input: DeliverableMutation<VersionInput>) => writeDeliverable(store, human, randomUUID(), input.kind === 'add'
    ? { ...input, ...prepareVersion(root, input) } : input);
  return { store, task: String(row.external_id), internal: String(row.id), run: Number(row.run), write };
}

test('lists whole labels on active and dropped deliverables and compares immutable snapshots by label', async t => {
  const { store, task, write } = fixture(t);
  const { id } = (await write({ kind: 'declare', task, name: 'Draft' })).body;
  const empty = readDeliverable(store, human, id);
  assert.equal(empty.version, null);
  assert.deepEqual(empty.parts, []);
  assert.deepEqual(listDeliverableVersions(store, human, id), []);
  assert.throws(() => readDeliverable(store, human, id, 1), /Version/);
  await write({ kind: 'add', target: { id }, parts: [file('old', 'removed'), file('body', 'first\n'),
    file('same', 'stable'), file('binary', 'a\0'), file('long', 'short'), { ...file('detail', 'zoom'), role: 'change' }] });
  assert.deepEqual(listDeliverables(store, human, task).find(d => d.id === id)?.labels, ['old', 'body', 'same', 'binary', 'long']);
  await write({ kind: 'add', target: { id }, drop: ['old'], parts: [file('new', 'added'), file('body', 'second\n'),
    file('binary', 'b\0'), file('long', 'x'.repeat(DIFF_LIMITS.lineUnits + 2))] });
  await write({ kind: 'drop', id, reason: 'Archived' });
  const other = (await write({ kind: 'declare', task, name: 'Draft' })).body.id;
  const list = listDeliverables(store, human, task, { active: true });
  assert.deepEqual(list.map(item => item.id), [other]);
  const archived = listDeliverables(store, human, task).find(d => d.id === id)!;
  assert.ok(archived.dropped_at);
  assert.equal(archived.drop_reason, 'Archived');
  assert.equal(archived.latest, 2);
  assert.deepEqual(archived.labels, ['body', 'same', 'binary', 'long', 'new']);
  assert.equal(list.find(d => d.id === other)?.latest, null);
  assert.equal(archived.updated_at, readDeliverable(store, human, id, 2).version?.created_at);
  assert.equal(list.find(d => d.id === other)?.updated_at, readDeliverable(store, human, other).deliverable.created_at);
  const records = emptyWorkspaceRecords(store.root).load(store.connection, 1);
  assert.equal(records.bundle(task)?.deliverableCount, 1);
  const { parts } = compareDeliverableVersions(store, human, id, 1, 2);
  const pair = (label: string) => parts.find(p => p.label === label)!;
  assert.equal(pair('old').to, null);
  assert.equal(pair('new').from, null);
  assert.equal(pair('same').from?.part_id, pair('same').to?.part_id);
  assert.match(pair('body').diff!, /-first\n\+second/);
  for (const label of ['same', 'old', 'new', 'binary', 'long']) assert.equal(pair(label).diff, null);
  assert.throws(() => compareDeliverableVersions(store, human, id, 1, 3), /Version/);
  assert.throws(() => listDeliverables(store, denied, task));
  assert.throws(() => readDeliverable(store, denied, id));
  assert.throws(() => listDeliverableVersions(store, denied, id));
  assert.throws(() => compareDeliverableVersions(store, denied, id, 1, 2));
});

test('history pages retain marked and selected versions and resolve actual neighbors and Run totals', async t => {
  const { store, task, internal, run, write } = fixture(t);
  const { id } = (await write({ kind: 'declare', task, name: 'History' })).body;
  const at = new Date().toISOString();
  store.write(db => {
    const add = db.prepare(`INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source,run_id,change)
      VALUES(?,?,?,?,?,?,?)`);
    const versions: number[] = [];
    for (let n = 1; n <= 52; n++) {
      const byRun = n === 3 || n === 4;
      versions.push(Number(add.run(id, n, n === 4 ? versions[0]! : versions.at(-1) ?? null, at,
        byRun ? 'run' : 'person', byRun ? run : null, n === 5 ? 'Revised' : null).lastInsertRowid));
    }
    const observation = { unit: 'call', id: 'sample', parentId: null, time: null, stepIds: [], scope: 'run',
      counters: { input: null, cacheRead: null, cacheWrite: null, output: 12 }, reason: null, final: true };
    db.prepare('INSERT INTO run_usage_observations(run_no,evidence) VALUES(?,?)').run(run,
      JSON.stringify({ issues: [], observations: [observation, { ...observation, id: 'unfinished', final: false }] }));
    const event = db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,because,detail)
      VALUES(?,1,'ng',?,'Needs revision','{}')`).run(internal, at).lastInsertRowid;
    db.prepare("INSERT INTO verdict_versions(event_seq,version_id,role) VALUES(?,?,'subject')").run(event, versions[2]!);
    db.prepare('INSERT INTO version_addresses(version_id,event_seq) VALUES(?,?)').run(versions[3]!, event);
  });
  const page = listDeliverableVersions(store, human, id);
  assert.equal(page.length, 50);
  assert.equal(page.at(-1)?.number, 3);
  const marked = listDeliverableVersions(store, human, id, { only: 'marked', selected: 7 });
  assert.deepEqual(marked.map(v => v.number), [52, 7, 5, 3, 1]);
  assert.equal(marked[3]?.verdicts[0]?.kind, 'ng');
  assert.deepEqual(listDeliverableVersions(store, human, id, { before: 5, limit: 1, only: 'marked' }).map(v => v.number), [52, 3, 1]);
  assert.throws(() => listDeliverableVersions(store, human, id, { limit: -1 }));
  const frame = readDeliverable(store, human, id, 4);
  assert.equal(frame.preceding, 3);
  assert.equal(frame.following, 5);
  assert.equal(frame.addresses[0]?.because, 'Needs revision');
  assert.deepEqual(frame.verdicts, []);
  assert.equal(frame.run?.versionCount, 2);
  assert.equal(frame.run?.id, 'R' + run);
  assert.equal(frame.run?.agent, 'fixture');
  assert.equal(frame.run?.usage.output.observed, 12);
  assert.equal(readDeliverable(store, human, id, 3).verdicts[0]?.role, 'subject');
  assert.equal(readDeliverable(store, human, id, 1).preceding, null);
  assert.equal(readDeliverable(store, human, id).following, null);
  assert.equal(readDeliverable(store, human, id).run, null);
});

test('a historical snapshot identifies the latest and base by deliverable-local number', async t => {
  const { store, task, write } = fixture(t);
  await write({ kind: 'add', target: { task, name: 'Other' }, parts: [file('body', 'other')] });
  const { id } = (await write({ kind: 'add', target: { task, name: 'Review' }, parts: [file('body', 'first')] })).body;
  await write({ kind: 'add', target: { id }, change: 'Second' });
  await write({ kind: 'add', target: { id }, change: 'Third' });
  const frame = readDeliverable(store, human, id, 2);
  assert.equal(frame.latest, 3);
  assert.equal(frame.version?.based_on, 1);
});

test('check and deliverable histories preview whole evidence images but keep change-only crops as annotations', async t => {
  const { store, task, internal, write } = fixture(t);
  const add = async (name: string, parts: VersionInput['parts']) =>
    (await write({ kind: 'add', target: { task, name }, parts })).body.id;
  const subject = await add('Draft', [file('body', 'first')]);
  const image = { ...file('screen', 'image'), path: 'screen.png' };
  const evidence = await add('Review', [file('notes', 'notes'), image]);
  const crop = await add('Detail', [{ ...image, role: 'change' }]);
  store.write(db => {
    const event = db.prepare("INSERT INTO checklist_events(task_id,item,kind,at,detail) VALUES(?,1,'ng',?,'{}')")
      .run(internal, new Date().toISOString()).lastInsertRowid;
    const link = db.prepare('INSERT INTO verdict_versions(event_seq,version_id,role) SELECT ?,id,? FROM deliverable_versions WHERE deliverable_id=?');
    link.run(event, 'subject', subject);
    link.run(event, 'evidence', evidence);
    link.run(event, 'evidence', crop);
  });
  const items = readCheckItemHistory(store, human, task, 'C1').verdicts.at(-1)!.evidence;
  assert.deepEqual(items.map(entry => entry.preview), [{ label: 'screen', kind: 'file', path: 'screen.png', ref: null }, null]);
  assert.equal(items[1]!.parts[0]!.role, 'change');
  assert.deepEqual(readDeliverableChecks(store, human, subject).items[0]!.verdicts[0]!.evidence, items);
});
