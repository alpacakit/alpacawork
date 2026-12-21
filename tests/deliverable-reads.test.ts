import { appendVersion, prepareVersion, type VersionInput } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import type { DeliverableMutation } from '@alpacawork/backend/test-dist/control/deliverables.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DIFF_LIMITS } from '@alpacawork/contract/report-diff';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { ControlStore, openReadPointObserver } from '@alpacawork/db';
import { compareDeliverableVersions, listDeliverables, listDeliverableVersions, readDeliverable,
  writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { deliverableVersionSources, itemChangesSincePreviousTurn, taskTurnVersions } from '@alpacawork/backend/test-dist/control/deliverable-reads.js';
import { classifyPair, effectiveStatus } from '@alpacawork/backend/test-dist/control/deliverable-compare.js';
import { copyWorkspace, createOriginal, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { record } from './runs-fixtures.ts';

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

test('reads one representative per turn and marks changes against the previous turn’s last stored snapshot', async t => {
  const { store, task, write } = fixture(t);
  const { id } = (await write({ kind: 'declare', task, name: 'Draft' })).body;
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1, n)).toISOString();
  const append = (n: number, input: VersionInput) => {
    const prepared = prepareVersion(store.root, input);
    const db = store.connection;
    db.exec('BEGIN');
    try {
      appendVersion(db, id, prepared, null, at(n), () => assert.fail('Unexpected cross-task source'));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  append(1, { parts: [file('old', 'original'), file('same', 'carried'), { ...file('screen', 'image'), path: 'screen.png' }] });
  append(2, { parts: [file('old', 'approved')] });
  append(3, { parts: [file('old', 'updated'), { kind: 'pr', role: 'whole', label: 'pr', ref: 'https://example.invalid/pull/1' }] });
  append(4, { parts: [file('new', 'added')] });
  const head = (number: number) => ({ number, from: at(number), live: false, headings: [] });
  const current = readDeliverable(store, human, id, 4);
  store.read(db => {
    const versions = deliverableVersionSources(db, [id]);
    const turns = new Map(versions.map(version => [version.key, head(version.number <= 2 ? 1 : 3)]));
    const rows = taskTurnVersions(db, versions, turns).get(id)!;
    assert.deepEqual(rows.map(row => [row.turn, row.number]), [[3, 4], [1, 2]]);
    assert.deepEqual(rows.map(row => [row.thumbnail, row.thumbnail_version ?? row.number]), [['screen', 1], ['screen', 1]]);
    assert.deepEqual(itemChangesSincePreviousTurn(db, current.parts, 4, head(3), versions, turns),
      { turn: 1, base: 2, changed: ['old'], added: ['new'] });
    assert.equal(itemChangesSincePreviousTurn(db, current.parts, 2, head(1), versions, turns), undefined);
  });
});

test('classifies compared parts, summarizes changes, finds earlier parts by version and filters unchanged pairs', async t => {
  const { store, task, write } = fixture(t);
  const { id } = (await write({ kind: 'declare', task, name: 'Draft' })).body;
  const empty = readDeliverable(store, human, id);
  assert.equal(empty.version, null);
  assert.deepEqual(empty.parts, []);
  assert.deepEqual(listDeliverableVersions(store, human, id), []);
  assert.throws(() => readDeliverable(store, human, id, 1), /Version/);
  await write({ kind: 'add', target: { id }, parts: [file('a', 'first\n'), file('b', 'stable'), file('d', 'old'),
    file('binary', 'a\0'), file('long', 'short')] });
  await write({ kind: 'add', target: { id }, drop: ['b', 'd'], parts: [file('a', 'second\n'), file('c', 'new'),
    file('binary', 'b\0'), file('long', 'x'.repeat(DIFF_LIMITS.lineUnits + 2)),
    { ...file('detail', 'zoom'), role: 'change' }] });
  await write({ kind: 'add', target: { id }, basedOn: 1, parts: [file('a', 'second\n'), file('d', 'newer')] });

  const first = compareDeliverableVersions(store, human, id, 1, 2);
  assert.deepEqual(first.summary, { changed: 3, added: 1, removed: 2, unchanged: 0 });
  assert.equal(first.parts.some(pair => pair.label === 'detail'), false);
  const c = first.parts.find(pair => pair.label === 'c')!;
  assert.equal(c.status, 'added');
  assert.equal(c.earlier, null);
  assert.match(first.parts.find(pair => pair.label === 'a')!.diff!, /-first\n\+second/);
  for (const label of ['binary', 'long']) assert.equal(first.parts.find(pair => pair.label === label)!.diff, null);

  const comparison = compareDeliverableVersions(store, human, id, 2, 3);
  assert.deepEqual(comparison.summary, { changed: 3, added: 0, removed: 1, unchanged: 2 });
  assert.deepEqual(comparison.parts.map(pair => [pair.label, pair.status]),
    [['a', 'unchanged'], ['b', 'added'], ['d', 'added'], ['binary', 'changed'], ['long', 'changed'], ['c', 'removed']]);
  assert.equal(comparison.parts.some(pair => pair.label === 'detail'), false);
  const pair = (label: string) => comparison.parts.find(each => each.label === label)!;
  assert.equal(pair('b').earlier?.version, 1);
  assert.equal(pair('b').earlier?.same, true);
  assert.equal(pair('d').earlier?.version, 1);
  assert.equal(pair('d').earlier?.same, false);
  assert.equal('earlier' in pair('a'), false);
  assert.equal('earlier' in pair('c'), false);
  for (const label of ['a', 'b', 'd', 'binary', 'long', 'c']) assert.equal(pair(label).diff, null);
  assert.equal(effectiveStatus('added', pair('b').earlier), 'unchanged');
  assert.equal(effectiveStatus('added', pair('d').earlier), 'changed');
  assert.equal(effectiveStatus('added', null), 'added');
  assert.equal(effectiveStatus('removed'), 'removed');
  assert.equal(effectiveStatus('unchanged'), 'unchanged');

  const changed = compareDeliverableVersions(store, human, id, 2, 3, { only: 'changed' });
  assert.deepEqual(changed.parts.map(pair => pair.label), ['d', 'binary', 'long', 'c']);
  assert.deepEqual(changed.summary, comparison.summary);

  const from = pair('a').from!, to = pair('a').to!;
  assert.equal(classifyPair(from, to), 'unchanged');
  assert.equal(classifyPair(from, { ...from, blob: 'x' }), 'changed');
  assert.equal(classifyPair(null, to), 'added');
  assert.equal(classifyPair(from, null), 'removed');
  const commit = { ...from, kind: 'commit', ref: 'a'.repeat(40), repo: 'repo' };
  assert.equal(classifyPair(commit, { ...commit }), 'unchanged');
  assert.equal(classifyPair(commit, { ...commit, repo: 'other' }), 'changed');
  assert.equal(classifyPair(commit, { ...commit, kind: 'url', ref: 'https://example.test' }), 'changed');

  assert.deepEqual(listDeliverables(store, human, task).find(d => d.id === id)?.labels, ['a', 'b', 'd', 'binary', 'long']);
  await write({ kind: 'drop', id, reason: 'Archived' });
  const other = (await write({ kind: 'declare', task, name: 'Draft' })).body.id;
  const list = listDeliverables(store, human, task, { active: true });
  assert.deepEqual(list.map(item => item.id), [other]);
  const archived = listDeliverables(store, human, task).find(d => d.id === id)!;
  assert.ok(archived.dropped_at);
  assert.equal(archived.drop_reason, 'Archived');
  assert.equal(archived.latest, 3);
  assert.deepEqual(archived.labels, ['a', 'b', 'd', 'binary', 'long']);
  assert.equal(list.find(d => d.id === other)?.latest, null);
  assert.equal(archived.updated_at, readDeliverable(store, human, id, 3).version?.created_at);
  assert.equal(list.find(d => d.id === other)?.updated_at, readDeliverable(store, human, other).deliverable.created_at);
  const observer = openReadPointObserver(store.root);
  t.after(() => observer.close());
  const records = emptyWorkspaceRecords(store.root).load(store.connection, 1, observer.marks());
  assert.equal(records.bundle(task)?.deliverableCount, 1);
  assert.throws(() => compareDeliverableVersions(store, human, id, 1, 4), /Version/);
  assert.throws(() => listDeliverables(store, denied, task));
  assert.throws(() => readDeliverable(store, denied, id));
  assert.throws(() => listDeliverableVersions(store, denied, id));
  assert.throws(() => compareDeliverableVersions(store, denied, id, 1, 2));
});

test('history pages retain marked and selected versions and resolve actual neighbors', async t => {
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
    db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,because,detail)
      VALUES(?,1,'added',?,'Missing',?)`).run(internal, at, JSON.stringify({ text: 'Check', pass: 'It holds', how: 'self', path: null, source: { kind: 'none' } }));
    const event = db.prepare(`INSERT INTO checklist_events(task_id,item,kind,at,because,detail)
      VALUES(?,1,'ng',?,'Needs revision',?)`).run(internal, at, JSON.stringify({ version: 1, generation: 0,
        receivedVersion: 1, receivedGeneration: 0, how: 'self', via: 'ng' })).lastInsertRowid;
    db.prepare("INSERT INTO verdict_versions(event_seq,version_id,role) VALUES(?,?,'subject')").run(event, versions[2]!);
    db.prepare('INSERT INTO version_addresses(version_id,event_seq) VALUES(?,?)').run(versions[3]!, event);
  });
  const page = listDeliverableVersions(store, human, id);
  assert.equal(page.length, 50);
  assert.equal(page.at(-1)?.number, 3);
  const marked = listDeliverableVersions(store, human, id, { only: 'marked', selected: 7 });
  assert.deepEqual(marked.map(v => v.number), [52, 7, 5, 3, 1]);
  assert.deepEqual(marked[3]?.verdict_counts, { ok: 0, ng: 1 });
  assert.deepEqual(listDeliverableVersions(store, human, id, { before: 5, limit: 1, only: 'marked' }).map(v => v.number), [52, 3, 1]);
  assert.throws(() => listDeliverableVersions(store, human, id, { limit: -1 }));
  const frame = readDeliverable(store, human, id, 4);
  assert.equal(frame.preceding, 3);
  assert.equal(frame.following, 5);
  assert.equal(frame.addresses[0]?.because, 'Needs revision');
  assert.deepEqual(frame.verdicts, []);
  assert.equal(readDeliverable(store, human, id, 3).verdicts[0]?.role, 'subject');
  assert.equal(readDeliverable(store, human, id, 1).preceding, null);
  assert.equal(readDeliverable(store, human, id).following, null);
  assert.equal(readDeliverable(store, human, id).run, null);
});

test('a version reports work from its recorded Run and counts conversation changes within its placement', async t => {
  const { store, task, run, write } = fixture(t);
  const { id } = (await write({ kind: 'declare', task, name: 'Work summaries' })).body;
  const started = '2026-09-25T00:05:00Z';
  const ended = '2026-09-25T00:08:00Z';
  const usage = { conversation: null, run: { input: 100, cacheRead: 200, cacheWrite: 300, output: 400 }, includesEarlier: false };
  store.write(db => {
    const first = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=?').get(run)!.record));
    db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify({ ...first, usage,
      pids: { manager: null, agent: 100 }, newConversation: { because: 'asked' } }), run);
    const addRequest = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      SELECT ?,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,?,'recorded_unconfirmed' FROM requests WHERE id=?`);
    const addRun = db.prepare('INSERT INTO runs(id,record) VALUES(?,?)');
    const addVersion = db.prepare(`INSERT INTO deliverable_versions(deliverable_id,number,based_on,created_at,source,run_id)
      VALUES(?,?,?,?,'run',?)`);
    const base = addVersion.run(id, 1, null, started, run).lastInsertRowid;
    const common = { task, placementId: first.placementId, agent: 'claude', cwd: store.root,
      launch: inertFixtureLaunch('claude', { model: 'claude-sonnet-5-5', effort: 'medium' }),
      created_at: started, started_at: started, ended_at: ended, state: 'succeeded' as const, usage,
      pids: { manager: null, agent: 100 } };
    const compactions = [{ at: started, beforeTokens: 800, afterTokens: 200, windowTokens: null }];
    const saves = [
      record('R101', { ...common, requestId: 'handover', compactions }),
      record('R102', { ...common, requestId: 'failed', state: 'failed', reason: 'exit', resumes: 'R101', supersededBy: 'R103' }),
      record('R103', { ...common, requestId: 'replacement', started_at: ended }),
      record('R104', { ...common, requestId: 'live', state: 'running', ended_at: null, resumes: 'R103' }),
    ];
    saves.forEach((saved, index) => {
      const number = Number(saved.id.slice(1));
      addRequest.run(saved.requestId, started, first.requestId);
      addRun.run(number, JSON.stringify(saved));
      addVersion.run(id, index + 2, base, started, number);
    });
  });
  const meta = (n: number) => readDeliverable(store, human, id, n).run;
  assert.deepEqual(meta(1)?.conversation, { startedNew: false, compactions: 0 });
  assert.deepEqual(meta(2), { id: 'R101', agent: 'claude', modelId: 'claude-sonnet-5-5', effort: 'medium',
    startedAt: started, endedAt: ended, tokens: 1000, conversation: { startedNew: true, compactions: 1 } });
  assert.deepEqual(meta(4)?.conversation, { startedNew: false, compactions: 0 });
  assert.equal(meta(5)?.tokens, null);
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
